"""Unit tests for repository transaction boundaries."""

from datetime import datetime, timedelta, timezone
from decimal import Decimal
from typing import Any, cast
from unittest.mock import AsyncMock, patch
from uuid import uuid4

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from backend.models import (
    Booking,
    BookingStatus,
    Client,
    Equipment,
    PaymentStatus,
    Project,
    ProjectStatus,
    Shipment,
    ShipmentStatus,
)
from backend.repositories.booking import BookingRepository
from backend.repositories.project import ProjectRepository
from backend.services.booking import BookingService


async def create_project(db_session: AsyncSession, client: Client) -> Project:
    """Create a project for transaction boundary tests."""
    start_date = datetime.now(timezone.utc) + timedelta(days=1)
    project = Project(
        name=f'Boundary project {uuid4().hex[:8]}',
        client_id=client.id,
        start_date=start_date,
        end_date=start_date + timedelta(days=7),
        status=ProjectStatus.ACTIVE,
    )
    db_session.add(project)
    await db_session.commit()
    await db_session.refresh(project)
    return project


async def create_shipment(
    db_session: AsyncSession,
    project: Project,
    client: Client,
    start_date: datetime | None = None,
) -> Shipment:
    """Create a shipment inside the project for booking-boundary tests."""
    period_start = start_date or (datetime.now(timezone.utc) + timedelta(days=1))
    shipment = Shipment(
        project_id=project.id,
        number=1,
        name=f'Boundary shipment {uuid4().hex[:8]}',
        contact_client_id=client.id,
        start_date=period_start,
        end_date=period_start + timedelta(days=3),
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
) -> Booking:
    """Create a booking for transaction boundary tests."""
    start_date = datetime.now(timezone.utc) + timedelta(days=1)
    project = await create_project(db_session, client)
    shipment = await create_shipment(db_session, project, client, start_date)
    booking = Booking(
        client_id=client.id,
        equipment_id=equipment.id,
        project_id=project.id,
        shipment_id=shipment.id,
        contact_client_id=client.id,
        start_date=start_date,
        end_date=start_date + timedelta(days=3),
        booking_status=BookingStatus.ACTIVE,
        payment_status=PaymentStatus.PENDING,
        total_amount=Decimal('0.00'),
        deposit_amount=Decimal('0.00'),
    )
    db_session.add(booking)
    await db_session.commit()
    await db_session.refresh(booking)
    return booking


