"""Atomicity tests for project completion and cancellation cascades."""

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
)
from backend.repositories.base import BaseRepository

FIRST_RETURN_DATE = datetime(2026, 5, 10, 9, 0, tzinfo=timezone.utc)
SECOND_RETURN_DATE = datetime(2026, 5, 11, 11, 0, tzinfo=timezone.utc)


async def create_project(
    db_session: AsyncSession,
    client: Client,
    status: ProjectStatus = ProjectStatus.ACTIVE,
) -> Project:
    """Create a project for status cascade tests."""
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
    """Create equipment for status cascade tests."""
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


async def create_booking(
    db_session: AsyncSession,
    client: Client,
    equipment: Equipment,
    project: Project,
    status: BookingStatus,
    actual_return_date: Optional[datetime],
) -> Booking:
    """Create a booking linked to the project."""
    start_date = datetime.now(timezone.utc) + timedelta(days=1)
    booking = Booking(
        client_id=client.id,
        equipment_id=equipment.id,
        project_id=project.id,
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
) -> Tuple[Project, Dict[int, Booking], Dict[int, Equipment]]:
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
        bookings = {booking.id: booking for booking in bookings_result.all()}
        equipments = {equipment.id: equipment for equipment in equipments_result.all()}
    assert project is not None
    return project, bookings, equipments


def make_failing_second_soft_delete() -> Tuple[Any, Dict[str, int]]:
    """Wrap BaseRepository.soft_delete to raise on its second call."""
    original_soft_delete = BaseRepository.soft_delete
    calls = {'count': 0}

    async def soft_delete(
        repository: BaseRepository[Any],
        entity_id: Any,
        commit: bool = True,
    ) -> Any:
        calls['count'] += 1
        if calls['count'] == 2:
            raise RuntimeError('injected second soft_delete failure')
        if commit:
            return await original_soft_delete(repository, entity_id)
        return await original_soft_delete(repository, entity_id, commit=False)

    return soft_delete, calls


