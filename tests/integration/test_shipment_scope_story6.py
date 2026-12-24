"""Story 6 — shipment-scoped acceptance and add-equipment rules."""

from datetime import datetime, timedelta, timezone

import pytest
from httpx import AsyncClient
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from backend.models import (
    Booking,
    BookingStatus,
    Client,
    Equipment,
    PaymentStatus,
    Project,
    Shipment,
    ShipmentStatus,
)
from backend.services.booking import BookingService


def _future(hours: int = 1) -> datetime:
    return (datetime.now(timezone.utc) + timedelta(days=2)).replace(
        microsecond=0
    ) + timedelta(hours=hours)


async def create_shipment(
    db_session: AsyncSession,
    project: Project,
    client: Client,
    *,
    number: int = 2,
    status: ShipmentStatus = ShipmentStatus.BOOKED,
    contact_client_id: int | None = None,
    deleted: bool = False,
) -> Shipment:
    """Create a shipment fixture for scope tests."""
    start = _future(0)
    shipment = Shipment(
        project_id=project.id,
        number=number,
        name=f'Отгрузка №{number}',
        contact_client_id=contact_client_id or client.id,
        start_date=project.start_date or start,
        end_date=project.end_date or start + timedelta(days=5),
        status=status,
        deleted_at=datetime.now(timezone.utc) if deleted else None,
    )
    db_session.add(shipment)
    await db_session.commit()
    await db_session.refresh(shipment)
    return shipment


async def create_booking(
    db_session: AsyncSession,
    project: Project,
    shipment: Shipment,
    equipment: Equipment,
    client: Client,
    *,
    status: BookingStatus = BookingStatus.ACTIVE,
    actual_return_date: datetime | None = None,
    removed: bool = False,
) -> Booking:
    """Create a booking fixture linked to a shipment."""
    start = _future(0)
    booking = Booking(
        client_id=client.id,
        contact_client_id=shipment.contact_client_id,
        equipment_id=equipment.id,
        project_id=project.id,
        shipment_id=shipment.id,
        start_date=start,
        end_date=start + timedelta(days=2),
        booking_status=status,
        actual_return_date=actual_return_date,
        total_amount=0,
        deposit_amount=0,
        removed_from_shipment_at=(datetime.now(timezone.utc) if removed else None),
    )
    db_session.add(booking)
    await db_session.commit()
    await db_session.refresh(booking)
    return booking


def acceptance_payload(
    accepted: list[int] | None = None,
    reverted: list[int] | None = None,
) -> dict:
    """Build an acceptance request payload."""
    return {
        'acceptance_date': _future(5).isoformat(),
        'accepted_booking_ids': accepted or [],
        'reverted_booking_ids': reverted or [],
    }


@pytest.mark.asyncio
async def test_old_project_acceptance_route_is_gone(
    async_client: AsyncClient,
    test_project: Project,
) -> None:
    """The legacy project-level acceptance endpoint answers 404."""
    response = await async_client.post(
        f'/api/v1/projects/{test_project.id}/acceptance',
        json=acceptance_payload(),
    )
    assert response.status_code == 404


@pytest.mark.asyncio
async def test_acceptance_rejects_booking_from_another_shipment(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_project: Project,
    test_shipment: Shipment,
    test_equipment: Equipment,
    test_client: Client,
) -> None:
    """Positions of another shipment reject the whole acceptance request."""
    test_shipment.status = ShipmentStatus.ACTIVE
    await db_session.commit()
    first = await create_booking(
        db_session,
        test_project,
        test_shipment,
        test_equipment,
        test_client,
        status=BookingStatus.ACTIVE,
    )
    other_shipment = await create_shipment(
        db_session,
        test_project,
        test_client,
        number=2,
        status=ShipmentStatus.ACTIVE,
    )
    foreign = await create_booking(
        db_session,
        test_project,
        other_shipment,
        test_equipment,
        test_client,
        status=BookingStatus.COMPLETED,
        actual_return_date=_future(1),
    )

    response = await async_client.post(
        f'/api/v1/projects/{test_project.id}/shipments/{test_shipment.id}/acceptance',
        json=acceptance_payload(accepted=[first.id], reverted=[foreign.id]),
    )

    assert response.status_code == 400, response.text
    await db_session.refresh(first)
    await db_session.refresh(foreign)
    assert first.booking_status == BookingStatus.ACTIVE
    assert first.actual_return_date is None
    assert foreign.booking_status == BookingStatus.COMPLETED