class TestBaseRepositorySoftDelete:
    """CAP-3: BaseRepository.soft_delete transaction control."""

    @pytest.mark.asyncio
    async def test_commit_false_defers_commit_and_visibility_until_external_rollback(
        self,
        db_session: AsyncSession,
        test_client: Client,
    ) -> None:
        """commit=False flushes but does not commit or roll back internally."""
        project = await create_project(db_session, test_client)
        project_id = project.id
        repository = ProjectRepository(db_session)
        commit_spy = AsyncMock(wraps=db_session.commit)
        rollback_spy = AsyncMock(wraps=db_session.rollback)
        flush_spy = AsyncMock(wraps=db_session.flush)

        with (
            patch.object(db_session, 'commit', commit_spy),
            patch.object(db_session, 'rollback', rollback_spy),
            patch.object(db_session, 'flush', flush_spy),
        ):
            deleted = await repository.soft_delete(project_id, commit=False)

            assert deleted is not None
            assert deleted.deleted_at is not None
            assert flush_spy.await_count == 1
            assert commit_spy.await_count == 0
            assert rollback_spy.await_count == 0

            visible = await repository.get(project_id, include_deleted=True)
            assert visible is not None
            assert visible.deleted_at is not None

        await db_session.rollback()

        after_rollback = await repository.get(project_id, include_deleted=True)
        assert after_rollback is not None
        assert after_rollback.deleted_at is None

    @pytest.mark.asyncio
    async def test_commit_false_propagates_error_without_rollback(
        self,
        db_session: AsyncSession,
        test_client: Client,
    ) -> None:
        """commit=False leaves rollback to the caller on failure."""
        project = await create_project(db_session, test_client)
        repository = ProjectRepository(db_session)
        commit_spy = AsyncMock(wraps=db_session.commit)
        rollback_spy = AsyncMock(wraps=db_session.rollback)
        refresh_mock = AsyncMock(side_effect=RuntimeError('refresh failed'))

        with (
            patch.object(db_session, 'commit', commit_spy),
            patch.object(db_session, 'rollback', rollback_spy),
            patch.object(db_session, 'refresh', refresh_mock),
        ):
            with pytest.raises(RuntimeError, match='refresh failed'):
                await repository.soft_delete(project.id, commit=False)

        assert commit_spy.await_count == 0
        assert rollback_spy.await_count == 0
        await db_session.rollback()

    @pytest.mark.asyncio
    async def test_commit_false_propagates_flush_error_without_rollback(
        self,
        db_session: AsyncSession,
        test_client: Client,
    ) -> None:
        """commit=False leaves flush errors to the caller without rollback."""
        project = await create_project(db_session, test_client)
        project_id = project.id
        repository = ProjectRepository(db_session)
        commit_spy = AsyncMock(wraps=db_session.commit)
        rollback_spy = AsyncMock(wraps=db_session.rollback)
        flush_mock = AsyncMock(side_effect=RuntimeError('flush failed'))

        with (
            patch.object(db_session, 'commit', commit_spy),
            patch.object(db_session, 'rollback', rollback_spy),
            patch.object(db_session, 'flush', flush_mock),
        ):
            with pytest.raises(RuntimeError, match='flush failed'):
                await repository.soft_delete(project_id, commit=False)

        assert commit_spy.await_count == 0
        assert rollback_spy.await_count == 0
        await db_session.rollback()

    @pytest.mark.asyncio
    async def test_default_commit_true_commits_soft_delete(
        self,
        db_session: AsyncSession,
        engine: AsyncEngine,
        test_client: Client,
    ) -> None:
        """Default commit=True preserves the previous commit behavior."""
        project = await create_project(db_session, test_client)
        project_id = project.id
        repository = ProjectRepository(db_session)
        commit_spy = AsyncMock(wraps=db_session.commit)
        rollback_spy = AsyncMock(wraps=db_session.rollback)

        with (
            patch.object(db_session, 'commit', commit_spy),
            patch.object(db_session, 'rollback', rollback_spy),
        ):
            deleted = await repository.soft_delete(project_id)

        assert deleted is not None
        assert deleted.deleted_at is not None
        assert commit_spy.await_count == 1
        assert rollback_spy.await_count == 0

        session_factory = async_sessionmaker(engine)
        async with session_factory() as session:
            stored = await session.get(Project, project_id)
            assert stored is not None
            assert stored.deleted_at is not None

    @pytest.mark.asyncio
    async def test_default_commit_true_rolls_back_on_error(
        self,
        db_session: AsyncSession,
        engine: AsyncEngine,
        test_client: Client,
    ) -> None:
        """Default commit=True preserves the previous rollback behavior."""
        project = await create_project(db_session, test_client)
        project_id = project.id
        repository = ProjectRepository(db_session)
        commit_spy = AsyncMock(wraps=db_session.commit)
        rollback_spy = AsyncMock(wraps=db_session.rollback)
        refresh_mock = AsyncMock(side_effect=RuntimeError('refresh failed'))

        with (
            patch.object(db_session, 'commit', commit_spy),
            patch.object(db_session, 'rollback', rollback_spy),
            patch.object(db_session, 'refresh', refresh_mock),
        ):
            with pytest.raises(RuntimeError, match='refresh failed'):
                await repository.soft_delete(project_id)

        assert commit_spy.await_count == 0
        assert rollback_spy.await_count == 1

        session_factory = async_sessionmaker(engine)
        async with session_factory() as session:
            stored = await session.get(Project, project_id)
            assert stored is not None
            assert stored.deleted_at is None

    @pytest.mark.asyncio
    @pytest.mark.parametrize('commit', [False, True])
    async def test_missing_id_returns_none_without_transaction_calls(
        self,
        db_session: AsyncSession,
        commit: bool,
    ) -> None:
        """Missing record returns None without commit or rollback."""
        repository = ProjectRepository(db_session)
        commit_spy = AsyncMock(wraps=db_session.commit)
        rollback_spy = AsyncMock(wraps=db_session.rollback)

        with (
            patch.object(db_session, 'commit', commit_spy),
            patch.object(db_session, 'rollback', rollback_spy),
        ):
            result = await repository.soft_delete(999999999, commit=commit)

        assert result is None
        assert commit_spy.await_count == 0
        assert rollback_spy.await_count == 0


