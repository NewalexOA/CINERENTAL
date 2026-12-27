"""Integration tests for the derived shipment status lifecycle."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from decimal import Decimal
from typing import Any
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
from backend.repositories import BookingRepository
from backend.services import shipment_status as shipment_status_module
from backend.services.booking import BookingService
from backend.services.shipment_status import sync_shipment_statuses

MANUAL_REJECTED_STATUSES = (
    'BOOKED',
    'ACTIVE',
    'OVERDUE',
    'COMPLETED',
)


def _period(kind: str) -> tuple[datetime, datetime]:
    """Return an aware UTC period for the given lifecycle phase."""
    now = datetime.now(timezone.utc).replace(microsecond=0)
    if kind == 'future':
        start = now + timedelta(days=1)
        end = now + timedelta(days=3)
    elif kind == 'active':
        start = now - timedelta(hours=2)
        end = now + timedelta(hours=6)
    elif kind == 'overdue':
        start = now - timedelta(days=3)
        end = now - timedelta(days=1)
    else:  # pragma: no cover - defensive
        raise ValueError(kind)
    # normalize_project_period treats an end at 00:00 as end-of-day.
    if end.hour == 0 and end.minute == 0 and end.second == 0:
        end += timedelta(minutes=5)
    return start, end


async def _make_equipment(
    db_session: AsyncSession, category: Category, name: str
) -> Equipment:
    equipment = Equipment(
        name=name,
        category_id=category.id,
        barcode=f'SL{uuid4().hex[:10]}',
        serial_number=f'SL-{uuid4().hex[:10]}',
        replacement_cost=1000,
        status=EquipmentStatus.AVAILABLE,
    )
    db_session.add(equipment)
    await db_session.commit()
    await db_session.refresh(equipment)
    return equipment


async def _create_project(
    async_client: AsyncClient,
    client_id: int,
    *,
    start: datetime | None = None,
    end: datetime | None = None,
) -> dict[str, Any]:
    payload: dict[str, Any] = {
        'name': f'Lifecycle project {uuid4().hex[:8]}',
        'client_id': client_id,
    }
    if start is not None and end is not None:
        payload['start_date'] = start.isoformat()
        payload['end_date'] = end.isoformat()
    response = await async_client.post('/api/v1/projects/', json=payload)
    assert response.status_code == 201, response.text
    return dict(response.json())


async def _create_shipment(
    async_client: AsyncClient,
    project_id: int,
    equipment_id: int,
    start: datetime,
    end: datetime,
) -> dict[str, Any]:
    response = await async_client.post(
        f'/api/v1/projects/{project_id}/shipments',
        json={
            'name': f'Отгрузка {uuid4().hex[:6]}',
            'start_date': start.isoformat(),
            'end_date': end.isoformat(),
            'bookings': [
                {
                    'equipment_id': equipment_id,
                    'start_date': start.isoformat(),
                    'end_date': end.isoformat(),
                    'quantity': 1,
                }
            ],
        },
    )
    assert response.status_code == 201, response.text
    return dict(response.json())


async def _acceptance(
    async_client: AsyncClient,
    project_id: int,
    shipment_id: int,
    *,
    accepted: list[int],
    reverted: list[int] | None = None,
    acceptance_date: datetime | None = None,
) -> Any:
    when = acceptance_date or datetime.now(timezone.utc).replace(microsecond=0)
    return await async_client.post(
        f'/api/v1/projects/{project_id}/shipments/{shipment_id}/acceptance',
        json={
            'acceptance_date': when.isoformat(),
            'accepted_booking_ids': accepted,
            'reverted_booking_ids': reverted or [],
        },
    )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ('kind', 'expected'),
    [
        ('future', 'BOOKED'),
        ('active', 'ACTIVE'),
        ('overdue', 'OVERDUE'),
    ],
)
async def test_create_shipment_sets_derived_status(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
    kind: str,
    expected: str,
) -> None:
    """Creation immediately derives BOOKED/ACTIVE/OVERDUE from the period."""
    project = await _create_project(async_client, test_client.id)
    equipment = await _make_equipment(db_session, test_category, f'Create {kind}')
    start, end = _period(kind)

    created = await _create_shipment(
        async_client, project['id'], equipment.id, start, end
    )
    assert created['status'] == expected

    detail = await async_client.get(
        f"/api/v1/projects/{project['id']}/shipments/{created['id']}"
    )
    assert detail.status_code == 200, detail.text
    assert detail.json()['status'] == expected


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ('kind', 'expected'),
    [
        ('future', 'BOOKED'),
        ('active', 'ACTIVE'),
        ('overdue', 'OVERDUE'),
    ],
)
async def test_create_project_with_bookings_sets_shipment_status(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
    kind: str,
    expected: str,
) -> None:
    """The first shipment of a new project gets its derived status."""
    equipment = await _make_equipment(db_session, test_category, f'Project {kind}')
    start, end = _period(kind)

    response = await async_client.post(
        '/api/v1/projects/',
        json={
            'name': f'Lifecycle project {uuid4().hex[:8]}',
            'client_id': test_client.id,
            'start_date': start.isoformat(),
            'end_date': end.isoformat(),
            'bookings': [
                {
                    'equipment_id': equipment.id,
                    'start_date': start.isoformat(),
                    'end_date': end.isoformat(),
                    'quantity': 1,
                }
            ],
        },
    )
    assert response.status_code == 201, response.text
    project_id = response.json()['id']
    detail = await async_client.get(f'/api/v1/projects/{project_id}')
    assert detail.status_code == 200, detail.text
    shipments = detail.json()['shipments']
    assert len(shipments) == 1
    assert shipments[0]['status'] == expected


@pytest.mark.asyncio
async def test_patch_dates_recomputes_status_across_period_phases(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """Updating the shipment period via PATCH recomputes status immediately."""
    project = await _create_project(async_client, test_client.id)
    equipment = await _make_equipment(db_session, test_category, 'Patch dates')
    future_start, future_end = _period('future')
    created = await _create_shipment(
        async_client, project['id'], equipment.id, future_start, future_end
    )
    assert created['status'] == 'BOOKED'
    url = f"/api/v1/projects/{project['id']}/shipments/{created['id']}"

    active_start, active_end = _period('active')
    to_active = await async_client.patch(
        url,
        json={
            'start_date': active_start.isoformat(),
            'end_date': active_end.isoformat(),
        },
    )
    assert to_active.status_code == 200, to_active.text
    assert to_active.json()['status'] == 'ACTIVE'

    overdue_start, overdue_end = _period('overdue')
    to_overdue = await async_client.patch(
        url,
        json={
            'start_date': overdue_start.isoformat(),
            'end_date': overdue_end.isoformat(),
        },
    )
    assert to_overdue.status_code == 200, to_overdue.text
    assert to_overdue.json()['status'] == 'OVERDUE'

    to_booked = await async_client.patch(
        url,
        json={
            'start_date': future_start.isoformat(),
            'end_date': future_end.isoformat(),
        },
    )
    assert to_booked.status_code == 200, to_booked.text
    assert to_booked.json()['status'] == 'BOOKED'


@pytest.mark.asyncio
@pytest.mark.parametrize('manual_status', MANUAL_REJECTED_STATUSES)
async def test_patch_rejects_manual_non_cancelled_statuses(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
    manual_status: str,
) -> None:
    """Any manual status other than CANCELLED is rejected."""
    project = await _create_project(async_client, test_client.id)
    equipment = await _make_equipment(
        db_session, test_category, f'Manual {manual_status}'
    )
    start, end = _period('active')
    created = await _create_shipment(
        async_client, project['id'], equipment.id, start, end
    )
    assert created['status'] == 'ACTIVE'

    response = await async_client.patch(
        f"/api/v1/projects/{project['id']}/shipments/{created['id']}",
        json={'status': manual_status},
    )
    assert response.status_code == 400, response.text
    detail = await async_client.get(
        f"/api/v1/projects/{project['id']}/shipments/{created['id']}"
    )
    assert detail.json()['status'] == 'ACTIVE'


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ('kind', 'expected'),
    [
        ('future', 'BOOKED'),
        ('active', 'ACTIVE'),
        ('overdue', 'OVERDUE'),
    ],
)
async def test_manual_cancel_allowed_from_open_statuses(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
    kind: str,
    expected: str,
) -> None:
    """BOOKED/ACTIVE/OVERDUE can be cancelled manually, idempotently, with cascade."""
    project = await _create_project(async_client, test_client.id)
    equipment = await _make_equipment(db_session, test_category, f'Cancel {kind}')
    start, end = _period(kind)
    created = await _create_shipment(
        async_client, project['id'], equipment.id, start, end
    )
    assert created['status'] == expected
    shipment_id = created['id']
    booking_id = created['bookings'][0]['id']
    url = f"/api/v1/projects/{project['id']}/shipments/{shipment_id}"

    cancelled = await async_client.patch(url, json={'status': 'CANCELLED'})
    assert cancelled.status_code == 200, cancelled.text
    assert cancelled.json()['status'] == 'CANCELLED'
    booking = await db_session.get(Booking, booking_id, populate_existing=True)
    assert booking is not None
    assert booking.booking_status == BookingStatus.COMPLETED
    deleted_at = booking.deleted_at
    assert deleted_at is not None

    repeated = await async_client.patch(url, json={'status': 'CANCELLED'})
    assert repeated.status_code == 200, repeated.text
    assert repeated.json()['status'] == 'CANCELLED'
    booking = await db_session.get(Booking, booking_id, populate_existing=True)
    assert booking is not None
    assert booking.deleted_at == deleted_at


@pytest.mark.asyncio
async def test_manual_cancel_rejected_for_completed_shipment(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """A COMPLETED shipment cannot be cancelled manually."""
    project = await _create_project(async_client, test_client.id)
    equipment = await _make_equipment(db_session, test_category, 'Cancel completed')
    start, end = _period('active')
    created = await _create_shipment(
        async_client, project['id'], equipment.id, start, end
    )
    shipment_id = created['id']
    booking_id = created['bookings'][0]['id']
    url = f"/api/v1/projects/{project['id']}/shipments/{shipment_id}"
    accepted = await _acceptance(
        async_client, project['id'], shipment_id, accepted=[booking_id]
    )
    assert accepted.status_code == 200, accepted.text
    assert accepted.json()['status'] == 'COMPLETED'

    response = await async_client.patch(url, json={'status': 'CANCELLED'})
    assert response.status_code == 400, response.text
    detail = await async_client.get(url)
    assert detail.json()['status'] == 'COMPLETED'
    booking = await db_session.get(Booking, booking_id, populate_existing=True)
    assert booking is not None
    assert booking.booking_status == BookingStatus.COMPLETED


@pytest.mark.asyncio
async def test_closed_shipments_reject_date_edits_but_allow_fields(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """COMPLETED/CANCELLED shipments reject period changes, but not text fields."""
    project = await _create_project(async_client, test_client.id)

    completed_equipment = await _make_equipment(
        db_session, test_category, 'Completed dates'
    )
    start, end = _period('active')
    completed = await _create_shipment(
        async_client, project['id'], completed_equipment.id, start, end
    )
    accepted = await _acceptance(
        async_client,
        project['id'],
        completed['id'],
        accepted=[completed['bookings'][0]['id']],
    )
    assert accepted.status_code == 200, accepted.text
    assert accepted.json()['status'] == 'COMPLETED'
    completed_url = f"/api/v1/projects/{project['id']}/shipments/{completed['id']}"
    new_start, new_end = _period('future')
    rejected = await async_client.patch(
        completed_url,
        json={
            'start_date': new_start.isoformat(),
            'end_date': new_end.isoformat(),
        },
    )
    assert rejected.status_code == 400, rejected.text
    assert 'shipment_status_forbidden' in rejected.text
    fields = await async_client.patch(
        completed_url, json={'name': 'Переименована', 'notes': 'Заметка'}
    )
    assert fields.status_code == 200, fields.text
    assert fields.json()['name'] == 'Переименована'
    assert fields.json()['status'] == 'COMPLETED'

    cancelled_equipment = await _make_equipment(
        db_session, test_category, 'Cancelled dates'
    )
    cancelled = await _create_shipment(
        async_client, project['id'], cancelled_equipment.id, new_start, new_end
    )
    cancelled_url = f"/api/v1/projects/{project['id']}/shipments/{cancelled['id']}"
    cancel_response = await async_client.patch(
        cancelled_url, json={'status': 'CANCELLED'}
    )
    assert cancel_response.status_code == 200, cancel_response.text
    rejected_cancelled = await async_client.patch(
        cancelled_url,
        json={
            'start_date': start.isoformat(),
            'end_date': end.isoformat(),
        },
    )
    assert rejected_cancelled.status_code == 400, rejected_cancelled.text
    assert 'shipment_status_forbidden' in rejected_cancelled.text
    cancelled_fields = await async_client.patch(
        cancelled_url, json={'notes': 'Отменённая заметка'}
    )
    assert cancelled_fields.status_code == 200, cancelled_fields.text
    assert cancelled_fields.json()['status'] == 'CANCELLED'


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ('kind', 'expected'),
    [
        ('future', 'BOOKED'),
        ('active', 'ACTIVE'),
        ('overdue', 'OVERDUE'),
    ],
)
async def test_acceptance_allowed_for_open_statuses(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
    kind: str,
    expected: str,
) -> None:
    """Acceptance works for BOOKED/ACTIVE/OVERDUE and completes on last return."""
    project = await _create_project(async_client, test_client.id)
    equipment = await _make_equipment(db_session, test_category, f'Accept {kind}')
    start, end = _period(kind)
    created = await _create_shipment(
        async_client, project['id'], equipment.id, start, end
    )
    assert created['status'] == expected
    booking_id = created['bookings'][0]['id']

    response = await _acceptance(
        async_client, project['id'], created['id'], accepted=[booking_id]
    )
    assert response.status_code == 200, response.text
    assert response.json()['status'] == 'COMPLETED'
    booking = response.json()['bookings'][0]
    assert booking['booking_status'] == 'COMPLETED'
    assert booking['actual_return_date'] is not None


@pytest.mark.asyncio
async def test_acceptance_rejected_for_cancelled_shipment(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """CANCELLED shipments reject acceptance requests."""
    project = await _create_project(async_client, test_client.id)
    equipment = await _make_equipment(db_session, test_category, 'Accept cancelled')
    start, end = _period('active')
    created = await _create_shipment(
        async_client, project['id'], equipment.id, start, end
    )
    booking_id = created['bookings'][0]['id']
    cancelled = await async_client.patch(
        f"/api/v1/projects/{project['id']}/shipments/{created['id']}",
        json={'status': 'CANCELLED'},
    )
    assert cancelled.status_code == 200, cancelled.text

    response = await _acceptance(
        async_client, project['id'], created['id'], accepted=[booking_id]
    )
    assert response.status_code == 400, response.text
    detail = response.json().get('detail', '')
    assert 'Приёмка недоступна' in detail
    booking = await db_session.get(Booking, booking_id, populate_existing=True)
    assert booking is not None
    assert booking.actual_return_date is None
    assert booking.booking_status == BookingStatus.COMPLETED


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ('kind', 'expected'),
    [
        ('future', 'BOOKED'),
        ('active', 'ACTIVE'),
        ('overdue', 'OVERDUE'),
    ],
)
async def test_reopen_after_revert_uses_date_based_status(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
    kind: str,
    expected: str,
) -> None:
    """Reverting a returned position from COMPLETED returns to BOOKED/ACTIVE/OVERDUE."""
    project = await _create_project(async_client, test_client.id)
    equipment = await _make_equipment(db_session, test_category, f'Reopen {kind}')
    start, end = _period(kind)
    created = await _create_shipment(
        async_client, project['id'], equipment.id, start, end
    )
    shipment_id = created['id']
    booking_id = created['bookings'][0]['id']
    accepted = await _acceptance(
        async_client, project['id'], shipment_id, accepted=[booking_id]
    )
    assert accepted.status_code == 200, accepted.text
    assert accepted.json()['status'] == 'COMPLETED'

    reverted = await _acceptance(
        async_client, project['id'], shipment_id, accepted=[], reverted=[booking_id]
    )
    assert reverted.status_code == 200, reverted.text
    assert reverted.json()['status'] == expected
    booking = reverted.json()['bookings'][0]
    assert booking['booking_status'] == 'ACTIVE'
    assert booking['actual_return_date'] is None


# ---------------------------------------------------------------------------
# Background synchronization
# ---------------------------------------------------------------------------


async def _make_shipment_row(
    db_session: AsyncSession,
    project: Project,
    client: Client,
    *,
    start: datetime,
    end: datetime,
    status: ShipmentStatus,
    number: int = 1,
    deleted_at: datetime | None = None,
) -> Shipment:
    shipment = Shipment(
        project_id=project.id,
        number=number,
        name=f'Sync shipment {number} {uuid4().hex[:4]}',
        contact_client_id=client.id,
        start_date=start,
        end_date=end,
        status=status,
        deleted_at=deleted_at,
    )
    db_session.add(shipment)
    await db_session.commit()
    await db_session.refresh(shipment)
    return shipment


async def _make_booking_row(
    db_session: AsyncSession,
    project: Project,
    shipment: Shipment,
    equipment: Equipment,
    client: Client,
    *,
    status: BookingStatus = BookingStatus.ACTIVE,
    actual_return_date: datetime | None = None,
    deleted_at: datetime | None = None,
    removed_from_shipment_at: datetime | None = None,
) -> Booking:
    booking = Booking(
        client_id=client.id,
        contact_client_id=client.id,
        equipment_id=equipment.id,
        project_id=project.id,
        shipment_id=shipment.id,
        start_date=shipment.start_date,
        end_date=shipment.end_date,
        booking_status=status,
        payment_status=PaymentStatus.PENDING,
        total_amount=Decimal('0.00'),
        deposit_amount=Decimal('0.00'),
        paid_amount=Decimal('0.00'),
        actual_return_date=actual_return_date,
        deleted_at=deleted_at,
        removed_from_shipment_at=removed_from_shipment_at,
    )
    db_session.add(booking)
    await db_session.commit()
    await db_session.refresh(booking)
    return booking


async def _make_db_project(db_session: AsyncSession, client: Client) -> Project:
    project = Project(
        name=f'Sync project {uuid4().hex[:8]}',
        client_id=client.id,
        status=ProjectStatus.ACTIVE,
    )
    db_session.add(project)
    await db_session.commit()
    await db_session.refresh(project)
    return project


async def _load_shipment(engine: AsyncEngine, shipment_id: int) -> Shipment:
    sessions = async_sessionmaker(engine, expire_on_commit=False, autoflush=False)
    async with sessions() as session:
        shipment = await session.get(Shipment, shipment_id)
        assert shipment is not None
        return shipment


async def _load_booking(engine: AsyncEngine, booking_id: int) -> Booking:
    sessions = async_sessionmaker(engine, expire_on_commit=False, autoflush=False)
    async with sessions() as session:
        booking = await session.get(Booking, booking_id)
        assert booking is not None
        return booking


@pytest.mark.asyncio
async def test_sync_applies_period_transitions_and_completion_cascade(
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
    engine: AsyncEngine,
) -> None:
    """Sync moves BOOKED->ACTIVE, ACTIVE->OVERDUE and ACTIVE->COMPLETED with cascade."""
    fixed_now = datetime(2026, 12, 24, 12, 0, tzinfo=timezone.utc)
    project = await _make_db_project(db_session, test_client)
    session_factory = async_sessionmaker(
        engine, expire_on_commit=False, autoflush=False
    )

    equipment_start = await _make_equipment(db_session, test_category, 'Sync start')
    starting = await _make_shipment_row(
        db_session,
        project,
        test_client,
        start=fixed_now - timedelta(hours=1),
        end=fixed_now + timedelta(hours=5),
        status=ShipmentStatus.BOOKED,
        number=1,
    )
    await _make_booking_row(db_session, project, starting, equipment_start, test_client)

    equipment_end = await _make_equipment(db_session, test_category, 'Sync overdue')
    ending = await _make_shipment_row(
        db_session,
        project,
        test_client,
        start=fixed_now - timedelta(hours=10),
        end=fixed_now - timedelta(hours=1),
        status=ShipmentStatus.ACTIVE,
        number=2,
    )
    await _make_booking_row(db_session, project, ending, equipment_end, test_client)

    equipment_returned = await _make_equipment(
        db_session, test_category, 'Sync returned'
    )
    equipment_cancelled = await _make_equipment(
        db_session, test_category, 'Sync cancelled position'
    )
    completing = await _make_shipment_row(
        db_session,
        project,
        test_client,
        start=fixed_now + timedelta(days=1),
        end=fixed_now + timedelta(days=2),
        status=ShipmentStatus.ACTIVE,
        number=3,
    )
    returned_booking = await _make_booking_row(
        db_session,
        project,
        completing,
        equipment_returned,
        test_client,
        status=BookingStatus.ACTIVE,
        actual_return_date=fixed_now - timedelta(hours=2),
    )
    cancelled_booking = await _make_booking_row(
        db_session,
        project,
        completing,
        equipment_cancelled,
        test_client,
        status=BookingStatus.CANCELLED,
    )

    changed = await sync_shipment_statuses(session_factory, now=fixed_now)
    assert changed == 3

    assert (await _load_shipment(engine, starting.id)).status == ShipmentStatus.ACTIVE
    assert (await _load_shipment(engine, ending.id)).status == ShipmentStatus.OVERDUE
    assert (
        await _load_shipment(engine, completing.id)
    ).status == ShipmentStatus.COMPLETED

    returned_after = await _load_booking(engine, returned_booking.id)
    assert returned_after.booking_status == BookingStatus.COMPLETED
    assert returned_after.actual_return_date == fixed_now - timedelta(hours=2)
    assert returned_after.deleted_at is not None
    cancelled_after = await _load_booking(engine, cancelled_booking.id)
    assert cancelled_after.booking_status == BookingStatus.CANCELLED
    assert cancelled_after.deleted_at is not None
    cancelled_deleted_at = cancelled_after.deleted_at

    # Repeated sync is idempotent: nothing changes, cascade is not re-applied.
    assert await sync_shipment_statuses(session_factory, now=fixed_now) == 0
    assert (
        await _load_booking(engine, cancelled_booking.id)
    ).deleted_at == cancelled_deleted_at
    assert (
        await _load_shipment(engine, completing.id)
    ).status == ShipmentStatus.COMPLETED


@pytest.mark.asyncio
async def test_sync_skips_final_cancelled_and_deleted_shipments(
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
    engine: AsyncEngine,
) -> None:
    """COMPLETED, CANCELLED and soft-deleted shipments are not recalculated."""
    fixed_now = datetime(2026, 12, 24, 12, 0, tzinfo=timezone.utc)
    project = await _make_db_project(db_session, test_client)
    session_factory = async_sessionmaker(
        engine, expire_on_commit=False, autoflush=False
    )
    past_start = fixed_now - timedelta(days=3)
    past_end = fixed_now - timedelta(days=1)

    equipment = await _make_equipment(db_session, test_category, 'Sync skip 1')
    completed = await _make_shipment_row(
        db_session,
        project,
        test_client,
        start=past_start,
        end=past_end,
        status=ShipmentStatus.COMPLETED,
        number=1,
    )
    completed_booking = await _make_booking_row(
        db_session,
        project,
        completed,
        equipment,
        test_client,
    )

    cancelled_equipment = await _make_equipment(
        db_session, test_category, 'Sync skip 2'
    )
    cancelled = await _make_shipment_row(
        db_session,
        project,
        test_client,
        start=past_start,
        end=past_end,
        status=ShipmentStatus.CANCELLED,
        number=2,
    )
    cancelled_booking = await _make_booking_row(
        db_session,
        project,
        cancelled,
        cancelled_equipment,
        test_client,
        status=BookingStatus.ACTIVE,
        deleted_at=fixed_now - timedelta(days=2),
    )

    deleted_equipment = await _make_equipment(db_session, test_category, 'Sync skip 3')
    deleted = await _make_shipment_row(
        db_session,
        project,
        test_client,
        start=past_start,
        end=past_end,
        status=ShipmentStatus.ACTIVE,
        number=3,
        deleted_at=fixed_now - timedelta(days=2),
    )
    await _make_booking_row(
        db_session, project, deleted, deleted_equipment, test_client
    )

    assert await sync_shipment_statuses(session_factory, now=fixed_now) == 0

    assert (
        await _load_shipment(engine, completed.id)
    ).status == ShipmentStatus.COMPLETED
    assert (
        await _load_shipment(engine, cancelled.id)
    ).status == ShipmentStatus.CANCELLED
    assert (await _load_shipment(engine, deleted.id)).status == ShipmentStatus.ACTIVE
    assert (await _load_booking(engine, completed_booking.id)).deleted_at is None
    cancelled_row = await _load_booking(engine, cancelled_booking.id)
    assert cancelled_row.booking_status == BookingStatus.ACTIVE
    assert cancelled_row.deleted_at == fixed_now - timedelta(days=2)


@pytest.mark.asyncio
async def test_sync_without_live_positions_sets_booked(
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
    engine: AsyncEngine,
) -> None:
    """An unfinished shipment whose live set is empty becomes BOOKED."""
    fixed_now = datetime(2026, 12, 24, 12, 0, tzinfo=timezone.utc)
    project = await _make_db_project(db_session, test_client)
    session_factory = async_sessionmaker(
        engine, expire_on_commit=False, autoflush=False
    )
    equipment = await _make_equipment(db_session, test_category, 'Sync empty')
    shipment = await _make_shipment_row(
        db_session,
        project,
        test_client,
        start=fixed_now - timedelta(hours=10),
        end=fixed_now - timedelta(hours=1),
        status=ShipmentStatus.ACTIVE,
        number=1,
    )
    await _make_booking_row(
        db_session,
        project,
        shipment,
        equipment,
        test_client,
        removed_from_shipment_at=fixed_now - timedelta(hours=3),
    )

    assert await sync_shipment_statuses(session_factory, now=fixed_now) == 1
    assert (await _load_shipment(engine, shipment.id)).status == ShipmentStatus.BOOKED


# ---------------------------------------------------------------------------
# Post-review regressions: AD-15 seconds, PATCH no-op/status stability,
# position composition recalculation and sync locking
# ---------------------------------------------------------------------------


def _shift_one_second(value: datetime) -> datetime:
    """Shift a datetime by one second without crossing a minute boundary."""
    if value.second < 59:
        return value + timedelta(seconds=1)
    return value - timedelta(seconds=1)


def _iso(value: str) -> datetime:
    return datetime.fromisoformat(value.replace('Z', '+00:00'))


@pytest.mark.asyncio
async def test_seconds_only_period_change_rejected_for_closed_shipments(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """AD-15: a seconds-level shift cannot bypass frozen dates."""
    project = await _create_project(async_client, test_client.id)
    start, end = _period('active')

    completed_equipment = await _make_equipment(
        db_session, test_category, 'AD15 completed'
    )
    completed = await _create_shipment(
        async_client, project['id'], completed_equipment.id, start, end
    )
    accepted = await _acceptance(
        async_client,
        project['id'],
        completed['id'],
        accepted=[completed['bookings'][0]['id']],
    )
    assert accepted.status_code == 200, accepted.text
    assert accepted.json()['status'] == 'COMPLETED'
    completed_url = f"/api/v1/projects/{project['id']}/shipments/{completed['id']}"
    shifted_start = _shift_one_second(start)
    rejected_completed = await async_client.patch(
        completed_url,
        json={
            'start_date': shifted_start.isoformat(),
            'end_date': end.isoformat(),
        },
    )
    assert rejected_completed.status_code == 400, rejected_completed.text
    assert 'shipment_status_forbidden' in rejected_completed.text
    detail = (await async_client.get(completed_url)).json()
    assert _iso(detail['start_date']) == start
    assert _iso(detail['end_date']) == end

    cancelled_equipment = await _make_equipment(
        db_session, test_category, 'AD15 cancelled'
    )
    cancelled = await _create_shipment(
        async_client, project['id'], cancelled_equipment.id, start, end
    )
    cancelled_url = f"/api/v1/projects/{project['id']}/shipments/{cancelled['id']}"
    cancel_response = await async_client.patch(
        cancelled_url, json={'status': 'CANCELLED'}
    )
    assert cancel_response.status_code == 200, cancel_response.text
    shifted_end = _shift_one_second(end)
    rejected_cancelled = await async_client.patch(
        cancelled_url,
        json={
            'start_date': start.isoformat(),
            'end_date': shifted_end.isoformat(),
        },
    )
    assert rejected_cancelled.status_code == 400, rejected_cancelled.text
    assert 'shipment_status_forbidden' in rejected_cancelled.text
    cancelled_detail = (await async_client.get(cancelled_url)).json()
    assert _iso(cancelled_detail['start_date']) == start
    assert _iso(cancelled_detail['end_date']) == end


@pytest.mark.asyncio
async def test_identical_period_patch_skips_position_checks(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A PATCH repeating the exact period is a no-op without availability checks."""
    from backend.repositories import EquipmentRepository

    project = await _create_project(async_client, test_client.id)
    equipment = await _make_equipment(db_session, test_category, 'Same period')
    start, end = _period('active')
    created = await _create_shipment(
        async_client, project['id'], equipment.id, start, end
    )
    url = f"/api/v1/projects/{project['id']}/shipments/{created['id']}"

    async def _fail_check(*args: Any, **kwargs: Any) -> bool:
        raise AssertionError('check_availability must not run for an identical period')

    monkeypatch.setattr(EquipmentRepository, 'check_availability', _fail_check)
    response = await async_client.patch(
        url,
        json={
            'start_date': created['start_date'],
            'end_date': created['end_date'],
        },
    )
    assert response.status_code == 200, response.text
    assert response.json().get('date_conflicts', []) == []