@pytest.mark.asyncio
async def test_acceptance_rejects_removed_position_without_changes(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_project: Project,
    test_shipment: Shipment,
    test_equipment: Equipment,
    test_client: Client,
) -> None:
    """An explicitly removed position rejects the whole acceptance request."""
    test_shipment.status = ShipmentStatus.ACTIVE
    await db_session.commit()
    live = await create_booking(
        db_session,
        test_project,
        test_shipment,
        test_equipment,
        test_client,
        status=BookingStatus.ACTIVE,
    )
    removed = await create_booking(
        db_session,
        test_project,
        test_shipment,
        test_equipment,
        test_client,
        status=BookingStatus.COMPLETED,
        actual_return_date=_future(1),
        removed=True,
    )

    response = await async_client.post(
        f'/api/v1/projects/{test_project.id}/shipments/{test_shipment.id}/acceptance',
        json=acceptance_payload(accepted=[live.id], reverted=[removed.id]),
    )

    assert response.status_code == 400, response.text
    await db_session.refresh(live)
    await db_session.refresh(removed)
    assert live.booking_status == BookingStatus.ACTIVE
    assert live.actual_return_date is None
    assert removed.booking_status == BookingStatus.COMPLETED
    assert removed.actual_return_date is not None
    assert removed.removed_from_shipment_at is not None


@pytest.mark.asyncio
async def test_acceptance_of_deleted_shipment_is_404(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_project: Project,
    test_shipment: Shipment,
) -> None:
    """A soft-deleted shipment is not found."""
    test_shipment.status = ShipmentStatus.ACTIVE
    test_shipment.deleted_at = datetime.now(timezone.utc)
    await db_session.commit()

    response = await async_client.post(
        f'/api/v1/projects/{test_project.id}/shipments/{test_shipment.id}/acceptance',
        json=acceptance_payload(),
    )
    assert response.status_code == 404


@pytest.mark.asyncio
@pytest.mark.parametrize(
    'shipment_status', [ShipmentStatus.COMPLETED, ShipmentStatus.CANCELLED]
)
async def test_add_equipment_forbidden_in_closed_shipment(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_project: Project,
    test_equipment: Equipment,
    test_client: Client,
    shipment_status: ShipmentStatus,
) -> None:
    """POST /bookings/ rejects COMPLETED/CANCELLED shipments with a stable code."""
    shipment = await create_shipment(
        db_session, test_project, test_client, number=2, status=shipment_status
    )
    shipment_id = shipment.id
    start = _future(0)
    response = await async_client.post(
        '/api/v1/bookings/',
        json={
            'project_id': test_project.id,
            'shipment_id': shipment_id,
            'equipment_id': test_equipment.id,
            'start_date': start.isoformat(),
            'end_date': (start + timedelta(days=1)).isoformat(),
            'total_amount': 0,
        },
    )
    assert response.status_code == 400, response.text
    assert 'shipment_status_forbidden' in response.text
    created = await db_session.scalar(
        select(Booking).where(Booking.shipment_id == shipment_id)
    )
    assert created is None


