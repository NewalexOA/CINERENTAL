"""Atomicity tests for project deletion cascade."""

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
from backend.repositories.booking import BookingRepository
from backend.repositories.project import ProjectRepository

FIRST_RETURN_DATE = datetime(2026, 5, 10, 9, 0, tzinfo=timezone.utc)
SECOND_RETURN_DATE = datetime(2026, 5, 11, 11, 0, tzinfo=timezone.utc)


async def create_project(
    db_session: AsyncSession,
    client: Client,
    status: ProjectStatus = ProjectStatus.ACTIVE,
    description: Optional[str] = None,
) -> Project:
    """Create a project for deletion cascade tests."""
    start_date = datetime.now(timezone.utc) + timedelta(days=1)
    project = Project(
        name=f'Deletion atomicity project {uuid4().hex[:8]}',
        client_id=client.id,
        start_date=start_date,
        end_date=start_date + timedelta(days=7),
        status=status,
        description=description,
    )
    db_session.add(project)
    await db_session.commit()
    await db_session.refresh(project)
    return project


async def create_equipment(
    db_session: AsyncSession,
    status: EquipmentStatus = EquipmentStatus.RENTED,
) -> Equipment:
    """Create equipment for deletion cascade tests."""
    category = Category(
        name=f'Deletion atomicity category {uuid4().hex[:8]}',
        description='Deletion atomicity test category',
    )
    db_session.add(category)
    await db_session.commit()
    await db_session.refresh(category)

    equipment = Equipment(
        name=f'Deletion atomicity equipment {uuid4().hex[:8]}',
        category_id=category.id,
        serial_number=f'DEL-{uuid4().hex[:8]}',
        barcode=f'DEL{uuid4().hex[:8]}',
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
    number: int = 1,
) -> Shipment:
    """Create a shipment inside the project."""
    start_date = datetime.now(timezone.utc) + timedelta(days=1)
    shipment = Shipment(
        project_id=project.id,
        number=number,
        name=f'Deletion atomicity shipment {uuid4().hex[:8]}',
        contact_client_id=client.id,
        start_date=start_date,
        end_date=start_date + timedelta(days=3),
        status=ShipmentStatus.ACTIVE,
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
    project_ids: List[int],
    booking_ids: List[int],
    equipment_ids: List[int],
) -> Tuple[
    Dict[int, Project],
    Dict[int, Booking],
    Dict[int, Equipment],
    Dict[int, Shipment],
]:
    """Read project state in a fresh PostgreSQL session."""
    session_factory = async_sessionmaker(engine)
    async with session_factory() as session:
        projects_result = await session.scalars(
            select(Project).where(Project.id.in_(project_ids))
        )
        bookings_result = await session.scalars(
            select(Booking).where(Booking.id.in_(booking_ids))
        )
        equipments_result = await session.scalars(
            select(Equipment).where(Equipment.id.in_(equipment_ids))
        )
        shipments_result = await session.scalars(
            select(Shipment).where(Shipment.project_id.in_(project_ids))
        )
        projects = {project.id: project for project in projects_result.all()}
        bookings = {booking.id: booking for booking in bookings_result.all()}
        equipments = {equipment.id: equipment for equipment in equipments_result.all()}
        shipments = {shipment.id: shipment for shipment in shipments_result.all()}
    assert set(projects) == set(project_ids)
    return projects, bookings, equipments, shipments


def make_failing_booking_soft_delete() -> Tuple[Any, Dict[str, Any]]:
    """Wrap BookingRepository.soft_delete_for_project to fail after shipments."""

    async def soft_delete_for_project(
        repository: BookingRepository,
        project_id: int,
    ) -> int:
        raise RuntimeError('injected booking soft_delete failure')

    return soft_delete_for_project, {'count': 1}


