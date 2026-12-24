"""Story 2 — shipment reopening after acceptance revert (CAP-2, AD-17, AD-21)."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from decimal import Decimal
from typing import Any, Optional
from unittest.mock import patch
from uuid import uuid4

import pytest
from httpx import AsyncClient, Response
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
from backend.repositories import BookingRepository
from backend.services.project.operations import AcceptanceOperations
from backend.services.shipment import ShipmentService

ACCEPTANCE_DATE = datetime(2026, 11, 20, 0, 0, tzinfo=timezone.utc)
PREVIOUS_ACCEPTANCE_DATE = datetime(2026, 11, 10, 0, 0, tzinfo=timezone.utc)
CASCADE_TIMESTAMP = datetime(2026, 11, 12, 0, 0, tzinfo=timezone.utc)
CANCELLED_TIMESTAMP = datetime(2026, 11, 11, 0, 0, tzinfo=timezone.utc)


async def _make_project(db_session: AsyncSession, client: Client) -> Project:
    start_date = datetime.now(timezone.utc) + timedelta(days=30)
    project = Project(
        name=f'Reopen project {uuid4().hex[:8]}',
        client_id=client.id,
        start_date=start_date,
        end_date=start_date + timedelta(days=7),
        status=ProjectStatus.ACTIVE,
    )
    db_session.add(project)
    await db_session.commit()
    await db_session.refresh(project)
    return project


async def _make_shipment(
    db_session: AsyncSession,
    project: Project,
    *,
    status: ShipmentStatus = ShipmentStatus.COMPLETED,
) -> Shipment:
    start_date = project.start_date or (datetime.now(timezone.utc) + timedelta(days=30))
    shipment = Shipment(
        project_id=project.id,
        number=1,
        name='Отгрузка №1',
        contact_client_id=project.client_id,
        start_date=start_date,
        end_date=project.end_date or start_date + timedelta(days=3),
        status=status,
    )
    db_session.add(shipment)
    await db_session.commit()
    await db_session.refresh(shipment)
    return shipment


async def _make_equipment(
    db_session: AsyncSession,
    category: Category,
    *,
    status: EquipmentStatus = EquipmentStatus.AVAILABLE,
) -> Equipment:
    equipment = Equipment(
        name=f'Reopen equipment {uuid4().hex[:8]}',
        category_id=category.id,
        serial_number=f'RO-{uuid4().hex[:10]}',
        barcode=f'RO{uuid4().hex[:10]}',
        replacement_cost=1000,
        status=status,
    )
    db_session.add(equipment)
    await db_session.commit()
    await db_session.refresh(equipment)
    return equipment


async def _make_booking(
    db_session: AsyncSession,
    client: Client,
    equipment: Equipment,
    project: Project,
    shipment: Shipment,
    *,
    status: BookingStatus,
    actual_return_date: Optional[datetime] = None,
    deleted_at: Optional[datetime] = None,
    removed_at: Optional[datetime] = None,
) -> Booking:
    start_date = shipment.start_date
    booking = Booking(
        client_id=client.id,
        contact_client_id=client.id,
        equipment_id=equipment.id,
        project_id=project.id,
        shipment_id=shipment.id,
        start_date=start_date,
        end_date=start_date + timedelta(days=3),
        booking_status=status,
        payment_status=PaymentStatus.PENDING,
        total_amount=Decimal('0.00'),
        deposit_amount=Decimal('0.00'),
        actual_return_date=actual_return_date,
        deleted_at=deleted_at,
        removed_from_shipment_at=removed_at,
    )
    db_session.add(booking)
    await db_session.commit()
    await db_session.refresh(booking)
    return booking


async def _post_acceptance(
    async_client: AsyncClient,
    project_id: int,
    shipment_id: int,
    *,
    accepted: Optional[list[int]] = None,
    reverted: Optional[list[int]] = None,
    acceptance_date: datetime = ACCEPTANCE_DATE,
) -> Response:
    return await async_client.post(
        f'/api/v1/projects/{project_id}/shipments/{shipment_id}/acceptance',
        json={
            'acceptance_date': acceptance_date.isoformat(),
            'accepted_booking_ids': accepted if accepted is not None else [],
            'reverted_booking_ids': reverted if reverted is not None else [],
        },
    )


@pytest.mark.asyncio
async def test_revert_on_auto_completed_shipment_reopens_it(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """Reverting a returned position in an auto-completed shipment reopens it."""
    project = await _make_project(db_session, test_client)
    shipment = await _make_shipment(db_session, project, status=ShipmentStatus.ACTIVE)
    returned_equipment = await _make_equipment(
        db_session, test_category, status=EquipmentStatus.AVAILABLE
    )
    open_equipment = await _make_equipment(
        db_session, test_category, status=EquipmentStatus.RENTED
    )
    returned = await _make_booking(
        db_session,
        test_client,
        returned_equipment,
        project,
        shipment,
        status=BookingStatus.COMPLETED,
        actual_return_date=PREVIOUS_ACCEPTANCE_DATE,
    )
    latest = await _make_booking(
        db_session,
        test_client,
        open_equipment,
        project,
        shipment,
        status=BookingStatus.ACTIVE,
    )

    complete_response = await _post_acceptance(
        async_client, project.id, shipment.id, accepted=[latest.id]
    )
    assert complete_response.status_code == 200, complete_response.text
    assert complete_response.json()['status'] == 'COMPLETED'
    await db_session.refresh(shipment)
    await db_session.refresh(returned)
    await db_session.refresh(latest)
    latest_deleted_at = latest.deleted_at
    returned_deleted_at = returned.deleted_at
    assert latest_deleted_at is not None
    assert returned_deleted_at is not None

    cascade_calls: list[int] = []
    original_cascade = BookingRepository.apply_completion_cascade

    async def counting_cascade(self: BookingRepository, shipment_id: int) -> None:
        cascade_calls.append(shipment_id)
        await original_cascade(self, shipment_id)

    with patch.object(
        BookingRepository, 'apply_completion_cascade', new=counting_cascade
    ):
        response = await _post_acceptance(
            async_client, project.id, shipment.id, reverted=[returned.id]
        )

    assert response.status_code == 200, response.text
    data = response.json()
    assert data['status'] == 'BOOKED'
    response_bookings = {item['id']: item for item in data['bookings']}
    assert response_bookings[returned.id]['booking_status'] == 'ACTIVE'
    assert cascade_calls == []

    await db_session.refresh(shipment)
    await db_session.refresh(returned)
    await db_session.refresh(latest)
    await db_session.refresh(returned_equipment)
    await db_session.refresh(open_equipment)
    assert shipment.status == ShipmentStatus.BOOKED
    assert returned.booking_status == BookingStatus.ACTIVE
    assert returned.actual_return_date is None
    assert returned.deleted_at is None
    assert returned.removed_from_shipment_at is None
    assert latest.booking_status == BookingStatus.COMPLETED
    assert latest.actual_return_date == ACCEPTANCE_DATE
    assert latest.deleted_at == latest_deleted_at
    assert latest.removed_from_shipment_at is None
    assert returned_equipment.status == EquipmentStatus.RENTED
    assert open_equipment.status == EquipmentStatus.AVAILABLE


@pytest.mark.asyncio
async def test_revert_on_manually_completed_shipment_reopens_it(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """A shipment completed without acceptance reopens to its date-based status."""
    project = await _make_project(db_session, test_client)
    shipment = await _make_shipment(db_session, project, status=ShipmentStatus.ACTIVE)
    returned_equipment = await _make_equipment(
        db_session, test_category, status=EquipmentStatus.AVAILABLE
    )
    open_equipment = await _make_equipment(
        db_session, test_category, status=EquipmentStatus.RENTED
    )
    returned = await _make_booking(
        db_session,
        test_client,
        returned_equipment,
        project,
        shipment,
        status=BookingStatus.COMPLETED,
        actual_return_date=PREVIOUS_ACCEPTANCE_DATE,
    )
    open_booking = await _make_booking(
        db_session,
        test_client,
        open_equipment,
        project,
        shipment,
        status=BookingStatus.ACTIVE,
    )

    # Completion applied outside the lifecycle rules (e.g. legacy manual
    # COMPLETED): status plus the AD-21 cascade, no actual_return_date.
    shipment.status = ShipmentStatus.COMPLETED
    await BookingRepository(db_session).apply_completion_cascade(shipment.id)
    await db_session.commit()
    await db_session.refresh(shipment)
    await db_session.refresh(returned)
    await db_session.refresh(open_booking)
    assert shipment.status.value == 'COMPLETED'
    assert open_booking.booking_status == BookingStatus.COMPLETED
    assert open_booking.actual_return_date is None
    open_deleted_at = open_booking.deleted_at
    returned_deleted_at = returned.deleted_at
    assert open_deleted_at is not None
    assert returned_deleted_at is not None

    cascade_calls: list[int] = []
    original_cascade = BookingRepository.apply_completion_cascade

    async def counting_cascade(self: BookingRepository, shipment_id: int) -> None:
        cascade_calls.append(shipment_id)
        await original_cascade(self, shipment_id)

    with patch.object(
        BookingRepository, 'apply_completion_cascade', new=counting_cascade
    ):
        response = await _post_acceptance(
            async_client, project.id, shipment.id, reverted=[returned.id]
        )

    assert response.status_code == 200, response.text
    assert response.json()['status'] == 'BOOKED'
    assert cascade_calls == []
    await db_session.refresh(shipment)
    await db_session.refresh(returned)
    await db_session.refresh(open_booking)
    await db_session.refresh(returned_equipment)
    await db_session.refresh(open_equipment)
    assert shipment.status == ShipmentStatus.BOOKED
    assert returned.booking_status == BookingStatus.ACTIVE
    assert returned.actual_return_date is None
    assert returned.deleted_at is None
    assert open_booking.booking_status == BookingStatus.COMPLETED
    assert open_booking.actual_return_date is None
    assert open_booking.deleted_at == open_deleted_at
    assert open_booking.removed_from_shipment_at is None
    assert returned_equipment.status == EquipmentStatus.RENTED
    assert open_equipment.status == EquipmentStatus.RENTED


@pytest.mark.asyncio
async def test_mixed_accept_and_revert_on_completed_shipment_recalculates_once(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """A mixed request applies both groups, then recalculates exactly once."""
    project = await _make_project(db_session, test_client)
    shipment = await _make_shipment(db_session, project)
    cascaded_equipment = await _make_equipment(
        db_session, test_category, status=EquipmentStatus.RENTED
    )
    returned_equipment = await _make_equipment(
        db_session, test_category, status=EquipmentStatus.AVAILABLE
    )
    cascaded = await _make_booking(
        db_session,
        test_client,
        cascaded_equipment,
        project,
        shipment,
        status=BookingStatus.COMPLETED,
        deleted_at=CASCADE_TIMESTAMP,
    )
    returned = await _make_booking(
        db_session,
        test_client,
        returned_equipment,
        project,
        shipment,
        status=BookingStatus.COMPLETED,
        actual_return_date=PREVIOUS_ACCEPTANCE_DATE,
        deleted_at=CASCADE_TIMESTAMP,
    )

    recalc_calls: list[int] = []
    original_recalc = AcceptanceOperations._recalculate_shipment_status

    async def counting_recalc(self: AcceptanceOperations, locked: Shipment) -> bool:
        recalc_calls.append(locked.id)
        return await original_recalc(self, locked)

    cascade_calls: list[int] = []
    original_cascade = BookingRepository.apply_completion_cascade

    async def counting_cascade(self: BookingRepository, shipment_id: int) -> None:
        cascade_calls.append(shipment_id)
        await original_cascade(self, shipment_id)

    with patch.object(
        AcceptanceOperations, '_recalculate_shipment_status', counting_recalc
    ):
        with patch.object(
            BookingRepository, 'apply_completion_cascade', new=counting_cascade
        ):
            response = await _post_acceptance(
                async_client,
                project.id,
                shipment.id,
                accepted=[cascaded.id],
                reverted=[returned.id],
            )

    assert response.status_code == 200, response.text
    data = response.json()
    assert data['status'] == 'BOOKED'
    response_bookings = {item['id']: item for item in data['bookings']}
    assert response_bookings[cascaded.id]['booking_status'] == 'COMPLETED'
    assert response_bookings[cascaded.id]['actual_return_date'] is not None
    assert response_bookings[returned.id]['booking_status'] == 'ACTIVE'
    assert recalc_calls == [shipment.id]
    assert cascade_calls == []

    await db_session.refresh(shipment)
    await db_session.refresh(cascaded)
    await db_session.refresh(returned)
    await db_session.refresh(cascaded_equipment)
    await db_session.refresh(returned_equipment)
    assert shipment.status == ShipmentStatus.BOOKED
    assert cascaded.booking_status == BookingStatus.COMPLETED
    assert cascaded.actual_return_date == ACCEPTANCE_DATE
    assert cascaded.deleted_at == CASCADE_TIMESTAMP
    assert cascaded.removed_from_shipment_at is None
    assert cascaded_equipment.status == EquipmentStatus.AVAILABLE
    assert returned.booking_status == BookingStatus.ACTIVE
    assert returned.actual_return_date is None
    assert returned.deleted_at is None
    assert returned_equipment.status == EquipmentStatus.RENTED


@pytest.mark.asyncio
async def test_noop_revert_of_cascaded_position_keeps_shipment_completed(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """Reverting a cascaded position without actual_return_date is a no-op 200."""
    project = await _make_project(db_session, test_client)
    shipment = await _make_shipment(db_session, project)
    returned_equipment = await _make_equipment(
        db_session, test_category, status=EquipmentStatus.AVAILABLE
    )
    cascaded_equipment = await _make_equipment(
        db_session, test_category, status=EquipmentStatus.RENTED
    )
    returned = await _make_booking(
        db_session,
        test_client,
        returned_equipment,
        project,
        shipment,
        status=BookingStatus.COMPLETED,
        actual_return_date=PREVIOUS_ACCEPTANCE_DATE,
        deleted_at=CASCADE_TIMESTAMP,
    )
    cascaded = await _make_booking(
        db_session,
        test_client,
        cascaded_equipment,
        project,
        shipment,
        status=BookingStatus.COMPLETED,
        deleted_at=CASCADE_TIMESTAMP,
    )

    recalc_calls: list[int] = []
    original_recalc = AcceptanceOperations._recalculate_shipment_status

    async def counting_recalc(self: AcceptanceOperations, locked: Shipment) -> bool:
        recalc_calls.append(locked.id)
        return await original_recalc(self, locked)

    with patch.object(
        AcceptanceOperations, '_recalculate_shipment_status', counting_recalc
    ):
        response = await _post_acceptance(
            async_client, project.id, shipment.id, reverted=[cascaded.id]
        )

    assert response.status_code == 200, response.text
    assert response.json()['status'] == 'COMPLETED'
    assert recalc_calls == []
    await db_session.refresh(shipment)
    await db_session.refresh(returned)
    await db_session.refresh(cascaded)
    await db_session.refresh(cascaded_equipment)
    assert shipment.status == ShipmentStatus.COMPLETED
    assert cascaded.booking_status == BookingStatus.COMPLETED
    assert cascaded.actual_return_date is None
    assert cascaded.deleted_at == CASCADE_TIMESTAMP
    assert returned.booking_status == BookingStatus.COMPLETED
    assert returned.actual_return_date == PREVIOUS_ACCEPTANCE_DATE
    assert returned.deleted_at == CASCADE_TIMESTAMP
    assert cascaded_equipment.status == EquipmentStatus.RENTED


@pytest.mark.asyncio
async def test_noop_revert_does_not_reopen_with_open_live_position(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """A request that changed no position never triggers reopening."""
    project = await _make_project(db_session, test_client)
    shipment = await _make_shipment(db_session, project)
    returned_equipment = await _make_equipment(
        db_session, test_category, status=EquipmentStatus.AVAILABLE
    )
    cascaded_equipment = await _make_equipment(
        db_session, test_category, status=EquipmentStatus.RENTED
    )
    open_equipment = await _make_equipment(
        db_session, test_category, status=EquipmentStatus.RENTED
    )
    returned = await _make_booking(
        db_session,
        test_client,
        returned_equipment,
        project,
        shipment,
        status=BookingStatus.COMPLETED,
        actual_return_date=PREVIOUS_ACCEPTANCE_DATE,
        deleted_at=CASCADE_TIMESTAMP,
    )
    cascaded = await _make_booking(
        db_session,
        test_client,
        cascaded_equipment,
        project,
        shipment,
        status=BookingStatus.COMPLETED,
        deleted_at=CASCADE_TIMESTAMP,
    )
    legacy_open = await _make_booking(
        db_session,
        test_client,
        open_equipment,
        project,
        shipment,
        status=BookingStatus.ACTIVE,
    )

    recalc_calls: list[int] = []
    original_recalc = AcceptanceOperations._recalculate_shipment_status

    async def counting_recalc(self: AcceptanceOperations, locked: Shipment) -> bool:
        recalc_calls.append(locked.id)
        return await original_recalc(self, locked)

    with patch.object(
        AcceptanceOperations, '_recalculate_shipment_status', counting_recalc
    ):
        response = await _post_acceptance(
            async_client, project.id, shipment.id, reverted=[cascaded.id]
        )

    assert response.status_code == 200, response.text
    assert response.json()['status'] == 'COMPLETED'
    assert recalc_calls == []
    await db_session.refresh(shipment)
    await db_session.refresh(returned)
    await db_session.refresh(cascaded)
    await db_session.refresh(legacy_open)
    assert shipment.status == ShipmentStatus.COMPLETED
    assert cascaded.deleted_at == CASCADE_TIMESTAMP
    assert returned.deleted_at == CASCADE_TIMESTAMP
    assert legacy_open.booking_status == BookingStatus.ACTIVE
    assert legacy_open.actual_return_date is None


@pytest.mark.asyncio
async def test_accept_of_cascaded_position_keeps_completed_shipment_completed(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """A changed request with all live positions closed keeps COMPLETED."""
    project = await _make_project(db_session, test_client)
    shipment = await _make_shipment(
        db_session, project, status=ShipmentStatus.COMPLETED
    )
    cascaded_equipment = await _make_equipment(
        db_session, test_category, status=EquipmentStatus.RENTED
    )
    cascaded = await _make_booking(
        db_session,
        test_client,
        cascaded_equipment,
        project,
        shipment,
        status=BookingStatus.COMPLETED,
        deleted_at=CASCADE_TIMESTAMP,
    )

    recalc_calls: list[int] = []
    original_recalc = AcceptanceOperations._recalculate_shipment_status

    async def counting_recalc(self: AcceptanceOperations, locked: Shipment) -> bool:
        recalc_calls.append(locked.id)
        return await original_recalc(self, locked)

    with patch.object(
        AcceptanceOperations, '_recalculate_shipment_status', counting_recalc
    ):
        response = await _post_acceptance(
            async_client, project.id, shipment.id, accepted=[cascaded.id]
        )

    assert response.status_code == 200, response.text
    assert response.json()['status'] == 'COMPLETED'
    assert recalc_calls == [shipment.id]
    await db_session.refresh(shipment)
    await db_session.refresh(cascaded)
    await db_session.refresh(cascaded_equipment)
    assert shipment.status == ShipmentStatus.COMPLETED
    assert cascaded.booking_status == BookingStatus.COMPLETED
    assert cascaded.actual_return_date == ACCEPTANCE_DATE
    assert cascaded.deleted_at == CASCADE_TIMESTAMP
    assert cascaded.removed_from_shipment_at is None
    assert cascaded_equipment.status == EquipmentStatus.AVAILABLE


@pytest.mark.asyncio
async def test_cancelled_shipment_is_not_reopened(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """Reverting on a CANCELLED shipment is rejected and keeps it CANCELLED."""
    project = await _make_project(db_session, test_client)
    shipment = await _make_shipment(
        db_session, project, status=ShipmentStatus.CANCELLED
    )
    returned_equipment = await _make_equipment(
        db_session, test_category, status=EquipmentStatus.AVAILABLE
    )
    returned = await _make_booking(
        db_session,
        test_client,
        returned_equipment,
        project,
        shipment,
        status=BookingStatus.COMPLETED,
        actual_return_date=PREVIOUS_ACCEPTANCE_DATE,
        deleted_at=CASCADE_TIMESTAMP,
    )

    response = await _post_acceptance(
        async_client, project.id, shipment.id, reverted=[returned.id]
    )

    assert response.status_code == 400, response.text
    assert 'CANCELLED' in response.text
    await db_session.refresh(shipment)
    await db_session.refresh(returned)
    await db_session.refresh(returned_equipment)
    assert shipment.status == ShipmentStatus.CANCELLED
    assert returned.booking_status == BookingStatus.COMPLETED
    assert returned.actual_return_date == PREVIOUS_ACCEPTANCE_DATE
    assert returned.deleted_at == CASCADE_TIMESTAMP
    assert returned_equipment.status == EquipmentStatus.AVAILABLE


@pytest.mark.asyncio
async def test_cancelled_position_keeps_status_and_timestamp_on_reopen(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """A live CANCELLED position stays closed and unchanged after reopening."""
    project = await _make_project(db_session, test_client)
    shipment = await _make_shipment(db_session, project)
    returned_equipment = await _make_equipment(
        db_session, test_category, status=EquipmentStatus.AVAILABLE
    )
    cancelled_equipment = await _make_equipment(
        db_session, test_category, status=EquipmentStatus.AVAILABLE
    )
    returned = await _make_booking(
        db_session,
        test_client,
        returned_equipment,
        project,
        shipment,
        status=BookingStatus.COMPLETED,
        actual_return_date=PREVIOUS_ACCEPTANCE_DATE,
        deleted_at=CASCADE_TIMESTAMP,
    )
    cancelled = await _make_booking(
        db_session,
        test_client,
        cancelled_equipment,
        project,
        shipment,
        status=BookingStatus.CANCELLED,
        deleted_at=CANCELLED_TIMESTAMP,
    )

    response = await _post_acceptance(
        async_client, project.id, shipment.id, reverted=[returned.id]
    )

    assert response.status_code == 200, response.text
    assert response.json()['status'] == 'BOOKED'
    await db_session.refresh(shipment)
    await db_session.refresh(returned)
    await db_session.refresh(cancelled)
    assert shipment.status == ShipmentStatus.BOOKED
    assert returned.booking_status == BookingStatus.ACTIVE
    assert returned.actual_return_date is None
    assert returned.deleted_at is None
    assert cancelled.booking_status == BookingStatus.CANCELLED
    assert cancelled.actual_return_date is None
    assert cancelled.deleted_at == CANCELLED_TIMESTAMP
    assert cancelled.removed_from_shipment_at is None

    rejected = await _post_acceptance(
        async_client, project.id, shipment.id, reverted=[cancelled.id]
    )
    assert rejected.status_code == 400, rejected.text
    await db_session.refresh(shipment)
    await db_session.refresh(cancelled)
    assert shipment.status == ShipmentStatus.BOOKED
    assert cancelled.booking_status == BookingStatus.CANCELLED
    assert cancelled.deleted_at == CANCELLED_TIMESTAMP


@pytest.mark.asyncio
async def test_removed_position_is_untouched_on_reopen(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """A removed position is not live, stays untouched and is rejected in a request."""
    project = await _make_project(db_session, test_client)
    shipment = await _make_shipment(db_session, project)
    returned_equipment = await _make_equipment(
        db_session, test_category, status=EquipmentStatus.AVAILABLE
    )
    removed_equipment = await _make_equipment(
        db_session, test_category, status=EquipmentStatus.RENTED
    )
    returned = await _make_booking(
        db_session,
        test_client,
        returned_equipment,
        project,
        shipment,
        status=BookingStatus.COMPLETED,
        actual_return_date=PREVIOUS_ACCEPTANCE_DATE,
        deleted_at=CASCADE_TIMESTAMP,
    )
    removed = await _make_booking(
        db_session,
        test_client,
        removed_equipment,
        project,
        shipment,
        status=BookingStatus.ACTIVE,
        deleted_at=CANCELLED_TIMESTAMP,
        removed_at=CANCELLED_TIMESTAMP,
    )

    response = await _post_acceptance(
        async_client, project.id, shipment.id, reverted=[returned.id]
    )

    assert response.status_code == 200, response.text
    assert response.json()['status'] == 'BOOKED'
    await db_session.refresh(shipment)
    await db_session.refresh(removed)
    assert shipment.status == ShipmentStatus.BOOKED
    assert removed.removed_from_shipment_at == CANCELLED_TIMESTAMP
    assert removed.deleted_at == CANCELLED_TIMESTAMP

    rejected = await _post_acceptance(
        async_client, project.id, shipment.id, reverted=[removed.id]
    )
    assert rejected.status_code == 400, rejected.text
    await db_session.refresh(shipment)
    await db_session.refresh(removed)
    assert shipment.status == ShipmentStatus.BOOKED
    assert removed.removed_from_shipment_at == CANCELLED_TIMESTAMP
    assert removed.deleted_at == CANCELLED_TIMESTAMP


@pytest.mark.asyncio
async def test_revert_of_only_returned_position_reopens_shipment(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """A single live position reverted to open reopens the shipment."""
    project = await _make_project(db_session, test_client)
    shipment = await _make_shipment(db_session, project)
    returned_equipment = await _make_equipment(
        db_session, test_category, status=EquipmentStatus.AVAILABLE
    )
    returned = await _make_booking(
        db_session,
        test_client,
        returned_equipment,
        project,
        shipment,
        status=BookingStatus.COMPLETED,
        actual_return_date=PREVIOUS_ACCEPTANCE_DATE,
        deleted_at=CASCADE_TIMESTAMP,
    )

    response = await _post_acceptance(
        async_client, project.id, shipment.id, reverted=[returned.id]
    )

    assert response.status_code == 200, response.text
    assert response.json()['status'] == 'BOOKED'
    await db_session.refresh(shipment)
    await db_session.refresh(returned)
    await db_session.refresh(returned_equipment)
    assert shipment.status == ShipmentStatus.BOOKED
    assert returned.booking_status == BookingStatus.ACTIVE
    assert returned.actual_return_date is None
    assert returned.deleted_at is None
    assert returned_equipment.status == EquipmentStatus.RENTED


@pytest.mark.asyncio
async def test_failed_revert_after_reopen_rolls_back_everything(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
    engine: AsyncEngine,
) -> None:
    """An error after reopening rolls back status, position and equipment."""
    project = await _make_project(db_session, test_client)
    shipment = await _make_shipment(db_session, project)
    equipment = await _make_equipment(
        db_session, test_category, status=EquipmentStatus.AVAILABLE
    )
    booking = await _make_booking(
        db_session,
        test_client,
        equipment,
        project,
        shipment,
        status=BookingStatus.COMPLETED,
        actual_return_date=PREVIOUS_ACCEPTANCE_DATE,
        deleted_at=CASCADE_TIMESTAMP,
    )

    sessions = async_sessionmaker(engine, expire_on_commit=False, autoflush=False)

    async def broken_detail(
        self: ShipmentService, project_id: int, shipment_id: int
    ) -> dict[str, Any]:
        raise RuntimeError('detail assembly failed after reopen')

    async with sessions() as session:
        service = ShipmentService(session)
        with patch.object(ShipmentService, 'get_shipment_detail', new=broken_detail):
            with pytest.raises(RuntimeError, match='detail assembly failed'):
                await service.apply_acceptance(
                    project_id=project.id,
                    shipment_id=shipment.id,
                    acceptance_date=ACCEPTANCE_DATE,
                    accepted_booking_ids=[],
                    reverted_booking_ids=[booking.id],
                )

    async with sessions() as check:
        stored_shipment = await check.get(Shipment, shipment.id)
        stored_booking = await check.get(Booking, booking.id)
        stored_equipment = await check.get(Equipment, equipment.id)
        assert stored_shipment is not None
        assert stored_booking is not None
        assert stored_equipment is not None
        assert stored_shipment.status == ShipmentStatus.COMPLETED
        assert stored_booking.booking_status == BookingStatus.COMPLETED
        assert stored_booking.actual_return_date == PREVIOUS_ACCEPTANCE_DATE
        assert stored_booking.deleted_at == CASCADE_TIMESTAMP
        assert stored_equipment.status == EquipmentStatus.AVAILABLE


@pytest.mark.asyncio
async def test_position_write_operations_do_not_reopen_completed_shipment(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """Position deletion and manual status change are not reopen triggers."""
    project = await _make_project(db_session, test_client)
    shipment = await _make_shipment(db_session, project)
    returned_equipment = await _make_equipment(
        db_session, test_category, status=EquipmentStatus.AVAILABLE
    )
    returned = await _make_booking(
        db_session,
        test_client,
        returned_equipment,
        project,
        shipment,
        status=BookingStatus.COMPLETED,
        actual_return_date=PREVIOUS_ACCEPTANCE_DATE,
        deleted_at=CASCADE_TIMESTAMP,
    )
    returned_id = returned.id

    delete_response = await async_client.delete(f'/api/v1/bookings/{returned_id}')
    assert delete_response.status_code == 400, delete_response.text
    assert 'shipment_status_forbidden' in delete_response.text

    status_response = await async_client.patch(
        f'/api/v1/bookings/{returned_id}/status',
        json={'booking_status': 'ACTIVE'},
    )
    assert status_response.status_code == 400, status_response.text
    assert 'shipment_status_forbidden' in status_response.text

    await db_session.refresh(shipment)
    await db_session.refresh(returned)
    await db_session.refresh(returned_equipment)
    assert shipment.status == ShipmentStatus.COMPLETED
    assert returned.booking_status == BookingStatus.COMPLETED
    assert returned.actual_return_date == PREVIOUS_ACCEPTANCE_DATE
    assert returned.deleted_at == CASCADE_TIMESTAMP
    assert returned.removed_from_shipment_at is None
    assert returned_equipment.status == EquipmentStatus.AVAILABLE