class TestProjectStatusAtomicityFailure:
    """CAP-1, CAP-2 and CAP-5 failure scenarios."""

    @pytest.mark.asyncio
    @pytest.mark.parametrize(
        'target_status',
        [ProjectStatus.COMPLETED, ProjectStatus.CANCELLED],
    )
    async def test_failed_second_booking_soft_delete_rolls_back_all_changes(
        self,
        async_client: AsyncClient,
        db_session: AsyncSession,
        engine: AsyncEngine,
        test_client: Client,
        target_status: ProjectStatus,
    ) -> None:
        """A failure on the second booking leaves project and bookings intact."""
        project = await create_project(db_session, test_client)
        equipment_one = await create_equipment(db_session)
        equipment_two = await create_equipment(db_session)
        booking_one = await create_booking(
            db_session,
            test_client,
            equipment_one,
            project,
            BookingStatus.ACTIVE,
            FIRST_RETURN_DATE,
        )
        booking_two = await create_booking(
            db_session,
            test_client,
            equipment_two,
            project,
            BookingStatus.CONFIRMED,
            SECOND_RETURN_DATE,
        )

        project_id = project.id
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
        failing_soft_delete, calls = make_failing_second_soft_delete()

        with (
            patch.object(db_session, 'commit', commit_spy),
            patch.object(db_session, 'rollback', rollback_spy),
            patch.object(BaseRepository, 'soft_delete', failing_soft_delete),
        ):
            with pytest.raises(
                RuntimeError, match='injected second soft_delete failure'
            ):
                await async_client.patch(
                    f'/api/v1/projects/{project_id}',
                    json={'status': target_status.value},
                )

        assert calls['count'] == 2

        project_state, booking_states, equipment_states = await load_state(
            engine,
            project_id,
            booking_ids,
            equipment_ids,
        )
        assert project_state.status == expected_project_status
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
    """CAP-4 and CAP-5 success scenarios."""

    @pytest.mark.asyncio
    @pytest.mark.parametrize('method', ['put', 'patch'])
    @pytest.mark.parametrize(
        'target_status',
        [ProjectStatus.COMPLETED, ProjectStatus.CANCELLED],
    )
    @pytest.mark.parametrize(
        'final_status',
        [BookingStatus.COMPLETED, BookingStatus.CANCELLED],
    )
    async def test_successful_cascade_archives_bookings_atomically(
        self,
        async_client: AsyncClient,
        db_session: AsyncSession,
        engine: AsyncEngine,
        test_client: Client,
        method: str,
        target_status: ProjectStatus,
        final_status: BookingStatus,
    ) -> None:
        """Successful completion/cancellation applies the cascade in one commit."""
        project = await create_project(db_session, test_client)
        equipment_one = await create_equipment(db_session)
        equipment_two = await create_equipment(db_session)
        booking_one = await create_booking(
            db_session,
            test_client,
            equipment_one,
            project,
            BookingStatus.ACTIVE,
            FIRST_RETURN_DATE,
        )
        booking_two = await create_booking(
            db_session,
            test_client,
            equipment_two,
            project,
            final_status,
            SECOND_RETURN_DATE,
        )
        project_id = project.id
        booking_one_id = booking_one.id
        booking_two_id = booking_two.id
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
        if method == 'patch':
            assert len(payload['bookings']) == 2
            response_bookings = {item['id']: item for item in payload['bookings']}
            assert set(response_bookings) == {booking_one_id, booking_two_id}
            assert (
                response_bookings[booking_one_id]['booking_status']
                == BookingStatus.COMPLETED.value
            )
            assert (
                response_bookings[booking_two_id]['booking_status']
                == final_status.value
            )
        assert commit_spy.await_count == 1
        assert rollback_spy.await_count == 0

        project_state, booking_states, equipment_states = await load_state(
            engine,
            project_id,
            [booking_one_id, booking_two_id],
            equipment_ids,
        )
        assert project_state.status == target_status

        stored_booking_one = booking_states[booking_one_id]
        assert stored_booking_one.booking_status == BookingStatus.COMPLETED
        assert stored_booking_one.deleted_at is not None
        assert stored_booking_one.actual_return_date == FIRST_RETURN_DATE

        stored_booking_two = booking_states[booking_two_id]
        assert stored_booking_two.booking_status == final_status
        assert stored_booking_two.deleted_at is not None
        assert stored_booking_two.actual_return_date == SECOND_RETURN_DATE

        for equipment_id, status in original_equipment_statuses.items():
            assert equipment_states[equipment_id].status == status

    @pytest.mark.asyncio
    @pytest.mark.parametrize(
        'target_status',
        [ProjectStatus.COMPLETED, ProjectStatus.CANCELLED],
    )
    async def test_cascade_leaves_other_project_booking_untouched(
        self,
        async_client: AsyncClient,
        db_session: AsyncSession,
        engine: AsyncEngine,
        test_client: Client,
        target_status: ProjectStatus,
    ) -> None:
        """Cascade applies only to bookings of the target project."""
        project = await create_project(db_session, test_client)
        other_project = await create_project(db_session, test_client)
        target_equipment = await create_equipment(db_session)
        other_equipment = await create_equipment(db_session)
        target_booking = await create_booking(
            db_session,
            test_client,
            target_equipment,
            project,
            BookingStatus.ACTIVE,
            FIRST_RETURN_DATE,
        )
        other_booking = await create_booking(
            db_session,
            test_client,
            other_equipment,
            other_project,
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
        project_state, booking_states, _ = await load_state(
            engine,
            project_id,
            [target_booking_id, other_booking_id],
            [],
        )
        assert project_state.status == target_status
        assert booking_states[target_booking_id].booking_status == (
            BookingStatus.COMPLETED
        )
        assert booking_states[target_booking_id].deleted_at is not None
        other_booking_state = booking_states[other_booking_id]
        assert other_booking_state.booking_status == BookingStatus.ACTIVE
        assert other_booking_state.deleted_at is None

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
        """A project without bookings completes or cancels in one commit."""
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

        project_state, _, _ = await load_state(engine, project_id, [], [])
        assert project_state.status == target_status