@pytest.mark.asyncio
@pytest.mark.parametrize(
    'shipment_status', [ShipmentStatus.COMPLETED, ShipmentStatus.CANCELLED]
)
async def test_batch_add_forbidden_in_closed_shipment(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_project: Project,
    test_equipment: Equipment,
    test_client: Client,
    shipment_status: ShipmentStatus,
) -> None:
    """POST /bookings/batch rejects the whole request before any position."""
    shipment = await create_shipment(
        db_session, test_project, test_client, number=2, status=shipment_status
    )
    shipment_id = shipment.id
    start = _future(0)
    response = await async_client.post(
        '/api/v1/bookings/batch',
        params={'project_id': test_project.id, 'shipment_id': shipment_id},
        json=[
            {
                'equipment_id': test_equipment.id,
                'start_date': start.isoformat(),
                'end_date': (start + timedelta(days=1)).isoformat(),
                'quantity': 1,
                'total_amount': 0,
            }
        ],
    )
    assert response.status_code == 400, response.text
    assert 'shipment_status_forbidden' in response.text
    created = await db_session.scalar(
        select(Booking).where(Booking.shipment_id == shipment_id)
    )
    assert created is None


@pytest.mark.asyncio
async def test_new_booking_copies_shipment_contact(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_project: Project,
    test_equipment: Equipment,
    test_client: Client,
) -> None:
    """Add-equipment bookings inherit the shipment contact client."""
    other = Client(name='Контакт отгрузки', email='contact@example.com')
    db_session.add(other)
    await db_session.commit()
    await db_session.refresh(other)
    shipment = await create_shipment(
        db_session,
        test_project,
        test_client,
        number=2,
        status=ShipmentStatus.BOOKED,
        contact_client_id=other.id,
    )
    start = _future(0)

    response = await async_client.post(
        '/api/v1/bookings/',
        json={
            'project_id': test_project.id,
            'shipment_id': shipment.id,
            'equipment_id': test_equipment.id,
            'start_date': start.isoformat(),
            'end_date': (start + timedelta(days=1)).isoformat(),
            'total_amount': 0,
        },
    )
    assert response.status_code == 201, response.text
    data = response.json()
    assert data['contact_client_id'] == other.id
    stored = await db_session.scalar(select(Booking).where(Booking.id == data['id']))
    assert stored is not None
    assert stored.contact_client_id == other.id
    assert stored.client_id == test_client.id


@pytest.mark.asyncio
async def test_update_and_delete_position_forbidden_in_closed_shipment(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_project: Project,
    test_equipment: Equipment,
    test_client: Client,
) -> None:
    """Dates/quantity update and position delete are forbidden in COMPLETED."""
    shipment = await create_shipment(
        db_session,
        test_project,
        test_client,
        number=2,
        status=ShipmentStatus.COMPLETED,
    )
    booking = await create_booking(
        db_session,
        test_project,
        shipment,
        test_equipment,
        test_client,
        status=BookingStatus.COMPLETED,
    )
    booking_id = booking.id
    new_end = booking.end_date + timedelta(days=1)

    put = await async_client.put(
        f'/api/v1/bookings/{booking_id}',
        json={'quantity': 3},
    )
    assert put.status_code == 400, put.text
    assert 'shipment_status_forbidden' in put.text

    patch = await async_client.patch(
        f'/api/v1/bookings/{booking_id}',
        json={'end_date': new_end.isoformat()},
    )
    assert patch.status_code == 400, patch.text
    assert 'shipment_status_forbidden' in patch.text

    delete = await async_client.delete(f'/api/v1/bookings/{booking_id}')
    assert delete.status_code == 400, delete.text
    assert 'shipment_status_forbidden' in delete.text

    await db_session.refresh(booking)
    assert booking.quantity == 1
    assert booking.end_date != new_end


