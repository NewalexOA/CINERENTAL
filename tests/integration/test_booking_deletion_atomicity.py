"""Atomicity tests for single booking deletion."""

from datetime import datetime, timedelta, timezone
from decimal import Decimal
from typing import Any, Dict, List, Optional, Tuple
from unittest.mock import AsyncMock, patch
from uuid import uuid4

import pytest
from fastapi import status
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from backend.exceptions import NotFoundError
from backend.models import (
    Booking,
    BookingStatus,
    Category,
    Client,
    Equipment,
    EquipmentStatus,
    PaymentStatus,
    Project,
    ProjectStatus,
    Shipment,
    ShipmentStatus,
)
from backend.repositories.base import BaseRepository
from backend.repositories.booking import BookingRepository
from backend.services.booking import BookingService
from backend.services.equipment import EquipmentService


async def create_equipment(
    db_session: AsyncSession,
    equipment_status: EquipmentStatus = EquipmentStatus.RENTED,
) -> Equipment:
    """Create equipment for booking deletion atomicity tests."""
    category = Category(
        name=f'Booking deletion category {uuid4().hex[:8]}',
        description='Booking deletion atomicity test category',
    )
    db_session.add(category)
    await db_session.commit()
    await db_session.refresh(category)

    equipment = Equipment(
        name=f'Booking deletion equipment {uuid4().hex[:8]}',
        category_id=category.id,
        serial_number=f'BDA-{uuid4().hex[:8]}',
        barcode=f'BDA{uuid4().hex[:8]}',
        replacement_cost=1000,
        status=equipment_status,
    )
    db_session.add(equipment)
    await db_session.commit()
    await db_session.refresh(equipment)
    return equipment


async def create_booking(
    db_session: AsyncSession,
    client: Client,
    equipment: Equipment,
    booking_status: BookingStatus,
    quantity: int = 1,
) -> Booking:
    """Create a booking with explicit status and quantity."""
    start_date = datetime.now(timezone.utc) + timedelta(days=1)
    project = Project(
        name=f'Booking deletion project {uuid4().hex[:8]}',
        client_id=client.id,
        start_date=start_date,
        end_date=start_date + timedelta(days=7),
        status=ProjectStatus.ACTIVE,
    )
    db_session.add(project)
    await db_session.commit()
    await db_session.refresh(project)

    shipment = Shipment(
        project_id=project.id,
        number=1,
        name=f'Booking deletion shipment {uuid4().hex[:8]}',
        contact_client_id=client.id,
        start_date=start_date,
        end_date=start_date + timedelta(days=3),
        status=ShipmentStatus.ACTIVE,
    )
    db_session.add(shipment)
    await db_session.commit()
    await db_session.refresh(shipment)

    booking = Booking(
        client_id=client.id,
        equipment_id=equipment.id,
        project_id=project.id,
        shipment_id=shipment.id,
        contact_client_id=client.id,
        start_date=start_date,
        end_date=start_date + timedelta(days=3),
        booking_status=booking_status,
        payment_status=PaymentStatus.PENDING,
        total_amount=Decimal('0.00'),
        deposit_amount=Decimal('0.00'),
        quantity=quantity,
    )
    db_session.add(booking)
    await db_session.commit()
    await db_session.refresh(booking)
    return booking


async def load_state(
    engine: AsyncEngine,
    booking_ids: List[int],
    equipment_ids: List[int],
) -> Tuple[Dict[int, Booking], Dict[int, Equipment]]:
    """Read booking and equipment state in a fresh PostgreSQL session."""
    session_factory = async_sessionmaker(engine)
    async with session_factory() as session:
        bookings_result = await session.scalars(
            select(Booking).where(Booking.id.in_(booking_ids))
        )
        equipments_result = await session.scalars(
            select(Equipment).where(Equipment.id.in_(equipment_ids))
        )
        bookings = {booking.id: booking for booking in bookings_result.all()}
        equipments = {equipment.id: equipment for equipment in equipments_result.all()}
    return bookings, equipments


def make_recording_soft_delete_position() -> Tuple[Any, Dict[str, Any]]:
    """Wrap BookingRepository.soft_delete_position to record calls."""
    original_soft_delete = BookingRepository.soft_delete_position
    calls: Dict[str, Any] = {'count': 0}

    async def soft_delete_position(
        repository: BookingRepository,
        booking_id: int,
    ) -> Any:
        calls['count'] += 1
        return await original_soft_delete(repository, booking_id)

    return soft_delete_position, calls