class TestBookingRepositoryUpdate:
    """CAP-6: BookingRepository.update rollback guard."""

    @pytest.mark.asyncio
    async def test_commit_false_propagates_error_without_rollback(
        self,
        db_session: AsyncSession,
        test_client: Client,
        test_equipment: Equipment,
    ) -> None:
        """commit=False must not roll back the caller's transaction."""
        booking = await create_booking(db_session, test_client, test_equipment)
        repository = BookingRepository(db_session)
        commit_spy = AsyncMock(wraps=db_session.commit)
        rollback_spy = AsyncMock(wraps=db_session.rollback)
        refresh_mock = AsyncMock(side_effect=RuntimeError('refresh failed'))

        with (
            patch.object(db_session, 'commit', commit_spy),
            patch.object(db_session, 'rollback', rollback_spy),
            patch.object(db_session, 'refresh', refresh_mock),
        ):
            with pytest.raises(RuntimeError, match='refresh failed'):
                await repository.update(booking, commit=False)

        assert commit_spy.await_count == 0
        assert rollback_spy.await_count == 0
        await db_session.rollback()

    @pytest.mark.asyncio
    async def test_commit_false_propagates_flush_error_without_rollback(
        self,
        db_session: AsyncSession,
        test_client: Client,
        test_equipment: Equipment,
    ) -> None:
        """commit=False leaves flush errors to the caller without rollback."""
        booking = await create_booking(db_session, test_client, test_equipment)
        repository = BookingRepository(db_session)
        commit_spy = AsyncMock(wraps=db_session.commit)
        rollback_spy = AsyncMock(wraps=db_session.rollback)
        flush_mock = AsyncMock(side_effect=RuntimeError('flush failed'))

        with (
            patch.object(db_session, 'commit', commit_spy),
            patch.object(db_session, 'rollback', rollback_spy),
            patch.object(db_session, 'flush', flush_mock),
        ):
            with pytest.raises(RuntimeError, match='flush failed'):
                await repository.update(booking, commit=False)

        assert commit_spy.await_count == 0
        assert rollback_spy.await_count == 0
        await db_session.rollback()

    @pytest.mark.asyncio
    async def test_commit_true_rolls_back_on_error(
        self,
        db_session: AsyncSession,
        test_client: Client,
        test_equipment: Equipment,
    ) -> None:
        """commit=True keeps the previous single rollback on failure."""
        booking = await create_booking(db_session, test_client, test_equipment)
        repository = BookingRepository(db_session)
        commit_spy = AsyncMock(wraps=db_session.commit)
        rollback_spy = AsyncMock(wraps=db_session.rollback)
        refresh_mock = AsyncMock(side_effect=RuntimeError('refresh failed'))

        with (
            patch.object(db_session, 'commit', commit_spy),
            patch.object(db_session, 'rollback', rollback_spy),
            patch.object(db_session, 'refresh', refresh_mock),
        ):
            with pytest.raises(RuntimeError, match='refresh failed'):
                await repository.update(booking)

        assert commit_spy.await_count == 0
        assert rollback_spy.await_count == 1