@pytest.mark.asyncio
async def test_field_patch_preserves_legacy_completed_status(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """Non-period PATCH never downgrades a legacy COMPLETED shipment."""
    project = await _create_project(async_client, test_client.id)
    start, end = _period('active')

    # Case 1: live positions closed without actual_return_date.
    closed_equipment = await _make_equipment(db_session, test_category, 'Legacy closed')
    closed = await _create_shipment(
        async_client, project['id'], closed_equipment.id, start, end
    )
    closed_booking = await db_session.get(
        Booking, closed['bookings'][0]['id'], populate_existing=True
    )
    closed_shipment = await db_session.get(
        Shipment, closed['id'], populate_existing=True
    )
    assert closed_booking is not None and closed_shipment is not None
    closed_booking.booking_status = BookingStatus.COMPLETED
    closed_booking.actual_return_date = None
    closed_shipment.status = ShipmentStatus.COMPLETED
    await db_session.commit()

    closed_url = f"/api/v1/projects/{project['id']}/shipments/{closed['id']}"
    patched = await async_client.patch(
        closed_url, json={'name': 'Legacy renamed', 'notes': 'Legacy notes'}
    )
    assert patched.status_code == 200, patched.text
    assert patched.json()['status'] == 'COMPLETED'

    # Case 2: no live positions at all.
    removed_equipment = await _make_equipment(
        db_session, test_category, 'Legacy no live'
    )
    removed = await _create_shipment(
        async_client, project['id'], removed_equipment.id, start, end
    )
    removed_booking = await db_session.get(
        Booking, removed['bookings'][0]['id'], populate_existing=True
    )
    removed_shipment = await db_session.get(
        Shipment, removed['id'], populate_existing=True
    )
    assert removed_booking is not None and removed_shipment is not None
    removed_booking.booking_status = BookingStatus.COMPLETED
    removed_booking.removed_from_shipment_at = datetime.now(timezone.utc)
    removed_booking.deleted_at = datetime.now(timezone.utc)
    removed_shipment.status = ShipmentStatus.COMPLETED
    await db_session.commit()

    removed_url = f"/api/v1/projects/{project['id']}/shipments/{removed['id']}"
    patched_empty = await async_client.patch(
        removed_url, json={'notes': 'Still completed'}
    )
    assert patched_empty.status_code == 200, patched_empty.text
    assert patched_empty.json()['status'] == 'COMPLETED'


@pytest.mark.asyncio
async def test_sync_skips_locked_shipment_and_processes_the_rest(
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
    engine: AsyncEngine,
) -> None:
    """Sync uses SKIP LOCKED so a concurrent writer never blocks the pass."""
    from sqlalchemy import select

    fixed_now = datetime(2026, 12, 24, 12, 0, tzinfo=timezone.utc)
    project = await _make_db_project(db_session, test_client)
    session_factory = async_sessionmaker(
        engine, expire_on_commit=False, autoflush=False
    )

    first_equipment = await _make_equipment(db_session, test_category, 'Locked sync')
    first = await _make_shipment_row(
        db_session,
        project,
        test_client,
        start=fixed_now - timedelta(hours=1),
        end=fixed_now + timedelta(hours=5),
        status=ShipmentStatus.BOOKED,
        number=1,
    )
    await _make_booking_row(db_session, project, first, first_equipment, test_client)

    second_equipment = await _make_equipment(db_session, test_category, 'Unlocked sync')
    second = await _make_shipment_row(
        db_session,
        project,
        test_client,
        start=fixed_now - timedelta(hours=1),
        end=fixed_now + timedelta(hours=5),
        status=ShipmentStatus.BOOKED,
        number=2,
    )
    await _make_booking_row(db_session, project, second, second_equipment, test_client)

    locker = session_factory()
    try:
        await locker.begin()
        await locker.execute(
            select(Shipment).where(Shipment.id == first.id).with_for_update()
        )
        assert await sync_shipment_statuses(session_factory, now=fixed_now) == 1
        assert (await _load_shipment(engine, first.id)).status == ShipmentStatus.BOOKED
        assert (await _load_shipment(engine, second.id)).status == ShipmentStatus.ACTIVE
    finally:
        await locker.rollback()
        await locker.close()

    assert await sync_shipment_statuses(session_factory, now=fixed_now) == 1
    assert (await _load_shipment(engine, first.id)).status == ShipmentStatus.ACTIVE


@pytest.mark.asyncio
async def test_position_delete_and_add_recalculate_status_in_same_transaction(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """Deleting the last live position -> BOOKED; adding one -> ACTIVE."""
    project = await _create_project(async_client, test_client.id)
    start, end = _period('active')
    first_equipment = await _make_equipment(db_session, test_category, 'Compose first')
    created = await _create_shipment(
        async_client, project['id'], first_equipment.id, start, end
    )
    assert created['status'] == 'ACTIVE'
    shipment_id = created['id']
    booking_id = created['bookings'][0]['id']
    url = f"/api/v1/projects/{project['id']}/shipments/{shipment_id}"

    deleted = await async_client.delete(f'/api/v1/bookings/{booking_id}')
    assert deleted.status_code == 204, deleted.text
    assert (await async_client.get(url)).json()['status'] == 'BOOKED'

    second_equipment = await _make_equipment(
        db_session, test_category, 'Compose second'
    )
    added = await async_client.post(
        f"/api/v1/bookings/batch?project_id={project['id']}&shipment_id={shipment_id}",
        json=[
            {
                'equipment_id': second_equipment.id,
                'start_date': start.isoformat(),
                'end_date': end.isoformat(),
                'quantity': 1,
            }
        ],
    )
    assert added.status_code == 201, added.text
    assert (await async_client.get(url)).json()['status'] == 'ACTIVE'


@pytest.mark.asyncio
async def test_delete_open_position_completes_shipment_with_cascade(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """Deleting the last open position completes a shipment with a return."""
    project = await _create_project(async_client, test_client.id)
    start, end = _period('active')
    returned_equipment = await _make_equipment(
        db_session, test_category, 'Returned position'
    )
    open_equipment = await _make_equipment(db_session, test_category, 'Open position')
    response = await async_client.post(
        f"/api/v1/projects/{project['id']}/shipments",
        json={
            'name': 'Complete on delete',
            'start_date': start.isoformat(),
            'end_date': end.isoformat(),
            'bookings': [
                {
                    'equipment_id': returned_equipment.id,
                    'start_date': start.isoformat(),
                    'end_date': end.isoformat(),
                    'quantity': 1,
                },
                {
                    'equipment_id': open_equipment.id,
                    'start_date': start.isoformat(),
                    'end_date': end.isoformat(),
                    'quantity': 1,
                },
            ],
        },
    )
    assert response.status_code == 201, response.text
    created = response.json()
    shipment_id = created['id']
    by_equipment = {booking['equipment_id']: booking for booking in created['bookings']}
    returned_id = by_equipment[returned_equipment.id]['id']
    open_id = by_equipment[open_equipment.id]['id']

    accepted = await _acceptance(
        async_client, project['id'], shipment_id, accepted=[returned_id]
    )
    assert accepted.status_code == 200, accepted.text
    assert accepted.json()['status'] == 'ACTIVE'

    deleted = await async_client.delete(f'/api/v1/bookings/{open_id}')
    assert deleted.status_code == 204, deleted.text

    detail = await async_client.get(
        f"/api/v1/projects/{project['id']}/shipments/{shipment_id}"
    )
    assert detail.status_code == 200, detail.text
    assert detail.json()['status'] == 'COMPLETED'
    returned_booking = await db_session.get(
        Booking, returned_id, populate_existing=True
    )
    assert returned_booking is not None
    assert returned_booking.booking_status == BookingStatus.COMPLETED
    assert returned_booking.deleted_at is not None


@pytest.mark.asyncio
async def test_manual_booking_status_change_recalculates_shipment_status(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """Closing the last open position via /status completes the shipment."""
    project = await _create_project(async_client, test_client.id)
    start, end = _period('active')
    returned_equipment = await _make_equipment(
        db_session, test_category, 'Status returned'
    )
    closing_equipment = await _make_equipment(
        db_session, test_category, 'Status closing'
    )
    response = await async_client.post(
        f"/api/v1/projects/{project['id']}/shipments",
        json={
            'name': 'Complete on status',
            'start_date': start.isoformat(),
            'end_date': end.isoformat(),
            'bookings': [
                {
                    'equipment_id': returned_equipment.id,
                    'start_date': start.isoformat(),
                    'end_date': end.isoformat(),
                    'quantity': 1,
                },
                {
                    'equipment_id': closing_equipment.id,
                    'start_date': start.isoformat(),
                    'end_date': end.isoformat(),
                    'quantity': 1,
                },
            ],
        },
    )
    assert response.status_code == 201, response.text
    created = response.json()
    shipment_id = created['id']
    by_equipment = {booking['equipment_id']: booking for booking in created['bookings']}
    returned_id = by_equipment[returned_equipment.id]['id']
    closing_id = by_equipment[closing_equipment.id]['id']

    accepted = await _acceptance(
        async_client, project['id'], shipment_id, accepted=[returned_id]
    )
    assert accepted.status_code == 200, accepted.text

    status_changed = await async_client.patch(
        f'/api/v1/bookings/{closing_id}/status',
        json={'booking_status': 'COMPLETED'},
    )
    assert status_changed.status_code == 200, status_changed.text

    detail = await async_client.get(
        f"/api/v1/projects/{project['id']}/shipments/{shipment_id}"
    )
    assert detail.status_code == 200, detail.text
    assert detail.json()['status'] == 'COMPLETED'


@pytest.mark.asyncio
@pytest.mark.parametrize('batch_size', [1, 2])
async def test_sync_processes_multiple_keyset_batches(
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
    engine: AsyncEngine,
    monkeypatch: pytest.MonkeyPatch,
    batch_size: int,
) -> None:
    """Sync advances the keyset cursor across several batches without gaps."""
    fixed_now = datetime(2026, 12, 24, 12, 0, tzinfo=timezone.utc)
    project = await _make_db_project(db_session, test_client)
    session_factory = async_sessionmaker(
        engine, expire_on_commit=False, autoflush=False
    )
    shipments: list[Shipment] = []
    for index in range(5):
        equipment = await _make_equipment(
            db_session, test_category, f'Batch sync {batch_size}-{index}'
        )
        shipment = await _make_shipment_row(
            db_session,
            project,
            test_client,
            start=fixed_now - timedelta(hours=1),
            end=fixed_now + timedelta(hours=5),
            status=ShipmentStatus.BOOKED,
            number=index + 1,
        )
        await _make_booking_row(db_session, project, shipment, equipment, test_client)
        shipments.append(shipment)

    monkeypatch.setattr(shipment_status_module, 'SYNC_BATCH_SIZE', batch_size)
    changed = await sync_shipment_statuses(session_factory, now=fixed_now)
    assert changed == len(shipments)
    for shipment in shipments:
        assert (
            await _load_shipment(engine, shipment.id)
        ).status == ShipmentStatus.ACTIVE


@pytest.mark.asyncio
async def test_sync_batch_error_rolls_back_and_continues(
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
    engine: AsyncEngine,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A failing batch is rolled back; the next keyset batch is still synced."""
    fixed_now = datetime(2026, 12, 24, 12, 0, tzinfo=timezone.utc)
    project = await _make_db_project(db_session, test_client)
    session_factory = async_sessionmaker(
        engine, expire_on_commit=False, autoflush=False
    )

    first_equipment = await _make_equipment(
        db_session, test_category, 'Batch error completing'
    )
    first = await _make_shipment_row(
        db_session,
        project,
        test_client,
        start=fixed_now + timedelta(days=1),
        end=fixed_now + timedelta(days=2),
        status=ShipmentStatus.ACTIVE,
        number=1,
    )
    await _make_booking_row(
        db_session,
        project,
        first,
        first_equipment,
        test_client,
        actual_return_date=fixed_now - timedelta(hours=2),
    )

    second_equipment = await _make_equipment(
        db_session, test_category, 'Batch error active'
    )
    second = await _make_shipment_row(
        db_session,
        project,
        test_client,
        start=fixed_now - timedelta(hours=1),
        end=fixed_now + timedelta(hours=5),
        status=ShipmentStatus.BOOKED,
        number=2,
    )
    await _make_booking_row(db_session, project, second, second_equipment, test_client)

    original_cascade = BookingRepository.apply_completion_cascade

    async def failing_cascade(self: BookingRepository, shipment_id: int) -> None:
        if shipment_id == first.id:
            raise RuntimeError('cascade failure')
        await original_cascade(self, shipment_id)

    monkeypatch.setattr(BookingRepository, 'apply_completion_cascade', failing_cascade)
    monkeypatch.setattr(shipment_status_module, 'SYNC_BATCH_SIZE', 1)

    changed = await sync_shipment_statuses(session_factory, now=fixed_now)
    assert changed == 1
    assert (await _load_shipment(engine, first.id)).status == ShipmentStatus.ACTIVE
    assert (await _load_shipment(engine, second.id)).status == ShipmentStatus.ACTIVE


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ('kind', 'expected'),
    [('active', ShipmentStatus.ACTIVE), ('overdue', ShipmentStatus.OVERDUE)],
)
async def test_create_booking_recalculates_empty_shipment_status(
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
    kind: str,
    expected: ShipmentStatus,
) -> None:
    """Adding the first live position derives the status of an empty shipment."""
    start, end = _period(kind)
    project = await _make_db_project(db_session, test_client)
    equipment = await _make_equipment(
        db_session, test_category, f'Create booking {kind}'
    )
    shipment = await _make_shipment_row(
        db_session,
        project,
        test_client,
        start=start,
        end=end,
        status=ShipmentStatus.BOOKED,
        number=1,
    )

    booking = await BookingService(db_session).create_booking(
        client_id=test_client.id,
        equipment_id=equipment.id,
        start_date=start,
        end_date=end,
        total_amount=0,
        deposit_amount=0,
        project_id=project.id,
        shipment_id=shipment.id,
        commit=False,
    )
    await db_session.commit()
    assert booking.shipment_id == shipment.id
    refreshed = await db_session.get(Shipment, shipment.id, populate_existing=True)
    assert refreshed is not None
    assert refreshed.status == expected


@pytest.mark.asyncio
async def test_create_booking_failure_keeps_shipment_status_in_memory(
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A failed position savepoint does not leave shipment.status dirty."""
    start, end = _period('active')
    project = await _make_db_project(db_session, test_client)
    equipment = await _make_equipment(db_session, test_category, 'Create failure')
    shipment = await _make_shipment_row(
        db_session,
        project,
        test_client,
        start=start,
        end=end,
        status=ShipmentStatus.BOOKED,
        number=1,
    )

    async def failing_create(
        self: BookingRepository, instance: Booking, commit: bool = True
    ) -> Booking:
        raise RuntimeError('savepoint failure')

    monkeypatch.setattr(BookingRepository, 'create', failing_create)
    service = BookingService(db_session)
    async with db_session.begin_nested():
        with pytest.raises(RuntimeError, match='savepoint failure'):
            await service.create_booking(
                client_id=test_client.id,
                equipment_id=equipment.id,
                start_date=start,
                end_date=end,
                total_amount=0,
                deposit_amount=0,
                project_id=project.id,
                shipment_id=shipment.id,
                commit=False,
            )
        assert shipment.status == ShipmentStatus.BOOKED
    await db_session.refresh(shipment)
    assert shipment.status == ShipmentStatus.BOOKED


@pytest.mark.asyncio
async def test_create_booking_savepoint_rollback_restores_shipment_status(
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """A caller savepoint rollback reverts the derived status and the position."""
    start, end = _period('active')
    project = await _make_db_project(db_session, test_client)
    equipment = await _make_equipment(
        db_session, test_category, 'Create savepoint rollback'
    )
    shipment = await _make_shipment_row(
        db_session,
        project,
        test_client,
        start=start,
        end=end,
        status=ShipmentStatus.BOOKED,
        number=1,
    )
    service = BookingService(db_session)
    async with db_session.begin_nested() as savepoint:
        await service.create_booking(
            client_id=test_client.id,
            equipment_id=equipment.id,
            start_date=start,
            end_date=end,
            total_amount=0,
            deposit_amount=0,
            project_id=project.id,
            shipment_id=shipment.id,
            commit=False,
        )
        await savepoint.rollback()

    await db_session.refresh(shipment)
    assert shipment.status == ShipmentStatus.BOOKED
    live_positions = await db_session.scalar(
        select(Booking.id).where(Booking.shipment_id == shipment.id)
    )
    assert live_positions is None


@pytest.mark.asyncio
async def test_acceptance_uses_shared_status_recalculation(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Acceptance delegates derived-status recalculation to the shared helper."""
    from backend.services.project.operations import acceptance_operations

    project = await _create_project(async_client, test_client.id)
    equipment = await _make_equipment(
        db_session, test_category, 'Acceptance shared recalc'
    )
    start, end = _period('active')
    created = await _create_shipment(
        async_client, project['id'], equipment.id, start, end
    )

    calls: list[int] = []
    original_recalc = acceptance_operations.recalculate_shipment_status

    async def counting_recalc(
        session: AsyncSession, shipment: Shipment, **kwargs: Any
    ) -> bool:
        calls.append(shipment.id)
        return await original_recalc(session, shipment, **kwargs)

    monkeypatch.setattr(
        acceptance_operations, 'recalculate_shipment_status', counting_recalc
    )
    accepted = await _acceptance(
        async_client,
        project['id'],
        created['id'],
        accepted=[created['bookings'][0]['id']],
    )
    assert accepted.status_code == 200, accepted.text
    assert accepted.json()['status'] == 'COMPLETED'
    assert calls == [created['id']]