def make_recording_update(
    fail_on_equipment: bool = False,
) -> Tuple[Any, Dict[str, Any]]:
    """Wrap BaseRepository.update to record commit flags and optionally fail."""
    original_update = BaseRepository.update
    calls: Dict[str, Any] = {
        'count': 0,
        'commit_args': [],
        'equipment_count': 0,
        'equipment_commit_args': [],
    }

    async def update(
        repository: BaseRepository[Any],
        instance: Any,
        commit: bool = True,
    ) -> Any:
        calls['count'] += 1
        calls['commit_args'].append(commit)
        if isinstance(instance, Equipment):
            calls['equipment_count'] += 1
            calls['equipment_commit_args'].append(commit)
            if fail_on_equipment:
                raise RuntimeError('injected equipment update failure')
        if commit:
            return await original_update(repository, instance)
        return await original_update(repository, instance, commit=False)

    return update, calls


def make_recording_change_status() -> Tuple[Any, Dict[str, Any]]:
    """Wrap EquipmentService.change_status to record arguments and commit flag."""
    original_change_status = EquipmentService.change_status
    calls: Dict[str, Any] = {
        'count': 0,
        'equipment_ids': [],
        'exclude_booking_ids': [],
        'commit_args': [],
    }

    async def change_status(
        service: EquipmentService,
        equipment_id: int,
        new_status: EquipmentStatus,
        exclude_booking_id: Optional[int] = None,
        commit: bool = True,
    ) -> Any:
        calls['count'] += 1
        calls['equipment_ids'].append(equipment_id)
        calls['exclude_booking_ids'].append(exclude_booking_id)
        calls['commit_args'].append(commit)
        return await original_change_status(
            service,
            equipment_id,
            new_status,
            exclude_booking_id=exclude_booking_id,
            commit=commit,
        )

    return change_status, calls


class TestBookingDeletionAtomicityFailure:
    """CAP-1 and CAP-5 failure scenario."""

    @pytest.mark.asyncio
    async def test_failed_equipment_release_keeps_booking_and_equipment(
        self,
        async_client: AsyncClient,
        db_session: AsyncSession,
        engine: AsyncEngine,
        test_client: Client,
    ) -> None:
        """A failure releasing equipment rolls back the booking delete."""
        equipment = await create_equipment(db_session, EquipmentStatus.RENTED)
        booking = await create_booking(
            db_session, test_client, equipment, BookingStatus.ACTIVE, quantity=2
        )
        booking_id = booking.id
        equipment_id = equipment.id
        expected_booking_fields = {
            'booking_status': booking.booking_status,
            'equipment_id': booking.equipment_id,
            'start_date': booking.start_date,
            'end_date': booking.end_date,
            'quantity': booking.quantity,
            'deleted_at': booking.deleted_at,
        }

        commit_spy = AsyncMock(wraps=db_session.commit)
        rollback_spy = AsyncMock(wraps=db_session.rollback)
        recording_soft_delete, soft_delete_calls = make_recording_soft_delete_position()
        failing_update, update_calls = make_recording_update(fail_on_equipment=True)
        recording_change_status, change_status_calls = make_recording_change_status()

        with (
            patch.object(db_session, 'commit', commit_spy),
            patch.object(db_session, 'rollback', rollback_spy),
            patch.object(
                BookingRepository, 'soft_delete_position', recording_soft_delete
            ),
            patch.object(BaseRepository, 'update', failing_update),
            patch.object(EquipmentService, 'change_status', recording_change_status),
        ):
            response = await async_client.delete(f'/api/v1/bookings/{booking_id}')

        assert response.status_code == status.HTTP_500_INTERNAL_SERVER_ERROR
        assert response.json()['detail'] == (
            'Failed to delete booking: injected equipment update failure'
        )

        bookings, equipments = await load_state(engine, [booking_id], [equipment_id])
        assert booking_id in bookings
        stored_booking = bookings[booking_id]
        for field, expected_value in expected_booking_fields.items():
            assert getattr(stored_booking, field) == expected_value
        assert equipments[equipment_id].status == EquipmentStatus.RENTED
        assert commit_spy.await_count == 0
        assert rollback_spy.await_count == 1

        assert soft_delete_calls['count'] == 1
        assert change_status_calls['count'] == 1
        assert change_status_calls['commit_args'] == [False]
        assert update_calls['equipment_count'] == 1
        assert update_calls['equipment_commit_args'] == [False]