def make_project_delete_probe(
    commit_spy: AsyncMock,
    rollback_spy: AsyncMock,
) -> Tuple[Any, Dict[str, int]]:
    """Wrap ProjectRepository.delete to detect stray commit/rollback calls."""
    original_delete = ProjectRepository.delete
    observed = {'calls': 0, 'commit_delta': 0, 'rollback_delta': 0}

    async def delete(
        repository: ProjectRepository,
        project_id: Any,
    ) -> bool:
        observed['calls'] += 1
        commits_before = commit_spy.await_count
        rollbacks_before = rollback_spy.await_count
        result = await original_delete(repository, project_id)
        observed['commit_delta'] += commit_spy.await_count - commits_before
        observed['rollback_delta'] += rollback_spy.await_count - rollbacks_before
        return result

    return delete, observed


class TestProjectDeletionAtomicityFailure:
    """CAP-1 and CAP-3 failure scenario."""

    @pytest.mark.asyncio
    async def test_failed_second_booking_soft_delete_rolls_back_all_changes(
        self,
        async_client: AsyncClient,
        db_session: AsyncSession,
        engine: AsyncEngine,
        test_client: Client,
    ) -> None:
        """A failure on the second booking leaves project and bookings intact."""
        project = await create_project(db_session, test_client)
        shipment = await create_shipment(db_session, test_client, project)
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
        failing_booking_soft_delete, _ = make_failing_booking_soft_delete()

        with (
            patch.object(db_session, 'commit', commit_spy),
            patch.object(db_session, 'rollback', rollback_spy),
            patch.object(
                BookingRepository,
                'soft_delete_for_project',
                failing_booking_soft_delete,
            ),
        ):
            with pytest.raises(
                RuntimeError, match='injected booking soft_delete failure'
            ):
                await async_client.delete(f'/api/v1/projects/{project_id}')

        projects, booking_states, equipment_states, shipment_states = await load_state(
            engine,
            [project_id],
            booking_ids,
            equipment_ids,
        )
        project_state = projects[project_id]
        assert project_state.deleted_at is None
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