class TestBaseRepositoryDelete:
    """CAP-4: BaseRepository.delete transaction control."""

    @pytest.mark.asyncio
    async def test_commit_false_flushes_and_external_rollback_restores_row(
        self,
        db_session: AsyncSession,
        test_client: Client,
        test_equipment: Equipment,
    ) -> None:
        """commit=False flushes only and can be undone by an external rollback."""
        booking = await create_booking(db_session, test_client, test_equipment)
        booking_id = booking.id
        expected_fields = {
            'booking_status': booking.booking_status,
            'equipment_id': booking.equipment_id,
            'start_date': booking.start_date,
            'end_date': booking.end_date,
            'quantity': booking.quantity,
            'deleted_at': booking.deleted_at,
        }
        repository = BookingRepository(db_session)
        commit_spy = AsyncMock(wraps=db_session.commit)
        rollback_spy = AsyncMock(wraps=db_session.rollback)
        flush_spy = AsyncMock(wraps=db_session.flush)

        with (
            patch.object(db_session, 'commit', commit_spy),
            patch.object(db_session, 'rollback', rollback_spy),
            patch.object(db_session, 'flush', flush_spy),
        ):
            deleted = await repository.delete(booking_id, commit=False)

            assert deleted is True
            assert flush_spy.await_count == 1
            assert commit_spy.await_count == 0
            assert rollback_spy.await_count == 0

            visible = await repository.get(booking_id, include_deleted=True)
            assert visible is None

        await db_session.rollback()

        restored = await repository.get(booking_id, include_deleted=True)
        assert restored is not None
        for field, expected_value in expected_fields.items():
            assert getattr(restored, field) == expected_value

    @pytest.mark.asyncio
    async def test_commit_false_external_commit_persists_delete(
        self,
        db_session: AsyncSession,
        engine: AsyncEngine,
        test_client: Client,
        test_equipment: Equipment,
    ) -> None:
        """commit=False deletion is persisted by an external commit."""
        booking = await create_booking(db_session, test_client, test_equipment)
        booking_id = booking.id
        repository = BookingRepository(db_session)
        commit_spy = AsyncMock(wraps=db_session.commit)
        rollback_spy = AsyncMock(wraps=db_session.rollback)
        flush_spy = AsyncMock(wraps=db_session.flush)

        with (
            patch.object(db_session, 'commit', commit_spy),
            patch.object(db_session, 'rollback', rollback_spy),
            patch.object(db_session, 'flush', flush_spy),
        ):
            deleted = await repository.delete(booking_id, commit=False)

            assert deleted is True
            assert flush_spy.await_count == 1
            assert commit_spy.await_count == 0
            assert rollback_spy.await_count == 0
            assert await repository.get(booking_id, include_deleted=True) is None

        await db_session.commit()

        session_factory = async_sessionmaker(engine)
        async with session_factory() as session:
            stored = await session.get(Booking, booking_id)
            assert stored is None

    @pytest.mark.asyncio
    async def test_default_commit_true_commits_delete(
        self,
        db_session: AsyncSession,
        engine: AsyncEngine,
        test_client: Client,
        test_equipment: Equipment,
    ) -> None:
        """Default commit=True keeps the previous single commit behavior."""
        booking = await create_booking(db_session, test_client, test_equipment)
        booking_id = booking.id
        repository = BookingRepository(db_session)
        commit_spy = AsyncMock(wraps=db_session.commit)
        rollback_spy = AsyncMock(wraps=db_session.rollback)

        with (
            patch.object(db_session, 'commit', commit_spy),
            patch.object(db_session, 'rollback', rollback_spy),
        ):
            deleted = await repository.delete(booking_id)

        assert deleted is True
        assert commit_spy.await_count == 1
        assert rollback_spy.await_count == 0

        session_factory = async_sessionmaker(engine)
        async with session_factory() as session:
            stored = await session.get(Booking, booking_id)
            assert stored is None

    @pytest.mark.asyncio
    async def test_commit_false_propagates_flush_error_without_rollback(
        self,
        db_session: AsyncSession,
        test_client: Client,
        test_equipment: Equipment,
    ) -> None:
        """commit=False leaves flush errors to the caller without rollback."""
        booking = await create_booking(db_session, test_client, test_equipment)
        booking_id = booking.id
        repository = BookingRepository(db_session)
        commit_spy = AsyncMock(wraps=db_session.commit)
        rollback_spy = AsyncMock(wraps=db_session.rollback)
        flush_mock = AsyncMock(side_effect=RuntimeError('flush failed'))

        with (
            patch.object(db_session, 'commit', commit_spy),
            patch.object(db_session, 'rollback', rollback_spy),
            patch.object(db_session, 'flush', flush_mock),
        ):
            with pytest.raises(RuntimeError, match='flush failed'):
                await repository.delete(booking_id, commit=False)

        assert commit_spy.await_count == 0
        assert rollback_spy.await_count == 0
        await db_session.rollback()