@pytest.mark.asyncio
async def test_accepted_position_allows_same_dates_and_rejects_changes(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_project: Project,
    test_equipment: Equipment,
    test_client: Client,
) -> None:
    """Resending equal dates on an accepted position succeeds; changes fail."""
    shipment = await create_shipment(
        db_session,
        test_project,
        test_client,
        number=2,
        status=ShipmentStatus.BOOKED,
    )
    returned_at = _future(1)
    booking = await create_booking(
        db_session,
        test_project,
        shipment,
        test_equipment,
        test_client,
        status=BookingStatus.COMPLETED,
        actual_return_date=returned_at,
    )
    booking_id = booking.id
    start, end = booking.start_date, booking.end_date

    same = await async_client.put(
        f'/api/v1/bookings/{booking_id}',
        json={
            'start_date': start.isoformat(),
            'end_date': end.isoformat(),
        },
    )
    assert same.status_code == 200, same.text

    changed = await async_client.put(
        f'/api/v1/bookings/{booking_id}',
        json={'end_date': (end + timedelta(days=1)).isoformat()},
    )
    assert changed.status_code == 400, changed.text
    assert 'accepted position' in changed.text

    await db_session.refresh(booking)
    assert booking.start_date == start
    assert booking.end_date == end
    assert booking.actual_return_date is not None
    assert booking.booking_status == BookingStatus.COMPLETED


@pytest.mark.asyncio
async def test_cancelled_shipment_blocks_writes_and_status_change(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_project: Project,
    test_equipment: Equipment,
    test_client: Client,
) -> None:
    """Every position write, including status change, is forbidden in CANCELLED."""
    shipment = await create_shipment(
        db_session,
        test_project,
        test_client,
        number=2,
        status=ShipmentStatus.CANCELLED,
    )
    booking = await create_booking(
        db_session,
        test_project,
        shipment,
        test_equipment,
        test_client,
        status=BookingStatus.ACTIVE,
    )
    booking_id = booking.id
    end = booking.end_date

    put = await async_client.put(f'/api/v1/bookings/{booking_id}', json={'quantity': 2})
    assert put.status_code == 400, put.text
    assert 'shipment_status_forbidden' in put.text

    patch = await async_client.patch(
        f'/api/v1/bookings/{booking_id}',
        json={'end_date': (end + timedelta(days=1)).isoformat()},
    )
    assert patch.status_code == 400, patch.text
    assert 'shipment_status_forbidden' in patch.text

    delete = await async_client.delete(f'/api/v1/bookings/{booking_id}')
    assert delete.status_code == 400, delete.text
    assert 'shipment_status_forbidden' in delete.text

    status = await async_client.patch(
        f'/api/v1/bookings/{booking_id}/status',
        json={'booking_status': 'COMPLETED'},
    )
    assert status.status_code == 400, status.text
    assert 'shipment_status_forbidden' in status.text

    await db_session.refresh(booking)
    assert booking.booking_status == BookingStatus.ACTIVE
    assert booking.quantity == 1
    assert booking.end_date == end


@pytest.mark.asyncio
async def test_status_and_payment_changes_on_writable_shipment(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_project: Project,
    test_equipment: Equipment,
    test_client: Client,
) -> None:
    """A writable shipment allows booking status and payment changes."""
    shipment = await create_shipment(
        db_session,
        test_project,
        test_client,
        number=2,
        status=ShipmentStatus.BOOKED,
    )
    booking = await create_booking(
        db_session,
        test_project,
        shipment,
        test_equipment,
        test_client,
        status=BookingStatus.PENDING,
    )
    booking_id = booking.id

    activate = await async_client.patch(
        f'/api/v1/bookings/{booking_id}/status',
        json={'booking_status': 'ACTIVE'},
    )
    assert activate.status_code == 200, activate.text
    assert activate.json()['booking_status'] == 'ACTIVE'

    payment = await async_client.patch(
        f'/api/v1/bookings/{booking_id}/payment',
        json={'payment_status': 'PAID'},
    )
    assert payment.status_code == 200, payment.text
    assert payment.json()['payment_status'] == PaymentStatus.PAID.value


