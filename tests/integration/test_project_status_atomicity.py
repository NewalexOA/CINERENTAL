"""Atomicity tests for project completion and cancellation transitions.

Project status is independent of shipment and booking statuses (AD-4):
changing it never cascades to shipments, bookings or equipment.
"""

from datetime import datetime, timedelta, timezone
from decimal import Decimal
from typing import Any, Dict, List, Optional, Tuple
from unittest.mock import AsyncMock, patch
from uuid import uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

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
from backend.repositories.project import ProjectRepository

FIRST_RETURN_DATE = datetime(2026, 5, 10, 9, 0, tzinfo=timezone.utc)
SECOND_RETURN_DATE = datetime(2026, 5, 11, 11, 0, tzinfo=timezone.utc)


async def create_project(
    db_session: AsyncSession,
    client: Client,
    status: ProjectStatus = ProjectStatus.ACTIVE,
) -> Project:
    """Create a project for status transition tests."""
    start_date = datetime.now(timezone.utc) + timedelta(days=1)
    project = Project(
        name=f'Atomicity project {uuid4().hex[:8]}',
        client_id=client.id,
        start_date=start_date,
        end_date=start_date + timedelta(days=7),
        status=status,
    )
    db_session.add(project)
    await db_session.commit()
    await db_session.refresh(project)
    return project


async def create_equipment(
    db_session: AsyncSession,
    status: EquipmentStatus = EquipmentStatus.RENTED,
) -> Equipment:
    """Create equipment for status transition tests."""
    category = Category(
        name=f'Atomicity category {uuid4().hex[:8]}',
        description='Atomicity test category',
    )
    db_session.add(category)
    await db_session.commit()
    await db_session.refresh(category)

    equipment = Equipment(
        name=f'Atomicity equipment {uuid4().hex[:8]}',
        category_id=category.id,
        serial_number=f'ATM-{uuid4().hex[:8]}',
        barcode=f'ATM{uuid4().hex[:8]}',
        replacement_cost=1000,
        status=status,
    )
    db_session.add(equipment)
    await db_session.commit()
    await db_session.refresh(equipment)
    return equipment


async def create_shipment(
    db_session: AsyncSession,
    client: Client,
    project: Project,
    status: ShipmentStatus = ShipmentStatus.ACTIVE,
) -> Shipment:
    """Create a shipment inside the project."""
    start_date = datetime.now(timezone.utc) + timedelta(days=1)
    shipment = Shipment(
        project_id=project.id,
        number=1,
        name=f'Atomicity shipment {uuid4().hex[:8]}',
        contact_client_id=client.id,
        start_date=start_date,
        end_date=start_date + timedelta(days=3),
        status=status,
    )
    db_session.add(shipment)
    await db_session.commit()
    await db_session.refresh(shipment)
    return shipment


async def create_booking(
    db_session: AsyncSession,
    client: Client,
    equipment: Equipment,
    project: Project,
    shipment: Shipment,
    status: BookingStatus,
    actual_return_date: Optional[datetime],
) -> Booking:
    """Create a booking linked to the project and shipment."""
    start_date = datetime.now(timezone.utc) + timedelta(days=1)
    booking = Booking(
        client_id=client.id,
        equipment_id=equipment.id,
        project_id=project.id,
        shipment_id=shipment.id,
        contact_client_id=client.id,
        start_date=start_date,
        end_date=start_date + timedelta(days=3),
        booking_status=status,
        payment_status=PaymentStatus.PENDING,
        total_amount=Decimal('0.00'),
        deposit_amount=Decimal('0.00'),
        actual_return_date=actual_return_date,
    )
    db_session.add(booking)
    await db_session.commit()
    await db_session.refresh(booking)
    return booking


async def load_state(
    engine: AsyncEngine,
    project_id: int,
    booking_ids: List[int],
    equipment_ids: List[int],
) -> Tuple[
    Project,
    Dict[int, Booking],
    Dict[int, Equipment],
    Dict[int, Shipment],
]:
    """Read project state in a fresh PostgreSQL session."""
    session_factory = async_sessionmaker(engine)
    async with session_factory() as session:
        project = await session.scalar(select(Project).where(Project.id == project_id))
        bookings_result = await session.scalars(
            select(Booking).where(Booking.id.in_(booking_ids))
        )
        equipments_result = await session.scalars(
            select(Equipment).where(Equipment.id.in_(equipment_ids))
        )
        shipments_result = await session.scalars(
            select(Shipment).where(Shipment.project_id == project_id)
        )
        bookings = {booking.id: booking for booking in bookings_result.all()}
        equipments = {equipment.id: equipment for equipment in equipments_result.all()}
        shipments = {shipment.id: shipment for shipment in shipments_result.all()}
    assert project is not None
    return project, bookings, equipments, shipments


