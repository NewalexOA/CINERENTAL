"""Story 1 — shipment auto-completion after acceptance (CAP-1, AD-17, AD-21)."""

from __future__ import annotations

import asyncio
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from typing import Any, Optional
from unittest.mock import patch
from uuid import uuid4

import pytest
from httpx import AsyncClient, Response
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from backend.core.database import get_db
from backend.main import app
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
from backend.services.shipment import ShipmentService

ACCEPTANCE_DATE = datetime(2026, 11, 20, 0, 0, tzinfo=timezone.utc)
PREVIOUS_ACCEPTANCE_DATE = datetime(2026, 11, 10, 0, 0, tzinfo=timezone.utc)


async def _make_project(db_session: AsyncSession, client: Client) -> Project:
    # Running period: date-based status for open shipments is ACTIVE.
    start_date = datetime.now(timezone.utc) - timedelta(days=1)
    project = Project(
        name=f'Auto-complete project {uuid4().hex[:8]}',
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
    status: ShipmentStatus = ShipmentStatus.ACTIVE,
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
    status: EquipmentStatus = EquipmentStatus.RENTED,
) -> Equipment:
    equipment = Equipment(
        name=f'Auto-complete equipment {uuid4().hex[:8]}',
        category_id=category.id,
        serial_number=f'AC-{uuid4().hex[:10]}',
        barcode=f'AC{uuid4().hex[:10]}',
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
async def test_accept_last_live_position_completes_shipment_and_cascades(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """Accepting the last open live position completes the ACTIVE shipment."""
    project = await _make_project(db_session, test_client)
    shipment = await _make_shipment(db_session, project)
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
    original_project_status = project.status
    original_end_date = open_booking.end_date
    original_payment_status = open_booking.payment_status

    response = await _post_acceptance(
        async_client,
        project.id,
        shipment.id,
        accepted=[open_booking.id],
    )

    assert response.status_code == 200, response.text
    data = response.json()
    assert data['status'] == 'COMPLETED'
    response_bookings = {item['id']: item for item in data['bookings']}
    assert response_bookings[returned.id]['booking_status'] == 'COMPLETED'
    assert response_bookings[returned.id]['actual_return_date'] is not None
    assert response_bookings[open_booking.id]['booking_status'] == 'COMPLETED'
    assert response_bookings[open_booking.id]['actual_return_date'] is not None

    await db_session.refresh(shipment)
    await db_session.refresh(returned)
    await db_session.refresh(open_booking)
    await db_session.refresh(returned_equipment)
    await db_session.refresh(open_equipment)
    await db_session.refresh(project)

    assert shipment.status == ShipmentStatus.COMPLETED
    assert open_booking.booking_status == BookingStatus.COMPLETED
    assert open_booking.actual_return_date == ACCEPTANCE_DATE
    assert open_booking.deleted_at is not None
    assert open_booking.removed_from_shipment_at is None
    assert open_booking.end_date == original_end_date
    assert open_booking.payment_status == original_payment_status
    assert returned.booking_status == BookingStatus.COMPLETED
    assert returned.actual_return_date == PREVIOUS_ACCEPTANCE_DATE
    assert returned.deleted_at is not None
    assert returned.removed_from_shipment_at is None
    assert open_equipment.status == EquipmentStatus.AVAILABLE
    assert returned_equipment.status == EquipmentStatus.AVAILABLE
    assert project.status == original_project_status


@pytest.mark.asyncio
async def test_cancelled_live_position_counts_as_closed_without_status_change(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """A live CANCELLED position is closed, keeps its status and gets deleted_at."""
    project = await _make_project(db_session, test_client)
    shipment = await _make_shipment(db_session, project)
    cancelled_equipment = await _make_equipment(
        db_session, test_category, status=EquipmentStatus.AVAILABLE
    )
    returned_equipment = await _make_equipment(
        db_session, test_category, status=EquipmentStatus.AVAILABLE
    )
    open_equipment = await _make_equipment(
        db_session, test_category, status=EquipmentStatus.RENTED
    )
    cancelled = await _make_booking(
        db_session,
        test_client,
        cancelled_equipment,
        project,
        shipment,
        status=BookingStatus.CANCELLED,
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

    response = await _post_acceptance(
        async_client,
        project.id,
        shipment.id,
        accepted=[open_booking.id],
    )

    assert response.status_code == 200, response.text
    assert response.json()['status'] == 'COMPLETED'
    await db_session.refresh(shipment)
    await db_session.refresh(cancelled)
    await db_session.refresh(returned)
    await db_session.refresh(open_booking)
    assert shipment.status == ShipmentStatus.COMPLETED
    assert cancelled.booking_status == BookingStatus.CANCELLED
    assert cancelled.actual_return_date is None
    assert cancelled.deleted_at is not None
    assert returned.deleted_at is not None
    assert open_booking.deleted_at is not None


@pytest.mark.asyncio
async def test_all_live_cancelled_without_returns_does_not_complete(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """Only CANCELLED live positions without returns never auto-complete."""
    project = await _make_project(db_session, test_client)
    shipment = await _make_shipment(db_session, project)
    equipment = await _make_equipment(
        db_session, test_category, status=EquipmentStatus.AVAILABLE
    )
    cancelled = await _make_booking(
        db_session,
        test_client,
        equipment,
        project,
        shipment,
        status=BookingStatus.CANCELLED,
    )

    response = await _post_acceptance(async_client, project.id, shipment.id)

    assert response.status_code == 200, response.text
    assert response.json()['status'] == 'ACTIVE'
    await db_session.refresh(shipment)
    await db_session.refresh(cancelled)
    assert shipment.status == ShipmentStatus.ACTIVE
    assert cancelled.deleted_at is None


@pytest.mark.asyncio
async def test_no_live_positions_does_not_complete(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """Removed positions are not live, so an empty live set never completes."""
    project = await _make_project(db_session, test_client)
    shipment = await _make_shipment(db_session, project)
    equipment = await _make_equipment(
        db_session, test_category, status=EquipmentStatus.AVAILABLE
    )
    removed_at = datetime.now(timezone.utc)
    removed = await _make_booking(
        db_session,
        test_client,
        equipment,
        project,
        shipment,
        status=BookingStatus.COMPLETED,
        actual_return_date=PREVIOUS_ACCEPTANCE_DATE,
        deleted_at=removed_at,
        removed_at=removed_at,
    )

    response = await _post_acceptance(async_client, project.id, shipment.id)

    assert response.status_code == 200, response.text
    assert response.json()['status'] == 'ACTIVE'
    await db_session.refresh(shipment)
    await db_session.refresh(removed)
    assert shipment.status == ShipmentStatus.ACTIVE
    assert removed.deleted_at == removed_at


@pytest.mark.asyncio
@pytest.mark.parametrize(
    'open_status',
    [BookingStatus.ACTIVE, BookingStatus.OVERDUE, BookingStatus.CONFIRMED],
)
async def test_open_live_position_blocks_auto_completion(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
    open_status: BookingStatus,
) -> None:
    """Any open live position (ACTIVE/OVERDUE/CONFIRMED) keeps ACTIVE."""
    project = await _make_project(db_session, test_client)
    shipment = await _make_shipment(db_session, project)
    returned_equipment = await _make_equipment(
        db_session, test_category, status=EquipmentStatus.AVAILABLE
    )
    open_equipment = await _make_equipment(
        db_session, test_category, status=EquipmentStatus.RENTED
    )
    accepted_equipment = await _make_equipment(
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
    still_open = await _make_booking(
        db_session,
        test_client,
        open_equipment,
        project,
        shipment,
        status=open_status,
    )
    accepted = await _make_booking(
        db_session,
        test_client,
        accepted_equipment,
        project,
        shipment,
        status=BookingStatus.ACTIVE,
    )

    response = await _post_acceptance(
        async_client,
        project.id,
        shipment.id,
        accepted=[accepted.id],
    )

    assert response.status_code == 200, response.text
    assert response.json()['status'] == 'ACTIVE'
    await db_session.refresh(shipment)
    await db_session.refresh(returned)
    await db_session.refresh(still_open)
    await db_session.refresh(accepted)
    assert shipment.status == ShipmentStatus.ACTIVE
    assert accepted.actual_return_date == ACCEPTANCE_DATE
    assert accepted.deleted_at is None
    assert still_open.deleted_at is None
    assert returned.deleted_at is None


@pytest.mark.asyncio
async def test_deleted_at_without_removed_marker_counts_as_open_live(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """bookings.deleted_at does not exclude a position from the live set."""
    project = await _make_project(db_session, test_client)
    shipment = await _make_shipment(db_session, project)
    deleted_open_equipment = await _make_equipment(
        db_session, test_category, status=EquipmentStatus.RENTED
    )
    returned_equipment = await _make_equipment(
        db_session, test_category, status=EquipmentStatus.AVAILABLE
    )
    accepted_equipment = await _make_equipment(
        db_session, test_category, status=EquipmentStatus.RENTED
    )
    existing_deleted_at = datetime.now(timezone.utc)
    deleted_open = await _make_booking(
        db_session,
        test_client,
        deleted_open_equipment,
        project,
        shipment,
        status=BookingStatus.ACTIVE,
        deleted_at=existing_deleted_at,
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
    accepted = await _make_booking(
        db_session,
        test_client,
        accepted_equipment,
        project,
        shipment,
        status=BookingStatus.ACTIVE,
    )

    response = await _post_acceptance(
        async_client,
        project.id,
        shipment.id,
        accepted=[accepted.id],
    )

    assert response.status_code == 200, response.text
    assert response.json()['status'] == 'ACTIVE'
    await db_session.refresh(shipment)
    await db_session.refresh(deleted_open)
    await db_session.refresh(returned)
    await db_session.refresh(accepted)
    assert shipment.status == ShipmentStatus.ACTIVE
    assert deleted_open.deleted_at == existing_deleted_at
    assert returned.deleted_at is None
    assert accepted.deleted_at is None


@pytest.mark.asyncio
async def test_deleted_at_returned_position_completes_and_keeps_its_timestamp(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """A closed live position with deleted_at counts and keeps its timestamp."""
    project = await _make_project(db_session, test_client)
    shipment = await _make_shipment(db_session, project)
    returned_equipment = await _make_equipment(
        db_session, test_category, status=EquipmentStatus.AVAILABLE
    )
    accepted_equipment = await _make_equipment(
        db_session, test_category, status=EquipmentStatus.RENTED
    )
    existing_deleted_at = datetime.now(timezone.utc)
    returned = await _make_booking(
        db_session,
        test_client,
        returned_equipment,
        project,
        shipment,
        status=BookingStatus.COMPLETED,
        actual_return_date=PREVIOUS_ACCEPTANCE_DATE,
        deleted_at=existing_deleted_at,
    )
    accepted = await _make_booking(
        db_session,
        test_client,
        accepted_equipment,
        project,
        shipment,
        status=BookingStatus.ACTIVE,
    )

    response = await _post_acceptance(
        async_client,
        project.id,
        shipment.id,
        accepted=[accepted.id],
    )

    assert response.status_code == 200, response.text
    assert response.json()['status'] == 'COMPLETED'
    await db_session.refresh(shipment)
    await db_session.refresh(returned)
    await db_session.refresh(accepted)
    assert shipment.status == ShipmentStatus.COMPLETED
    assert returned.deleted_at == existing_deleted_at
    assert accepted.deleted_at is not None


@pytest.mark.asyncio
async def test_removed_open_position_does_not_block_auto_completion(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """A removed open position is not live and does not block completion."""
    project = await _make_project(db_session, test_client)
    shipment = await _make_shipment(db_session, project)
    returned_equipment = await _make_equipment(
        db_session, test_category, status=EquipmentStatus.AVAILABLE
    )
    accepted_equipment = await _make_equipment(
        db_session, test_category, status=EquipmentStatus.RENTED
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
    )
    accepted = await _make_booking(
        db_session,
        test_client,
        accepted_equipment,
        project,
        shipment,
        status=BookingStatus.ACTIVE,
    )
    removed_at = datetime.now(timezone.utc)
    removed = await _make_booking(
        db_session,
        test_client,
        removed_equipment,
        project,
        shipment,
        status=BookingStatus.ACTIVE,
        deleted_at=removed_at,
        removed_at=removed_at,
    )

    response = await _post_acceptance(
        async_client,
        project.id,
        shipment.id,
        accepted=[accepted.id],
    )

    assert response.status_code == 200, response.text
    assert response.json()['status'] == 'COMPLETED'
    await db_session.refresh(shipment)
    await db_session.refresh(returned)
    await db_session.refresh(accepted)
    await db_session.refresh(removed)
    await db_session.refresh(removed_equipment)
    assert shipment.status == ShipmentStatus.COMPLETED
    assert returned.deleted_at is not None
    assert accepted.deleted_at is not None
    assert accepted.actual_return_date == ACCEPTANCE_DATE
    assert removed.booking_status == BookingStatus.ACTIVE
    assert removed.actual_return_date is None
    assert removed.deleted_at == removed_at
    assert removed.removed_from_shipment_at == removed_at
    assert removed_equipment.status == EquipmentStatus.RENTED


@pytest.mark.asyncio
async def test_returned_non_final_live_position_counts_as_closed_and_cascades(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """actual_return_date closes a non-final position; cascade completes it."""
    project = await _make_project(db_session, test_client)
    shipment = await _make_shipment(db_session, project)
    historical_equipment = await _make_equipment(
        db_session, test_category, status=EquipmentStatus.RENTED
    )
    accepted_equipment = await _make_equipment(
        db_session, test_category, status=EquipmentStatus.RENTED
    )
    historical = await _make_booking(
        db_session,
        test_client,
        historical_equipment,
        project,
        shipment,
        status=BookingStatus.OVERDUE,
        actual_return_date=PREVIOUS_ACCEPTANCE_DATE,
    )
    accepted = await _make_booking(
        db_session,
        test_client,
        accepted_equipment,
        project,
        shipment,
        status=BookingStatus.ACTIVE,
    )

    response = await _post_acceptance(
        async_client,
        project.id,
        shipment.id,
        accepted=[accepted.id],
    )

    assert response.status_code == 200, response.text
    data = response.json()
    assert data['status'] == 'COMPLETED'
    response_bookings = {item['id']: item for item in data['bookings']}
    assert response_bookings[historical.id]['booking_status'] == 'COMPLETED'
    await db_session.refresh(shipment)
    await db_session.refresh(historical)
    await db_session.refresh(accepted)
    await db_session.refresh(historical_equipment)
    await db_session.refresh(accepted_equipment)
    assert shipment.status == ShipmentStatus.COMPLETED
    assert historical.booking_status == BookingStatus.COMPLETED
    assert historical.actual_return_date == PREVIOUS_ACCEPTANCE_DATE
    assert historical.deleted_at is not None
    assert historical.removed_from_shipment_at is None
    assert historical_equipment.status == EquipmentStatus.RENTED
    assert accepted.booking_status == BookingStatus.COMPLETED
    assert accepted.actual_return_date == ACCEPTANCE_DATE
    assert accepted.deleted_at is not None
    assert accepted_equipment.status == EquipmentStatus.AVAILABLE


@pytest.mark.asyncio
async def test_noop_acceptance_does_not_auto_complete(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """A request that changed no position never triggers auto-completion."""
    project = await _make_project(db_session, test_client)
    shipment = await _make_shipment(db_session, project)
    first_equipment = await _make_equipment(
        db_session, test_category, status=EquipmentStatus.AVAILABLE
    )
    second_equipment = await _make_equipment(
        db_session, test_category, status=EquipmentStatus.AVAILABLE
    )
    first = await _make_booking(
        db_session,
        test_client,
        first_equipment,
        project,
        shipment,
        status=BookingStatus.COMPLETED,
        actual_return_date=PREVIOUS_ACCEPTANCE_DATE,
    )
    second = await _make_booking(
        db_session,
        test_client,
        second_equipment,
        project,
        shipment,
        status=BookingStatus.COMPLETED,
        actual_return_date=PREVIOUS_ACCEPTANCE_DATE,
    )

    response = await _post_acceptance(
        async_client,
        project.id,
        shipment.id,
        accepted=[second.id],
        acceptance_date=ACCEPTANCE_DATE,
    )

    assert response.status_code == 200, response.text
    assert response.json()['status'] == 'ACTIVE'
    await db_session.refresh(shipment)
    await db_session.refresh(first)
    await db_session.refresh(second)
    assert shipment.status == ShipmentStatus.ACTIVE
    assert second.actual_return_date == PREVIOUS_ACCEPTANCE_DATE
    assert first.deleted_at is None
    assert second.deleted_at is None


@pytest.mark.asyncio
async def test_mixed_noop_request_does_not_auto_complete(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """No-op accepted and no-op reverted positions together change nothing."""
    project = await _make_project(db_session, test_client)
    shipment = await _make_shipment(db_session, project)
    returned_equipment = await _make_equipment(
        db_session, test_category, status=EquipmentStatus.AVAILABLE
    )
    completed_equipment = await _make_equipment(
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
    )
    completed = await _make_booking(
        db_session,
        test_client,
        completed_equipment,
        project,
        shipment,
        status=BookingStatus.COMPLETED,
    )

    response = await _post_acceptance(
        async_client,
        project.id,
        shipment.id,
        accepted=[returned.id],
        reverted=[completed.id],
    )

    assert response.status_code == 200, response.text
    assert response.json()['status'] == 'ACTIVE'
    await db_session.refresh(shipment)
    await db_session.refresh(returned)
    await db_session.refresh(completed)
    assert shipment.status == ShipmentStatus.ACTIVE
    assert returned.deleted_at is None
    assert completed.deleted_at is None
    assert completed.booking_status == BookingStatus.COMPLETED
    assert completed.actual_return_date is None


@pytest.mark.asyncio
async def test_mixed_noop_request_with_open_active_position_stays_active(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """No-op accepted and reverted ACTIVE positions keep the shipment ACTIVE."""
    project = await _make_project(db_session, test_client)
    shipment = await _make_shipment(db_session, project)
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

    response = await _post_acceptance(
        async_client,
        project.id,
        shipment.id,
        accepted=[returned.id],
        reverted=[open_booking.id],
    )

    assert response.status_code == 200, response.text
    assert response.json()['status'] == 'ACTIVE'
    await db_session.refresh(shipment)
    await db_session.refresh(returned)
    await db_session.refresh(open_booking)
    await db_session.refresh(open_equipment)
    assert shipment.status == ShipmentStatus.ACTIVE
    assert returned.deleted_at is None
    assert open_booking.booking_status == BookingStatus.ACTIVE
    assert open_booking.actual_return_date is None
    assert open_booking.deleted_at is None
    assert open_equipment.status == EquipmentStatus.RENTED


@pytest.mark.asyncio
async def test_noop_revert_does_not_auto_complete(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """Reverting a position without actual_return_date changes nothing."""
    project = await _make_project(db_session, test_client)
    shipment = await _make_shipment(db_session, project)
    returned_equipment = await _make_equipment(
        db_session, test_category, status=EquipmentStatus.AVAILABLE
    )
    completed_equipment = await _make_equipment(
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
    )
    completed = await _make_booking(
        db_session,
        test_client,
        completed_equipment,
        project,
        shipment,
        status=BookingStatus.COMPLETED,
    )

    response = await _post_acceptance(
        async_client,
        project.id,
        shipment.id,
        reverted=[completed.id],
    )

    assert response.status_code == 200, response.text
    assert response.json()['status'] == 'ACTIVE'
    await db_session.refresh(shipment)
    await db_session.refresh(returned)
    await db_session.refresh(completed)
    assert shipment.status == ShipmentStatus.ACTIVE
    assert completed.booking_status == BookingStatus.COMPLETED
    assert completed.actual_return_date is None
    assert completed.deleted_at is None
    assert returned.deleted_at is None


@pytest.mark.asyncio
async def test_mixed_request_recalculates_once_after_accept_and_noop_revert(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """Accepted delta plus a no-op revert recalculates from the fresh snapshot."""
    project = await _make_project(db_session, test_client)
    shipment = await _make_shipment(db_session, project)
    accepted_equipment = await _make_equipment(
        db_session, test_category, status=EquipmentStatus.RENTED
    )
    completed_equipment = await _make_equipment(
        db_session, test_category, status=EquipmentStatus.AVAILABLE
    )
    returned_equipment = await _make_equipment(
        db_session, test_category, status=EquipmentStatus.AVAILABLE
    )
    accepted = await _make_booking(
        db_session,
        test_client,
        accepted_equipment,
        project,
        shipment,
        status=BookingStatus.ACTIVE,
    )
    completed = await _make_booking(
        db_session,
        test_client,
        completed_equipment,
        project,
        shipment,
        status=BookingStatus.COMPLETED,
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

    cascade_calls: list[int] = []
    original_cascade = BookingRepository.apply_completion_cascade

    async def counting_cascade(self: BookingRepository, shipment_id: int) -> None:
        cascade_calls.append(shipment_id)
        await original_cascade(self, shipment_id)

    with patch.object(
        BookingRepository, 'apply_completion_cascade', new=counting_cascade
    ):
        response = await _post_acceptance(
            async_client,
            project.id,
            shipment.id,
            accepted=[accepted.id],
            reverted=[completed.id],
        )

    assert response.status_code == 200, response.text
    assert response.json()['status'] == 'COMPLETED'
    assert cascade_calls == [shipment.id]
    await db_session.refresh(shipment)
    await db_session.refresh(accepted)
    await db_session.refresh(completed)
    await db_session.refresh(returned)
    assert shipment.status == ShipmentStatus.COMPLETED
    assert accepted.booking_status == BookingStatus.COMPLETED
    assert accepted.actual_return_date == ACCEPTANCE_DATE
    assert accepted.deleted_at is not None
    assert completed.booking_status == BookingStatus.COMPLETED
    assert completed.actual_return_date is None
    assert completed.deleted_at is not None
    assert returned.deleted_at is not None


@pytest.mark.asyncio
async def test_mixed_accept_and_real_revert_leaves_shipment_active(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """A real revert leaves an open live position, so auto-completion waits."""
    project = await _make_project(db_session, test_client)
    shipment = await _make_shipment(db_session, project)
    accepted_equipment = await _make_equipment(
        db_session, test_category, status=EquipmentStatus.RENTED
    )
    reverted_equipment = await _make_equipment(
        db_session, test_category, status=EquipmentStatus.AVAILABLE
    )
    accepted = await _make_booking(
        db_session,
        test_client,
        accepted_equipment,
        project,
        shipment,
        status=BookingStatus.ACTIVE,
    )
    reverted = await _make_booking(
        db_session,
        test_client,
        reverted_equipment,
        project,
        shipment,
        status=BookingStatus.COMPLETED,
        actual_return_date=PREVIOUS_ACCEPTANCE_DATE,
    )

    response = await _post_acceptance(
        async_client,
        project.id,
        shipment.id,
        accepted=[accepted.id],
        reverted=[reverted.id],
    )

    assert response.status_code == 200, response.text
    assert response.json()['status'] == 'ACTIVE'
    await db_session.refresh(shipment)
    await db_session.refresh(accepted)
    await db_session.refresh(reverted)
    await db_session.refresh(accepted_equipment)
    await db_session.refresh(reverted_equipment)
    assert shipment.status == ShipmentStatus.ACTIVE
    assert accepted.booking_status == BookingStatus.COMPLETED
    assert accepted.actual_return_date == ACCEPTANCE_DATE
    assert accepted.deleted_at is None
    assert reverted.booking_status == BookingStatus.ACTIVE
    assert reverted.actual_return_date is None
    assert reverted.deleted_at is None
    assert reverted_equipment.status == EquipmentStatus.RENTED


@pytest.mark.asyncio
async def test_deleting_last_open_position_recalculates_and_completes(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """Deleting the last open position recalculates status in the same transaction."""
    project = await _make_project(db_session, test_client)
    shipment = await _make_shipment(db_session, project)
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

    response = await async_client.delete(f'/api/v1/bookings/{open_booking.id}')

    assert response.status_code in (200, 204), response.text
    await db_session.refresh(shipment)
    await db_session.refresh(returned)
    await db_session.refresh(open_booking)
    assert shipment.status == ShipmentStatus.COMPLETED
    assert open_booking.removed_from_shipment_at is not None
    assert returned.deleted_at is not None


@pytest.mark.asyncio
async def test_manual_booking_status_change_recalculates_and_completes(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """Closing the last open position recalculates status in the same transaction."""
    project = await _make_project(db_session, test_client)
    shipment = await _make_shipment(db_session, project)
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

    response = await async_client.patch(
        f'/api/v1/bookings/{open_booking.id}/status',
        json={'booking_status': 'COMPLETED'},
    )

    assert response.status_code == 200, response.text
    await db_session.refresh(shipment)
    await db_session.refresh(returned)
    await db_session.refresh(open_booking)
    assert shipment.status == ShipmentStatus.COMPLETED
    assert open_booking.booking_status == BookingStatus.COMPLETED
    assert returned.deleted_at is not None


@pytest.mark.asyncio
async def test_manual_shipment_patch_recalculates_and_cascades_once(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """PATCH recalculates status, cascades once, rejects manual reopen."""
    project = await _make_project(db_session, test_client)
    shipment = await _make_shipment(db_session, project)
    active_equipment = await _make_equipment(
        db_session, test_category, status=EquipmentStatus.RENTED
    )
    cancelled_equipment = await _make_equipment(
        db_session, test_category, status=EquipmentStatus.AVAILABLE
    )
    # Returned (closed) live position in a non-final status plus a cancelled
    # live position: all live positions are closed and one is returned, while
    # the stored shipment status is stale ACTIVE.
    active_booking = await _make_booking(
        db_session,
        test_client,
        active_equipment,
        project,
        shipment,
        status=BookingStatus.ACTIVE,
        actual_return_date=datetime.now(timezone.utc),
    )
    cancelled_booking = await _make_booking(
        db_session,
        test_client,
        cancelled_equipment,
        project,
        shipment,
        status=BookingStatus.CANCELLED,
    )

    cascade_calls: list[int] = []
    original_cascade = BookingRepository.apply_completion_cascade

    async def counting_cascade(self: BookingRepository, shipment_id: int) -> None:
        cascade_calls.append(shipment_id)
        await original_cascade(self, shipment_id)

    with patch.object(
        BookingRepository, 'apply_completion_cascade', new=counting_cascade
    ):
        first_patch = await async_client.patch(
            f'/api/v1/projects/{project.id}/shipments/{shipment.id}',
            json={'notes': 'trigger status recalculation'},
        )
    assert first_patch.status_code == 200, first_patch.text
    assert first_patch.json()['status'] == 'COMPLETED'
    assert cascade_calls == [shipment.id]
    await db_session.refresh(shipment)
    await db_session.refresh(active_booking)
    await db_session.refresh(cancelled_booking)
    first_deleted_at = active_booking.deleted_at
    cancelled_deleted_at = cancelled_booking.deleted_at
    assert shipment.status.value == 'COMPLETED'
    assert active_booking.booking_status == BookingStatus.COMPLETED
    assert active_booking.deleted_at is not None
    assert cancelled_booking.booking_status == BookingStatus.CANCELLED
    assert cancelled_booking.deleted_at is not None

    cascade_calls.clear()
    with patch.object(
        BookingRepository, 'apply_completion_cascade', new=counting_cascade
    ):
        repeat_patch = await async_client.patch(
            f'/api/v1/projects/{project.id}/shipments/{shipment.id}',
            json={'notes': 'second recalculation'},
        )
    assert repeat_patch.status_code == 200, repeat_patch.text
    assert repeat_patch.json()['status'] == 'COMPLETED'
    assert cascade_calls == []
    await db_session.refresh(active_booking)
    await db_session.refresh(cancelled_booking)
    assert active_booking.deleted_at == first_deleted_at
    assert cancelled_booking.deleted_at == cancelled_deleted_at

    reopen_patch = await async_client.patch(
        f'/api/v1/projects/{project.id}/shipments/{shipment.id}',
        json={'status': 'ACTIVE'},
    )
    assert reopen_patch.status_code == 400, reopen_patch.text
    assert 'only CANCELLED' in reopen_patch.text
    await db_session.refresh(shipment)
    await db_session.refresh(active_booking)
    await db_session.refresh(cancelled_booking)
    assert shipment.status.value == 'COMPLETED'
    assert active_booking.deleted_at == first_deleted_at
    assert cancelled_booking.deleted_at == cancelled_deleted_at


@pytest.mark.asyncio
async def test_manual_shipment_patch_cancelled_applies_cascade(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """Manual PATCH to CANCELLED applies the same live-position cascade."""
    project = await _make_project(db_session, test_client)
    shipment = await _make_shipment(db_session, project)
    active_equipment = await _make_equipment(
        db_session, test_category, status=EquipmentStatus.RENTED
    )
    cancelled_equipment = await _make_equipment(
        db_session, test_category, status=EquipmentStatus.AVAILABLE
    )
    active_booking = await _make_booking(
        db_session,
        test_client,
        active_equipment,
        project,
        shipment,
        status=BookingStatus.ACTIVE,
    )
    cancelled_booking = await _make_booking(
        db_session,
        test_client,
        cancelled_equipment,
        project,
        shipment,
        status=BookingStatus.CANCELLED,
    )

    response = await async_client.patch(
        f'/api/v1/projects/{project.id}/shipments/{shipment.id}',
        json={'status': 'CANCELLED'},
    )

    assert response.status_code == 200, response.text
    await db_session.refresh(shipment)
    await db_session.refresh(active_booking)
    await db_session.refresh(cancelled_booking)
    await db_session.refresh(active_equipment)
    assert shipment.status.value == 'CANCELLED'
    assert active_booking.booking_status == BookingStatus.COMPLETED
    assert active_booking.actual_return_date is None
    assert active_booking.deleted_at is not None
    assert cancelled_booking.booking_status == BookingStatus.CANCELLED
    assert cancelled_booking.deleted_at is not None
    assert active_equipment.status == EquipmentStatus.RENTED


@pytest.mark.asyncio
async def test_apply_completion_cascade_is_idempotent_and_skips_removed(
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """The repository helper is flush-only, idempotent and ignores removed rows."""
    project = await _make_project(db_session, test_client)
    shipment = await _make_shipment(db_session, project)
    active_equipment = await _make_equipment(
        db_session, test_category, status=EquipmentStatus.RENTED
    )
    removed_equipment = await _make_equipment(
        db_session, test_category, status=EquipmentStatus.AVAILABLE
    )
    preserved_equipment = await _make_equipment(
        db_session, test_category, status=EquipmentStatus.AVAILABLE
    )
    active_booking = await _make_booking(
        db_session,
        test_client,
        active_equipment,
        project,
        shipment,
        status=BookingStatus.ACTIVE,
    )
    removed_at = datetime.now(timezone.utc)
    removed_booking = await _make_booking(
        db_session,
        test_client,
        removed_equipment,
        project,
        shipment,
        status=BookingStatus.ACTIVE,
        removed_at=removed_at,
    )
    existing_deleted_at = datetime.now(timezone.utc)
    preserved_booking = await _make_booking(
        db_session,
        test_client,
        preserved_equipment,
        project,
        shipment,
        status=BookingStatus.ACTIVE,
        deleted_at=existing_deleted_at,
    )

    repository = BookingRepository(db_session)
    await repository.apply_completion_cascade(shipment.id)

    await db_session.refresh(active_booking)
    await db_session.refresh(removed_booking)
    await db_session.refresh(preserved_booking)
    assert active_booking.booking_status == BookingStatus.COMPLETED
    assert active_booking.deleted_at is not None
    assert active_booking.actual_return_date is None
    assert active_booking.removed_from_shipment_at is None
    assert removed_booking.booking_status == BookingStatus.ACTIVE
    assert removed_booking.deleted_at is None
    assert removed_booking.removed_from_shipment_at == removed_at
    assert preserved_booking.booking_status == BookingStatus.COMPLETED
    assert preserved_booking.deleted_at == existing_deleted_at
    first_deleted_at = active_booking.deleted_at

    await repository.apply_completion_cascade(shipment.id)

    await db_session.refresh(active_booking)
    await db_session.refresh(preserved_booking)
    assert active_booking.deleted_at == first_deleted_at
    assert preserved_booking.deleted_at == existing_deleted_at


@pytest.mark.asyncio
async def test_failed_acceptance_after_auto_complete_rolls_back_everything(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
    engine: AsyncEngine,
) -> None:
    """An error after status recalculation rolls back status and cascade."""
    project = await _make_project(db_session, test_client)
    shipment = await _make_shipment(db_session, project)
    equipment = await _make_equipment(
        db_session, test_category, status=EquipmentStatus.RENTED
    )
    booking = await _make_booking(
        db_session,
        test_client,
        equipment,
        project,
        shipment,
        status=BookingStatus.ACTIVE,
    )

    sessions = async_sessionmaker(engine, expire_on_commit=False, autoflush=False)

    async def broken_detail(
        self: ShipmentService, project_id: int, shipment_id: int
    ) -> dict[str, Any]:
        raise RuntimeError('detail assembly failed after completion')

    async with sessions() as session:
        service = ShipmentService(session)
        with patch.object(ShipmentService, 'get_shipment_detail', new=broken_detail):
            with pytest.raises(RuntimeError, match='detail assembly failed'):
                await service.apply_acceptance(
                    project_id=project.id,
                    shipment_id=shipment.id,
                    acceptance_date=ACCEPTANCE_DATE,
                    accepted_booking_ids=[booking.id],
                    reverted_booking_ids=[],
                )

    async with sessions() as check:
        stored_shipment = await check.get(Shipment, shipment.id)
        stored_booking = await check.get(Booking, booking.id)
        stored_equipment = await check.get(Equipment, equipment.id)
        assert stored_shipment is not None
        assert stored_booking is not None
        assert stored_equipment is not None
        assert stored_shipment.status == ShipmentStatus.ACTIVE
        assert stored_booking.booking_status == BookingStatus.ACTIVE
        assert stored_booking.actual_return_date is None
        assert stored_booking.deleted_at is None
        assert stored_equipment.status == EquipmentStatus.RENTED


@pytest.mark.asyncio
async def test_parallel_acceptances_of_two_positions_complete_shipment(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
    engine: AsyncEngine,
) -> None:
    """Concurrent acceptances serialize and recalculate on the fresh snapshot."""
    project = await _make_project(db_session, test_client)
    shipment = await _make_shipment(db_session, project)
    first_equipment = await _make_equipment(
        db_session, test_category, status=EquipmentStatus.RENTED
    )
    second_equipment = await _make_equipment(
        db_session, test_category, status=EquipmentStatus.RENTED
    )
    first = await _make_booking(
        db_session,
        test_client,
        first_equipment,
        project,
        shipment,
        status=BookingStatus.ACTIVE,
    )
    second = await _make_booking(
        db_session,
        test_client,
        second_equipment,
        project,
        shipment,
        status=BookingStatus.ACTIVE,
    )

    sessions = async_sessionmaker(engine, expire_on_commit=False, autoflush=False)
    ready = asyncio.Barrier(2)

    async def independent_session():
        async with sessions() as session:
            await ready.wait()
            yield session

    app.dependency_overrides[get_db] = independent_session
    responses = await asyncio.wait_for(
        asyncio.gather(
            _post_acceptance(
                async_client,
                project.id,
                shipment.id,
                accepted=[first.id],
            ),
            _post_acceptance(
                async_client,
                project.id,
                shipment.id,
                accepted=[second.id],
            ),
        ),
        timeout=15,
    )

    for response in responses:
        assert response.status_code == 200, response.text
    response_statuses = [response.json()['status'] for response in responses]
    assert sorted(response_statuses) == ['ACTIVE', 'COMPLETED']

    async with sessions() as check:
        stored_shipment = await check.get(Shipment, shipment.id)
        stored_first = await check.get(Booking, first.id)
        stored_second = await check.get(Booking, second.id)
        assert stored_shipment is not None
        assert stored_first is not None
        assert stored_second is not None
        assert stored_shipment.status == ShipmentStatus.COMPLETED
        for stored in (stored_first, stored_second):
            assert stored.booking_status == BookingStatus.COMPLETED
            assert stored.actual_return_date is not None
            assert stored.deleted_at is not None
            assert stored.removed_from_shipment_at is None
        rows = (
            (
                await check.execute(
                    select(Booking).where(Booking.shipment_id == shipment.id)
                )
            )
            .scalars()
            .all()
        )
        assert len(rows) == 2