class TestBaseRepositoryUpdate:
    """CAP-6: BaseRepository.update rollback guard."""

    @pytest.mark.asyncio
    async def test_commit_false_propagates_refresh_error_without_rollback(
        self,
        db_session: AsyncSession,
        test_client: Client,
    ) -> None:
        """commit=False must not roll back the caller's transaction."""
        project = await create_project(db_session, test_client)
        repository = ProjectRepository(db_session)
        commit_spy = AsyncMock(wraps=db_session.commit)
        rollback_spy = AsyncMock(wraps=db_session.rollback)
        refresh_mock = AsyncMock(side_effect=RuntimeError('refresh failed'))

        with (
            patch.object(db_session, 'commit', commit_spy),
            patch.object(db_session, 'rollback', rollback_spy),
            patch.object(db_session, 'refresh', refresh_mock),
        ):
            with pytest.raises(RuntimeError, match='refresh failed'):
                await repository.update(project, commit=False)

        assert commit_spy.await_count == 0
        assert rollback_spy.await_count == 0
        await db_session.rollback()

    @pytest.mark.asyncio
    async def test_commit_false_propagates_flush_error_without_rollback(
        self,
        db_session: AsyncSession,
        test_client: Client,
    ) -> None:
        """commit=False leaves flush errors to the caller without rollback."""
        project = await create_project(db_session, test_client)
        repository = ProjectRepository(db_session)
        commit_spy = AsyncMock(wraps=db_session.commit)
        rollback_spy = AsyncMock(wraps=db_session.rollback)
        flush_mock = AsyncMock(side_effect=RuntimeError('flush failed'))

        with (
            patch.object(db_session, 'commit', commit_spy),
            patch.object(db_session, 'rollback', rollback_spy),
            patch.object(db_session, 'flush', flush_mock),
        ):
            with pytest.raises(RuntimeError, match='flush failed'):
                await repository.update(project, commit=False)

        assert commit_spy.await_count == 0
        assert rollback_spy.await_count == 0
        await db_session.rollback()

    @pytest.mark.asyncio
    async def test_commit_true_rolls_back_on_error(
        self,
        db_session: AsyncSession,
        test_client: Client,
    ) -> None:
        """commit=True keeps the previous single rollback on failure."""
        project = await create_project(db_session, test_client)
        repository = ProjectRepository(db_session)
        commit_spy = AsyncMock(wraps=db_session.commit)
        rollback_spy = AsyncMock(wraps=db_session.rollback)
        refresh_mock = AsyncMock(side_effect=RuntimeError('refresh failed'))

        with (
            patch.object(db_session, 'commit', commit_spy),
            patch.object(db_session, 'rollback', rollback_spy),
            patch.object(db_session, 'refresh', refresh_mock),
        ):
            with pytest.raises(RuntimeError, match='refresh failed'):
                await repository.update(project)

        assert commit_spy.await_count == 0
        assert rollback_spy.await_count == 1

    @pytest.mark.asyncio
    async def test_commit_false_success_flushes_without_commit(
        self,
        db_session: AsyncSession,
        test_client: Client,
    ) -> None:
        """Successful commit=False flushes and refreshes without commit."""
        project = await create_project(db_session, test_client)
        repository = ProjectRepository(db_session)
        commit_spy = AsyncMock(wraps=db_session.commit)
        rollback_spy = AsyncMock(wraps=db_session.rollback)
        flush_spy = AsyncMock(wraps=db_session.flush)
        refresh_spy = AsyncMock(wraps=db_session.refresh)

        with (
            patch.object(db_session, 'commit', commit_spy),
            patch.object(db_session, 'rollback', rollback_spy),
            patch.object(db_session, 'flush', flush_spy),
            patch.object(db_session, 'refresh', refresh_spy),
        ):
            updated = await repository.update(project, commit=False)

        assert updated is project
        assert flush_spy.await_count == 1
        assert refresh_spy.await_count == 1
        assert commit_spy.await_count == 0
        assert rollback_spy.await_count == 0
        await db_session.rollback()