class TestProjectDeletionAtomicitySuccess:
    """CAP-2 and CAP-3 success scenarios."""

    @pytest.mark.asyncio
    async def test_successful_deletion_archives_project_and_bookings_atomically(
        self,
        async_client: AsyncClient,
        db_session: AsyncSession,
        engine: AsyncEngine,
        test_client: Client,
    ) -> None:
        """Successful DELETE archives target project and its bookings only."""
        project = await create_project(
            db_session, test_client, description='Target project description'
        )
        other_project = await create_project(
            db_session, test_client, description='Other project description'
        )
        target_shipment = await create_shipment(db_session, test_client, project)
        other_shipment = await create_shipment(db_session, test_client, other_project)
        target_equipment_one = await create_equipment(db_session)
        target_equipment_two = await create_equipment(db_session)
        other_equipment = await create_equipment(db_session)
        target_booking_one = await create_booking(
            db_session,
            test_client,
            target_equipment_one,
            project,
            target_shipment,
            BookingStatus.ACTIVE,
            FIRST_RETURN_DATE,
        )
        target_booking_two = await create_booking(
            db_session,
            test_client,
            target_equipment_two,
            project,
            target_shipment,
            BookingStatus.CONFIRMED,
            SECOND_RETURN_DATE,
        )
        other_booking = await create_booking(
            db_session,
            test_client,
            other_equipment,
            other_project,
            other_shipment,
            BookingStatus.ACTIVE,
            FIRST_RETURN_DATE,
        )

        project_id = project.id
        other_project_id = other_project.id
        expected_project_fields = {
            'status': project.status,
            'description': project.description,
            'name': project.name,
            'start_date': project.start_date,
            'end_date': project.end_date,
        }
        expected_other_project_fields = {
            'status': other_project.status,
            'description': other_project.description,
            'name': other_project.name,
            'start_date': other_project.start_date,
            'end_date': other_project.end_date,
        }
        target_bookings_expected = {
            target_booking_one.id: (
                target_booking_one.booking_status,
                target_booking_one.actual_return_date,
            ),
            target_booking_two.id: (
                target_booking_two.booking_status,
                target_booking_two.actual_return_date,
            ),
        }
        expected_equipment_statuses = {
            target_equipment_one.id: target_equipment_one.status,
            target_equipment_two.id: target_equipment_two.status,
            other_equipment.id: other_equipment.status,
        }
        all_booking_ids = [
            target_booking_one.id,
            target_booking_two.id,
            other_booking.id,
        ]
        all_equipment_ids = list(expected_equipment_statuses)

        commit_spy = AsyncMock(wraps=db_session.commit)
        rollback_spy = AsyncMock(wraps=db_session.rollback)
        delete_probe, observed = make_project_delete_probe(commit_spy, rollback_spy)

        with (
            patch.object(db_session, 'commit', commit_spy),
            patch.object(db_session, 'rollback', rollback_spy),
            patch.object(ProjectRepository, 'delete', delete_probe),
        ):
            response = await async_client.delete(f'/api/v1/projects/{project_id}')

        assert response.status_code == 200, response.text
        assert response.json() is True
        assert observed['calls'] == 1
        assert observed['commit_delta'] == 0
        assert observed['rollback_delta'] == 0
        assert commit_spy.await_count == 1
        assert rollback_spy.await_count == 0

        projects, booking_states, equipment_states, shipment_states = await load_state(
            engine,
            [project_id, other_project_id],
            all_booking_ids,
            all_equipment_ids,
        )
        stored_project = projects[project_id]
        assert stored_project.deleted_at is not None
        for field, expected_value in expected_project_fields.items():
            assert getattr(stored_project, field) == expected_value
        stored_other_project = projects[other_project_id]
        assert stored_other_project.deleted_at is None
        for field, expected_value in expected_other_project_fields.items():
            assert getattr(stored_other_project, field) == expected_value
        assert shipment_states[target_shipment.id].deleted_at is not None
        assert shipment_states[other_shipment.id].deleted_at is None
        for booking_id, (
            booking_status,
            return_date,
        ) in target_bookings_expected.items():
            stored = booking_states[booking_id]
            assert stored.deleted_at is not None
            assert stored.booking_status == booking_status
            assert stored.actual_return_date == return_date
        stored_other_booking = booking_states[other_booking.id]
        assert stored_other_booking.deleted_at is None
        assert stored_other_booking.booking_status == other_booking.booking_status
        assert stored_other_booking.actual_return_date == (
            other_booking.actual_return_date
        )
        for equipment_id, equipment_status in expected_equipment_statuses.items():
            assert equipment_states[equipment_id].status == equipment_status

        repeated_response = await async_client.delete(f'/api/v1/projects/{project_id}')
        assert repeated_response.status_code == 200, repeated_response.text
        assert repeated_response.json() is True

    @pytest.mark.asyncio
    async def test_project_without_bookings_is_deleted_in_one_commit(
        self,
        async_client: AsyncClient,
        db_session: AsyncSession,
        engine: AsyncEngine,
        test_client: Client,
    ) -> None:
        """A project without bookings is deleted with one commit and no rollback."""
        project = await create_project(db_session, test_client)
        project_id = project.id
        commit_spy = AsyncMock(wraps=db_session.commit)
        rollback_spy = AsyncMock(wraps=db_session.rollback)

        with (
            patch.object(db_session, 'commit', commit_spy),
            patch.object(db_session, 'rollback', rollback_spy),
        ):
            response = await async_client.delete(f'/api/v1/projects/{project_id}')

        assert response.status_code == 200, response.text
        assert response.json() is True
        assert commit_spy.await_count == 1
        assert rollback_spy.await_count == 0

        projects, _, _, _ = await load_state(engine, [project_id], [], [])
        assert projects[project_id].deleted_at is not None