class TestProjectStatusAtomicityFailure:
    """Failure scenarios keep project status and all children intact."""

    @pytest.mark.asyncio
    @pytest.mark.parametrize(
        'target_status',
        [ProjectStatus.COMPLETED, ProjectStatus.CANCELLED],
    )
    async def test_failed_project_update_rolls_back_without_touching_children(
        self,
        async_client: AsyncClient,
        db_session: AsyncSession,
        engine: AsyncEngine,
        test_client: Client,
        target_status: ProjectStatus,
    ) -> None:
        """A failed project write leaves status, bookings and equipment intact."""
        project = await create_project(db_session, test_client)
        shipment = await create_shipment(
            db_session,
            test_client,
            project,
            status=(
                ShipmentStatus.COMPLETED
                if target_status == ProjectStatus.COMPLETED
                else ShipmentStatus.ACTIVE
            ),
        )
        equipment_one = await create_equipment(db_session)
        equipment_two = await create_equipment(db_session)
        booking_one = await create_booking(
            db_session,
            test_client,
            equipment_one,
            project,
            shipment,
            BookingStatus.ACTIVE,
            FIRST_RETURN_DATE,
        )
        booking_two = await create_booking(
            db_session,
            test_client,
            equipment_two,
            project,
            shipment,
            BookingStatus.CONFIRMED,
            SECOND_RETURN_DATE,
        )

        project_id = project.id
        shipment_id = shipment.id
        expected_project_status = project.status
        expected_bookings = {
            booking.id: (
                booking.booking_status,
                booking.deleted_at,
                booking.actual_return_date,
            )
            for booking in (booking_one, booking_two)
        }
        booking_ids = list(expected_bookings)
        expected_equipment_statuses = {
            equipment_one.id: equipment_one.status,
            equipment_two.id: equipment_two.status,
        }
        equipment_ids = list(expected_equipment_statuses)

        commit_spy = AsyncMock(wraps=db_session.commit)
        rollback_spy = AsyncMock(wraps=db_session.rollback)

        async def failing_update_project(
            repository: ProjectRepository,
            project_id: int,
            update_data: Dict[str, Any],
        ) -> Any:
            raise RuntimeError('injected project update failure')

        with (
            patch.object(db_session, 'commit', commit_spy),
            patch.object(db_session, 'rollback', rollback_spy),
            patch.object(ProjectRepository, 'update_project', failing_update_project),
        ):
            with pytest.raises(RuntimeError, match='injected project update failure'):
                await async_client.patch(
                    f'/api/v1/projects/{project_id}',
                    json={'status': target_status.value},
                )

        (
            project_state,
            booking_states,
            equipment_states,
            shipment_states,
        ) = await load_state(engine, project_id, booking_ids, equipment_ids)
        assert project_state.status == expected_project_status
        assert shipment_states[shipment_id].deleted_at is None
        for booking_id, (
            booking_status,
            deleted_at,
            return_date,
        ) in expected_bookings.items():
            stored = booking_states[booking_id]
            assert stored.booking_status == booking_status
            assert stored.deleted_at == deleted_at
            assert stored.actual_return_date == return_date
        for equipment_id, equipment_status in expected_equipment_statuses.items():
            assert equipment_states[equipment_id].status == equipment_status

        assert commit_spy.await_count == 0
        assert rollback_spy.await_count == 1