def make_booking(
    client: Client,
    equipment: Equipment,
    project: Project,
    shipment: Shipment,
) -> Booking:
    """Build an uncommitted booking for BaseRepository.create tests."""
    start_date = datetime.now(timezone.utc) + timedelta(days=1)
    return Booking(
        client_id=client.id,
        equipment_id=equipment.id,
        project_id=project.id,
        shipment_id=shipment.id,
        contact_client_id=client.id,
        start_date=start_date,
        end_date=start_date + timedelta(days=3),
        booking_status=BookingStatus.PENDING,
        payment_status=PaymentStatus.PENDING,
        total_amount=Decimal('0.00'),
        deposit_amount=Decimal('0.00'),
    )


async def make_booking_ready(
    db_session: AsyncSession,
    client: Client,
    equipment: Equipment,
) -> Booking:
    """Create a project and shipment, then build an uncommitted booking."""
    project = await create_project(db_session, client)
    shipment = await create_shipment(db_session, project, client)
    return make_booking(client, equipment, project, shipment)


class TestBaseRepositoryCreate:
    """CAP-4: BaseRepository.create transaction control."""

    @pytest.mark.asyncio
    async def test_commit_false_success_flushes_and_external_rollback_cancels(
        self,
        db_session: AsyncSession,
        test_client: Client,
        test_equipment: Equipment,
    ) -> None:
        """commit=False flushes/refreshes without commit; rollback cancels."""
        booking = await make_booking_ready(db_session, test_client, test_equipment)
        repository = BookingRepository(db_session)
        commit_spy = AsyncMock(wraps=db_session.commit)
        rollback_spy = AsyncMock(wraps=db_session.rollback)
        flush_spy = AsyncMock(wraps=db_session.flush)
        refresh_spy = AsyncMock(wraps=db_session.refresh)

        with (
            patch.object(db_session, 'commit', commit_spy),
            patch.object(db_session, 'rollback', rollback_spy),
            patch.object(db_session, 'flush', flush_spy),
            patch.object(db_session, 'refresh', refresh_spy),
        ):
            created = await repository.create(booking, commit=False)

            assert created is booking
            assert created.id is not None
            assert flush_spy.await_count == 1
            assert refresh_spy.await_count == 1
            assert commit_spy.await_count == 0
            assert rollback_spy.await_count == 0
            visible = await repository.get(created.id)
            assert visible is not None

        booking_id = booking.id
        await db_session.rollback()

        after_rollback = await repository.get(booking_id)
        assert after_rollback is None

    @pytest.mark.asyncio
    async def test_commit_false_external_commit_persists_row(
        self,
        db_session: AsyncSession,
        engine: AsyncEngine,
        test_client: Client,
        test_equipment: Equipment,
    ) -> None:
        """commit=False creation is persisted by an external commit."""
        booking = await make_booking_ready(db_session, test_client, test_equipment)
        repository = BookingRepository(db_session)
        commit_spy = AsyncMock(wraps=db_session.commit)
        rollback_spy = AsyncMock(wraps=db_session.rollback)
        flush_spy = AsyncMock(wraps=db_session.flush)
        refresh_spy = AsyncMock(wraps=db_session.refresh)

        with (
            patch.object(db_session, 'commit', commit_spy),
            patch.object(db_session, 'rollback', rollback_spy),
            patch.object(db_session, 'flush', flush_spy),
            patch.object(db_session, 'refresh', refresh_spy),
        ):
            created = await repository.create(booking, commit=False)

            assert created is booking
            assert flush_spy.await_count == 1
            assert refresh_spy.await_count == 1
            assert commit_spy.await_count == 0
            assert rollback_spy.await_count == 0

        booking_id = booking.id
        await db_session.commit()

        session_factory = async_sessionmaker(engine)
        async with session_factory() as session:
            stored = await session.get(Booking, booking_id)
            assert stored is not None
            assert stored.client_id == test_client.id
            assert stored.equipment_id == test_equipment.id

    @pytest.mark.asyncio
    async def test_commit_false_propagates_refresh_error_without_rollback(
        self,
        db_session: AsyncSession,
        test_client: Client,
        test_equipment: Equipment,
    ) -> None:
        """commit=False propagates refresh errors without an internal rollback."""
        booking = await make_booking_ready(db_session, test_client, test_equipment)
        repository = BookingRepository(db_session)
        commit_spy = AsyncMock(wraps=db_session.commit)
        rollback_spy = AsyncMock(wraps=db_session.rollback)
        refresh_mock = AsyncMock(side_effect=RuntimeError('refresh failed'))

        with (
            patch.object(db_session, 'commit', commit_spy),
            patch.object(db_session, 'rollback', rollback_spy),
            patch.object(db_session, 'refresh', refresh_mock),
        ):
            with pytest.raises(RuntimeError, match='refresh failed'):
                await repository.create(booking, commit=False)

        assert commit_spy.await_count == 0
        assert rollback_spy.await_count == 0
        await db_session.rollback()

    @pytest.mark.asyncio
    async def test_commit_false_propagates_flush_error_without_rollback(
        self,
        db_session: AsyncSession,
        test_client: Client,
        test_equipment: Equipment,
    ) -> None:
        """commit=False propagates flush errors without an internal rollback."""
        booking = await make_booking_ready(db_session, test_client, test_equipment)
        repository = BookingRepository(db_session)
        commit_spy = AsyncMock(wraps=db_session.commit)
        rollback_spy = AsyncMock(wraps=db_session.rollback)
        flush_mock = AsyncMock(side_effect=RuntimeError('flush failed'))

        with (
            patch.object(db_session, 'commit', commit_spy),
            patch.object(db_session, 'rollback', rollback_spy),
            patch.object(db_session, 'flush', flush_mock),
        ):
            with pytest.raises(RuntimeError, match='flush failed'):
                await repository.create(booking, commit=False)

        assert commit_spy.await_count == 0
        assert rollback_spy.await_count == 0
        await db_session.rollback()

    @pytest.mark.asyncio
    async def test_default_commit_true_commits_create(
        self,
        db_session: AsyncSession,
        engine: AsyncEngine,
        test_client: Client,
        test_equipment: Equipment,
    ) -> None:
        """Default commit=True preserves the previous single commit behavior."""
        booking = await make_booking_ready(db_session, test_client, test_equipment)
        repository = BookingRepository(db_session)
        commit_spy = AsyncMock(wraps=db_session.commit)
        rollback_spy = AsyncMock(wraps=db_session.rollback)

        with (
            patch.object(db_session, 'commit', commit_spy),
            patch.object(db_session, 'rollback', rollback_spy),
        ):
            created = await repository.create(booking)

        assert created is booking
        assert commit_spy.await_count == 1
        assert rollback_spy.await_count == 0

        session_factory = async_sessionmaker(engine)
        async with session_factory() as session:
            stored = await session.get(Booking, created.id)
            assert stored is not None

    @pytest.mark.asyncio
    async def test_default_commit_true_rolls_back_on_error(
        self,
        db_session: AsyncSession,
        engine: AsyncEngine,
        test_client: Client,
        test_equipment: Equipment,
    ) -> None:
        """Default commit=True preserves the previous single rollback on error."""
        booking = await make_booking_ready(db_session, test_client, test_equipment)
        repository = BookingRepository(db_session)
        commit_spy = AsyncMock(wraps=db_session.commit)
        rollback_spy = AsyncMock(wraps=db_session.rollback)
        refresh_mock = AsyncMock(side_effect=RuntimeError('refresh failed'))

        with (
            patch.object(db_session, 'commit', commit_spy),
            patch.object(db_session, 'rollback', rollback_spy),
            patch.object(db_session, 'refresh', refresh_mock),
        ):
            with pytest.raises(RuntimeError, match='refresh failed'):
                await repository.create(booking)

        assert commit_spy.await_count == 0
        assert rollback_spy.await_count == 1

        session_factory = async_sessionmaker(engine)
        async with session_factory() as session:
            stored = await session.get(Booking, booking.id)
            assert stored is None

    @pytest.mark.asyncio
    async def test_default_commit_true_commit_error_rolls_back_once(
        self,
        db_session: AsyncSession,
        engine: AsyncEngine,
        test_client: Client,
        test_equipment: Equipment,
    ) -> None:
        """A failing default commit rolls back once and propagates."""
        booking = await make_booking_ready(db_session, test_client, test_equipment)
        client_id = test_client.id
        equipment_id = test_equipment.id
        repository = BookingRepository(db_session)
        commit_mock = AsyncMock(side_effect=RuntimeError('commit failed'))
        rollback_spy = AsyncMock(wraps=db_session.rollback)

        with (
            patch.object(db_session, 'commit', commit_mock),
            patch.object(db_session, 'rollback', rollback_spy),
        ):
            with pytest.raises(RuntimeError, match='commit failed'):
                await repository.create(booking)

        assert commit_mock.await_count == 1
        assert rollback_spy.await_count == 1

        session_factory = async_sessionmaker(engine)
        async with session_factory() as session:
            stored = await session.scalar(
                select(Booking.id).where(
                    Booking.client_id == client_id,
                    Booking.equipment_id == equipment_id,
                )
            )
            assert stored is None