@pytest.mark.asyncio
async def test_removed_and_soft_deleted_positions_are_rejected(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_project: Project,
    test_equipment: Equipment,
    test_client: Client,
) -> None:
    """Removed and soft-deleted positions reject every position write with 404."""
    shipment = await create_shipment(
        db_session,
        test_project,
        test_client,
        number=2,
        status=ShipmentStatus.BOOKED,
    )
    removed = await create_booking(
        db_session,
        test_project,
        shipment,
        test_equipment,
        test_client,
        status=BookingStatus.ACTIVE,
        removed=True,
    )
    soft_deleted = await create_booking(
        db_session,
        test_project,
        shipment,
        test_equipment,
        test_client,
        status=BookingStatus.ACTIVE,
    )
    removed_id = removed.id
    soft_deleted_id = soft_deleted.id
    soft_deleted.deleted_at = datetime.now(timezone.utc)
    await db_session.commit()

    for booking_id in (removed_id, soft_deleted_id):
        put = await async_client.put(
            f'/api/v1/bookings/{booking_id}', json={'quantity': 2}
        )
        assert put.status_code == 404, put.text

        patch = await async_client.patch(
            f'/api/v1/bookings/{booking_id}', json={'quantity': 2}
        )
        assert patch.status_code == 404, patch.text

        # Story 7: deleting an already removed/soft-deleted position is an
        # idempotent 204 without changes.
        delete = await async_client.delete(f'/api/v1/bookings/{booking_id}')
        assert delete.status_code == 204, delete.text

        status = await async_client.patch(
            f'/api/v1/bookings/{booking_id}/status',
            json={'booking_status': 'COMPLETED'},
        )
        assert status.status_code == 404, status.text

        payment = await async_client.patch(
            f'/api/v1/bookings/{booking_id}/payment',
            json={'payment_status': 'PAID'},
        )
        assert payment.status_code == 404, payment.text


@pytest.mark.asyncio
@pytest.mark.parametrize('bad_first', [False, True])
async def test_batch_savepoint_keeps_successful_positions(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_project: Project,
    test_equipment: Equipment,
    test_client: Client,
    monkeypatch: pytest.MonkeyPatch,
    bad_first: bool,
) -> None:
    """A database error in one batch position rolls back only that position."""
    shipment = await create_shipment(
        db_session,
        test_project,
        test_client,
        number=2,
        status=ShipmentStatus.BOOKED,
    )
    shipment_id = shipment.id
    original_create = BookingService.create_booking

    async def flaky_create(self, *args, **kwargs):
        if kwargs.get('equipment_id') == 999999:
            # A real DB error poisons the transaction unless wrapped in a
            # savepoint; the endpoint must recover and keep other positions.
            await self.repository.session.execute(text('SELECT 1 / 0'))
        return await original_create(self, *args, **kwargs)

    monkeypatch.setattr(BookingService, 'create_booking', flaky_create)

    start = _future(0)
    good_equipment_id = test_equipment.id
    good_item = {
        'equipment_id': good_equipment_id,
        'start_date': start.isoformat(),
        'end_date': (start + timedelta(days=1)).isoformat(),
        'quantity': 1,
        'total_amount': 0,
    }
    bad_item = {**good_item, 'equipment_id': 999999}
    items = [bad_item, good_item] if bad_first else [good_item, bad_item]

    response = await async_client.post(
        '/api/v1/bookings/batch',
        params={'project_id': test_project.id, 'shipment_id': shipment_id},
        json=items,
    )
    assert response.status_code == 201, response.text
    data = response.json()
    assert data['created_count'] == 1
    assert data['failed_count'] == 1
    assert data['created_bookings'][0]['equipment_id'] == good_equipment_id
    assert data['failed_bookings'][0]['equipment_id'] == 999999

    stored = (
        await db_session.scalars(
            select(Booking).where(
                Booking.shipment_id == shipment_id,
                Booking.equipment_id == good_equipment_id,
            )
        )
    ).all()
    assert len(stored) == 1