class TestProjectStatusAtomicitySuccess:
    """Project status changes do not cascade to shipments or bookings."""

    @pytest.mark.asyncio
    @pytest.mark.parametrize('method', ['put', 'patch'])
    @pytest.mark.parametrize(
        'target_status',
        [ProjectStatus.COMPLETED, ProjectStatus.CANCELLED],
    )
    async def test_project_status_change_leaves_children_untouched(
        self,
        async_client: AsyncClient,
        db_session: AsyncSession,
        engine: AsyncEngine,
        test_client: Client,
        method: str,
        target_status: ProjectStatus,
    ) -> None:
        """Changing project status updates only the project in one commit."""
        project = await create_project(db_session, test_client)
        shipment = await create_shipment(
            db_session,
            test_client,
            project,
            status=(
                ShipmentStatus.COMPLETED
                if target_status == ProjectStatus.COMPLETED
                else ShipmentStatus.ACTIVE
            ),
        )
        equipment_one = await create_equipment(db_session)
        equipment_two = await create_equipment(db_session)
        booking_one = await create_booking(
            db_session,
            test_client,
            equipment_one,
            project,
            shipment,
            BookingStatus.ACTIVE,
            FIRST_RETURN_DATE,
        )
        booking_two = await create_booking(
            db_session,
            test_client,
            equipment_two,
            project,
            shipment,
            BookingStatus.CONFIRMED,
            SECOND_RETURN_DATE,
        )
        project_id = project.id
        shipment_id = shipment.id
        booking_one_id = booking_one.id
        booking_two_id = booking_two.id
        original_shipment_status = shipment.status
        original_equipment_statuses = {
            equipment_one.id: equipment_one.status,
            equipment_two.id: equipment_two.status,
        }
        equipment_ids = list(original_equipment_statuses)

        commit_spy = AsyncMock(wraps=db_session.commit)
        rollback_spy = AsyncMock(wraps=db_session.rollback)
        with (
            patch.object(db_session, 'commit', commit_spy),
            patch.object(db_session, 'rollback', rollback_spy),
        ):
            request = getattr(async_client, method)
            response = await request(
                f'/api/v1/projects/{project_id}',
                json={'status': target_status.value},
            )

        assert response.status_code == 200, response.text
        payload = response.json()
        assert payload['id'] == project_id
        assert payload['status'] == target_status.value
        assert commit_spy.await_count == 1
        assert rollback_spy.await_count == 0

        (
            project_state,
            booking_states,
            equipment_states,
            shipment_states,
        ) = await load_state(
            engine,
            project_id,
            [booking_one_id, booking_two_id],
            equipment_ids,
        )
        assert project_state.status == target_status

        stored_shipment = shipment_states[shipment_id]
        assert stored_shipment.status == original_shipment_status
        assert stored_shipment.deleted_at is None

        stored_booking_one = booking_states[booking_one_id]
        assert stored_booking_one.booking_status == BookingStatus.ACTIVE
        assert stored_booking_one.deleted_at is None
        assert stored_booking_one.actual_return_date == FIRST_RETURN_DATE

        stored_booking_two = booking_states[booking_two_id]
        assert stored_booking_two.booking_status == BookingStatus.CONFIRMED
        assert stored_booking_two.deleted_at is None
        assert stored_booking_two.actual_return_date == SECOND_RETURN_DATE

        for equipment_id, status in original_equipment_statuses.items():
            assert equipment_states[equipment_id].status == status

    @pytest.mark.asyncio
    @pytest.mark.parametrize(
        'target_status',
        [ProjectStatus.COMPLETED, ProjectStatus.CANCELLED],
    )
    async def test_status_change_leaves_other_project_untouched(
        self,
        async_client: AsyncClient,
        db_session: AsyncSession,
        engine: AsyncEngine,
        test_client: Client,
        target_status: ProjectStatus,
    ) -> None:
        """Status transition applies only to the target project."""
        project = await create_project(db_session, test_client)
        other_project = await create_project(db_session, test_client)
        target_shipment = await create_shipment(
            db_session,
            test_client,
            project,
            status=(
                ShipmentStatus.COMPLETED
                if target_status == ProjectStatus.COMPLETED
                else ShipmentStatus.ACTIVE
            ),
        )
        other_shipment = await create_shipment(db_session, test_client, other_project)
        target_equipment = await create_equipment(db_session)
        other_equipment = await create_equipment(db_session)
        target_booking = await create_booking(
            db_session,
            test_client,
            target_equipment,
            project,
            target_shipment,
            BookingStatus.ACTIVE,
            FIRST_RETURN_DATE,
        )
        other_booking = await create_booking(
            db_session,
            test_client,
            other_equipment,
            other_project,
            other_shipment,
            BookingStatus.ACTIVE,
            SECOND_RETURN_DATE,
        )
        project_id = project.id
        target_booking_id = target_booking.id
        other_booking_id = other_booking.id

        response = await async_client.patch(
            f'/api/v1/projects/{project_id}',
            json={'status': target_status.value},
        )

        assert response.status_code == 200, response.text
        project_state, booking_states, _, _ = await load_state(
            engine,
            project_id,
            [target_booking_id, other_booking_id],
            [],
        )
        assert project_state.status == target_status
        target_state = booking_states[target_booking_id]
        assert target_state.booking_status == BookingStatus.ACTIVE
        assert target_state.deleted_at is None
        other_state = booking_states[other_booking_id]
        assert other_state.booking_status == BookingStatus.ACTIVE
        assert other_state.deleted_at is None

    @pytest.mark.asyncio
    @pytest.mark.parametrize(
        'target_status',
        [ProjectStatus.COMPLETED, ProjectStatus.CANCELLED],
    )
    async def test_project_without_bookings_transitions_to_target_status(
        self,
        async_client: AsyncClient,
        db_session: AsyncSession,
        engine: AsyncEngine,
        test_client: Client,
        target_status: ProjectStatus,
    ) -> None:
        """A project without bookings transitions in one commit."""
        project = await create_project(db_session, test_client)
        project_id = project.id
        commit_spy = AsyncMock(wraps=db_session.commit)
        rollback_spy = AsyncMock(wraps=db_session.rollback)

        with (
            patch.object(db_session, 'commit', commit_spy),
            patch.object(db_session, 'rollback', rollback_spy),
        ):
            response = await async_client.patch(
                f'/api/v1/projects/{project_id}',
                json={'status': target_status.value},
            )

        assert response.status_code == 200, response.text
        payload = response.json()
        assert payload['id'] == project_id
        assert payload['status'] == target_status.value
        assert payload['bookings'] == []
        assert commit_spy.await_count == 1
        assert rollback_spy.await_count == 0

        project_state, _, _, _ = await load_state(engine, project_id, [], [])
        assert project_state.status == target_status