class TestBookingServiceCreateCommitForwarding:
    """CAP-4: BookingService.create_booking forwards commit to repository."""

    @pytest.mark.asyncio
    async def test_commit_false_forwarded_without_service_commit_or_rollback(
        self,
        db_session: AsyncSession,
        test_client: Client,
        test_equipment: Equipment,
    ) -> None:
        """commit=False is forwarded and service performs no commit/rollback."""
        service = BookingService(db_session)
        commit_spy = AsyncMock(wraps=db_session.commit)
        rollback_spy = AsyncMock(wraps=db_session.rollback)
        create_calls: list[bool] = []
        original_create: Any = BookingRepository.create

        async def recording_create(
            repository: BookingRepository,
            instance: Booking,
            commit: bool = True,
        ) -> Booking:
            create_calls.append(commit)
            result = await original_create(repository, instance, commit=commit)
            return cast(Booking, result)

        start_date = datetime.now(timezone.utc) + timedelta(days=1)
        project = await create_project(db_session, test_client)
        shipment = await create_shipment(db_session, project, test_client, start_date)
        with (
            patch.object(BookingRepository, 'create', recording_create),
            patch.object(db_session, 'commit', commit_spy),
            patch.object(db_session, 'rollback', rollback_spy),
        ):
            created = await service.create_booking(
                client_id=test_client.id,
                equipment_id=test_equipment.id,
                project_id=project.id,
                shipment_id=shipment.id,
                start_date=start_date,
                end_date=start_date + timedelta(days=3),
                total_amount=100.0,
                deposit_amount=20.0,
                commit=False,
            )
            assert created.id is not None

        assert create_calls == [False]
        assert commit_spy.await_count == 0
        assert rollback_spy.await_count == 0
        await db_session.rollback()

    @pytest.mark.asyncio
    async def test_default_commit_true_preserved(
        self,
        db_session: AsyncSession,
        engine: AsyncEngine,
        test_client: Client,
        test_equipment: Equipment,
    ) -> None:
        """Default call preserves commit=True forwarding and repository commit."""
        service = BookingService(db_session)
        commit_spy = AsyncMock(wraps=db_session.commit)
        rollback_spy = AsyncMock(wraps=db_session.rollback)
        create_calls: list[bool] = []
        original_create: Any = BookingRepository.create

        async def recording_create(
            repository: BookingRepository,
            instance: Booking,
            commit: bool = True,
        ) -> Booking:
            create_calls.append(commit)
            result = await original_create(repository, instance, commit=commit)
            return cast(Booking, result)

        start_date = datetime.now(timezone.utc) + timedelta(days=1)
        project = await create_project(db_session, test_client)
        shipment = await create_shipment(db_session, project, test_client, start_date)
        with (
            patch.object(BookingRepository, 'create', recording_create),
            patch.object(db_session, 'commit', commit_spy),
            patch.object(db_session, 'rollback', rollback_spy),
        ):
            created = await service.create_booking(
                client_id=test_client.id,
                equipment_id=test_equipment.id,
                project_id=project.id,
                shipment_id=shipment.id,
                start_date=start_date,
                end_date=start_date + timedelta(days=3),
                total_amount=100.0,
                deposit_amount=20.0,
            )
            booking_id = created.id

        assert create_calls == [True]
        assert commit_spy.await_count == 1
        assert rollback_spy.await_count == 0

        session_factory = async_sessionmaker(engine)
        async with session_factory() as session:
            stored = await session.get(Booking, booking_id)
            assert stored is not None