class TestBookingDeletionAtomicitySuccess:
    """CAP-2 and CAP-3 success scenarios."""

    @pytest.mark.asyncio
    async def test_delete_active_booking_releases_equipment_in_one_commit(
        self,
        async_client: AsyncClient,
        db_session: AsyncSession,
        engine: AsyncEngine,
        test_client: Client,
    ) -> None:
        """Deleting the only ACTIVE booking frees equipment with one commit."""
        equipment = await create_equipment(db_session, EquipmentStatus.RENTED)
        booking = await create_booking(
            db_session, test_client, equipment, BookingStatus.ACTIVE
        )
        other_equipment = await create_equipment(db_session, EquipmentStatus.RENTED)
        other_booking = await create_booking(
            db_session, test_client, other_equipment, BookingStatus.ACTIVE
        )
        booking_id = booking.id
        equipment_id = equipment.id
        other_booking_id = other_booking.id
        other_equipment_id = other_equipment.id
        expected_other_booking = {
            'booking_status': other_booking.booking_status,
            'equipment_id': other_booking.equipment_id,
            'deleted_at': other_booking.deleted_at,
        }

        commit_spy = AsyncMock(wraps=db_session.commit)
        rollback_spy = AsyncMock(wraps=db_session.rollback)
        recording_soft_delete, soft_delete_calls = make_recording_soft_delete_position()
        recording_update, update_calls = make_recording_update()
        recording_change_status, change_status_calls = make_recording_change_status()

        with (
            patch.object(db_session, 'commit', commit_spy),
            patch.object(db_session, 'rollback', rollback_spy),
            patch.object(
                BookingRepository, 'soft_delete_position', recording_soft_delete
            ),
            patch.object(BaseRepository, 'update', recording_update),
            patch.object(EquipmentService, 'change_status', recording_change_status),
        ):
            response = await async_client.delete(f'/api/v1/bookings/{booking_id}')

        assert response.status_code == status.HTTP_204_NO_CONTENT, response.text
        assert soft_delete_calls['count'] == 1
        assert change_status_calls['count'] == 1
        assert change_status_calls['equipment_ids'] == [equipment_id]
        assert change_status_calls['exclude_booking_ids'] == [booking_id]
        assert change_status_calls['commit_args'] == [False]
        assert update_calls['equipment_count'] == 1
        assert update_calls['equipment_commit_args'] == [False]
        assert commit_spy.await_count == 1
        assert rollback_spy.await_count == 0

        bookings, equipments = await load_state(
            engine,
            [booking_id, other_booking_id],
            [equipment_id, other_equipment_id],
        )
        stored_booking = bookings[booking_id]
        assert stored_booking.deleted_at is not None
        assert stored_booking.removed_from_shipment_at == stored_booking.deleted_at
        assert equipments[equipment_id].status == EquipmentStatus.AVAILABLE
        assert other_booking_id in bookings
        stored_other_booking = bookings[other_booking_id]
        for field, expected_value in expected_other_booking.items():
            assert getattr(stored_other_booking, field) == expected_value
        assert equipments[other_equipment_id].status == EquipmentStatus.RENTED

        repeated_response = await async_client.delete(f'/api/v1/bookings/{booking_id}')
        assert repeated_response.status_code == status.HTTP_204_NO_CONTENT

    @pytest.mark.asyncio
    @pytest.mark.parametrize(
        'second_status',
        [BookingStatus.ACTIVE, BookingStatus.OVERDUE],
    )
    async def test_delete_one_of_two_holding_bookings_keeps_equipment_rented(
        self,
        async_client: AsyncClient,
        db_session: AsyncSession,
        engine: AsyncEngine,
        test_client: Client,
        second_status: BookingStatus,
    ) -> None:
        """Equipment stays RENTED until the last holding booking is deleted."""
        equipment = await create_equipment(db_session, EquipmentStatus.RENTED)
        first_booking = await create_booking(
            db_session, test_client, equipment, BookingStatus.ACTIVE
        )
        second_booking = await create_booking(
            db_session, test_client, equipment, second_status
        )
        first_id = first_booking.id
        second_id = second_booking.id
        equipment_id = equipment.id
        expected_second = {
            'booking_status': second_booking.booking_status,
            'equipment_id': second_booking.equipment_id,
            'deleted_at': second_booking.deleted_at,
        }

        first_response = await async_client.delete(f'/api/v1/bookings/{first_id}')
        assert first_response.status_code == status.HTTP_204_NO_CONTENT

        bookings, equipments = await load_state(
            engine, [first_id, second_id], [equipment_id]
        )
        stored_first = bookings[first_id]
        assert stored_first.deleted_at is not None
        assert stored_first.removed_from_shipment_at == stored_first.deleted_at
        assert second_id in bookings
        stored_second = bookings[second_id]
        for field, expected_value in expected_second.items():
            assert getattr(stored_second, field) == expected_value
        assert equipments[equipment_id].status == EquipmentStatus.RENTED

        second_response = await async_client.delete(f'/api/v1/bookings/{second_id}')
        assert second_response.status_code == status.HTTP_204_NO_CONTENT

        bookings_after, equipments_after = await load_state(
            engine, [first_id, second_id], [equipment_id]
        )
        for booking_id in (first_id, second_id):
            stored = bookings_after[booking_id]
            assert stored.deleted_at is not None
            assert stored.removed_from_shipment_at == stored.deleted_at
        assert equipments_after[equipment_id].status == EquipmentStatus.AVAILABLE

    @pytest.mark.asyncio
    @pytest.mark.parametrize(
        'booking_status',
        [
            BookingStatus.PENDING,
            BookingStatus.CONFIRMED,
            BookingStatus.COMPLETED,
            BookingStatus.CANCELLED,
        ],
    )
    async def test_delete_non_holding_booking_does_not_change_equipment(
        self,
        async_client: AsyncClient,
        db_session: AsyncSession,
        engine: AsyncEngine,
        test_client: Client,
        booking_status: BookingStatus,
    ) -> None:
        """Non-ACTIVE/OVERDUE deletion does not call change_status."""
        equipment = await create_equipment(db_session, EquipmentStatus.RENTED)
        booking = await create_booking(
            db_session, test_client, equipment, booking_status
        )
        booking_id = booking.id
        equipment_id = equipment.id
        commit_spy = AsyncMock(wraps=db_session.commit)
        rollback_spy = AsyncMock(wraps=db_session.rollback)
        recording_change_status, change_status_calls = make_recording_change_status()

        with (
            patch.object(db_session, 'commit', commit_spy),
            patch.object(db_session, 'rollback', rollback_spy),
            patch.object(EquipmentService, 'change_status', recording_change_status),
        ):
            response = await async_client.delete(f'/api/v1/bookings/{booking_id}')

        assert response.status_code == status.HTTP_204_NO_CONTENT
        assert change_status_calls['count'] == 0
        assert commit_spy.await_count == 1
        assert rollback_spy.await_count == 0

        bookings, equipments = await load_state(engine, [booking_id], [equipment_id])
        stored_booking = bookings[booking_id]
        assert stored_booking.deleted_at is not None
        assert stored_booking.removed_from_shipment_at == stored_booking.deleted_at
        assert equipments[equipment_id].status == EquipmentStatus.RENTED

    @pytest.mark.asyncio
    async def test_delete_missing_booking_returns_404_without_endpoint_transaction(
        self,
        async_client: AsyncClient,
        db_session: AsyncSession,
    ) -> None:
        """Missing booking raises NotFoundError and endpoint adds no rollback."""
        commit_spy = AsyncMock(wraps=db_session.commit)
        rollback_spy = AsyncMock(wraps=db_session.rollback)

        with (
            patch.object(db_session, 'commit', commit_spy),
            patch.object(db_session, 'rollback', rollback_spy),
        ):
            with pytest.raises(NotFoundError):
                await BookingService(db_session).delete_booking(9999)

        assert commit_spy.await_count == 0
        assert rollback_spy.await_count == 1

        commit_spy.reset_mock()
        rollback_spy.reset_mock()

        with (
            patch.object(db_session, 'commit', commit_spy),
            patch.object(db_session, 'rollback', rollback_spy),
        ):
            response = await async_client.delete('/api/v1/bookings/9999')

        assert response.status_code == status.HTTP_404_NOT_FOUND
        assert commit_spy.await_count == 0
        assert rollback_spy.await_count == 1

    @pytest.mark.asyncio
    async def test_endpoint_returns_500_without_rollback_on_service_error(
        self,
        async_client: AsyncClient,
        db_session: AsyncSession,
    ) -> None:
        """Endpoint delete_booking does not call db.rollback or db.commit."""
        commit_spy = AsyncMock(wraps=db_session.commit)
        rollback_spy = AsyncMock(wraps=db_session.rollback)

        async def failing_delete_booking(
            service: BookingService, booking_id: int
        ) -> None:
            raise RuntimeError('injected service failure')

        with (
            patch.object(db_session, 'commit', commit_spy),
            patch.object(db_session, 'rollback', rollback_spy),
            patch.object(BookingService, 'delete_booking', failing_delete_booking),
        ):
            response = await async_client.delete('/api/v1/bookings/123')

        assert response.status_code == status.HTTP_500_INTERNAL_SERVER_ERROR
        assert response.json()['detail'] == (
            'Failed to delete booking: injected service failure'
        )
        assert commit_spy.await_count == 0
        assert rollback_spy.await_count == 0
