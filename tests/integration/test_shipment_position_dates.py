"""Integration tests for editing individual dates of shipment positions."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any
from uuid import uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from backend.models import Booking, Category, Client, Equipment, EquipmentStatus


def _parse(value: str) -> datetime:
    return datetime.fromisoformat(value.replace('Z', '+00:00'))


def _future(hours: int) -> datetime:
    return (datetime.now(timezone.utc) + timedelta(days=1)).replace(
        microsecond=0
    ) + timedelta(hours=hours)


def _active() -> tuple[datetime, datetime]:
    now = datetime.now(timezone.utc).replace(microsecond=0)
    start = now - timedelta(hours=2)
    end = now + timedelta(hours=6)
    return start, end


async def _make_equipment(
    db_session: AsyncSession, category: Category, name: str
) -> Equipment:
    equipment = Equipment(
        name=name,
        category_id=category.id,
        barcode=f'PD{uuid4().hex[:10]}',
        serial_number=f'PD-{uuid4().hex[:10]}',
        replacement_cost=1000,
        status=EquipmentStatus.AVAILABLE,
    )
    db_session.add(equipment)
    await db_session.commit()
    await db_session.refresh(equipment)
    return equipment


async def _create_project(async_client: AsyncClient, client_id: int) -> dict[str, Any]:
    response = await async_client.post(
        '/api/v1/projects/',
        json={
            'name': f'Position dates project {uuid4().hex[:8]}',
            'client_id': client_id,
        },
    )
    assert response.status_code == 201, response.text
    return dict(response.json())


async def _create_shipment(
    async_client: AsyncClient,
    project_id: int,
    bookings: list[tuple[int, datetime, datetime]],
    *,
    start: datetime | None = None,
    end: datetime | None = None,
) -> dict[str, Any]:
    payload: dict[str, Any] = {
        'name': f'Отгрузка {uuid4().hex[:6]}',
        'bookings': [
            {
                'equipment_id': equipment_id,
                'start_date': booking_start.isoformat(),
                'end_date': booking_end.isoformat(),
                'quantity': 1,
            }
            for equipment_id, booking_start, booking_end in bookings
        ],
    }
    if start is not None and end is not None:
        payload['start_date'] = start.isoformat()
        payload['end_date'] = end.isoformat()
    response = await async_client.post(
        f'/api/v1/projects/{project_id}/shipments', json=payload
    )
    assert response.status_code == 201, response.text
    return dict(response.json())


async def _shipment_detail(
    async_client: AsyncClient, project_id: int, shipment_id: int
) -> dict[str, Any]:
    response = await async_client.get(
        f'/api/v1/projects/{project_id}/shipments/{shipment_id}'
    )
    assert response.status_code == 200, response.text
    return dict(response.json())


async def _accept(
    async_client: AsyncClient,
    project_id: int,
    shipment_id: int,
    accepted: list[int],
) -> Any:
    return await async_client.post(
        f'/api/v1/projects/{project_id}/shipments/{shipment_id}/acceptance',
        json={
            'acceptance_date': datetime.now(timezone.utc)
            .replace(microsecond=0)
            .isoformat(),
            'accepted_booking_ids': accepted,
            'reverted_booking_ids': [],
        },
    )


async def _update_booking(
    async_client: AsyncClient,
    booking_id: int,
    start: datetime,
    end: datetime,
    method: str = 'put',
) -> Any:
    return await async_client.request(
        method,
        f'/api/v1/bookings/{booking_id}',
        json={'start_date': start.isoformat(), 'end_date': end.isoformat()},
    )


@pytest.mark.asyncio
@pytest.mark.parametrize('method', ['put', 'patch'])
async def test_update_position_dates_success_and_paginated_projection(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
    method: str,
) -> None:
    """Editing one position keeps the shipment period and updates its projection."""
    project = await _create_project(async_client, test_client.id)
    equipment = await _make_equipment(db_session, test_category, 'Position camera')
    ship_start, ship_end = _future(24), _future(72)
    created = await _create_shipment(
        async_client,
        project['id'],
        [(equipment.id, ship_start, ship_end)],
        start=ship_start,
        end=ship_end,
    )
    shipment_id = created['id']
    booking_id = created['bookings'][0]['id']

    new_start, new_end = _future(30), _future(60)
    response = await _update_booking(
        async_client, booking_id, new_start, new_end, method=method
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert _parse(body['start_date']) == new_start
    assert _parse(body['end_date']) == new_end

    detail = await _shipment_detail(async_client, project['id'], shipment_id)
    assert _parse(detail['start_date']) == ship_start
    assert _parse(detail['end_date']) == ship_end
    detail_booking = detail['bookings'][0]
    assert _parse(detail_booking['start_date']) == new_start
    assert _parse(detail_booking['end_date']) == new_end
    assert detail_booking['has_different_dates'] is True

    paginated = await async_client.get(
        f'/api/v1/projects/{project["id"]}/shipments/{shipment_id}/bookings/paginated',
        params={'query': 'Position', 'page': 1, 'size': 20},
    )
    assert paginated.status_code == 200, paginated.text
    page = paginated.json()
    assert page['total'] == 1
    item = page['items'][0]
    assert item['id'] == booking_id
    assert _parse(item['start_date']) == new_start
    assert _parse(item['end_date']) == new_end
    assert item['has_different_dates'] is True
    assert item['actual_return_date'] is None


@pytest.mark.asyncio
async def test_update_position_dates_returns_409_on_availability_conflict(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """A position cannot move onto a period occupied by another live booking."""
    equipment = await _make_equipment(db_session, test_category, 'Conflict camera')
    project_one = await _create_project(async_client, test_client.id)
    ship_start, ship_end = _future(24), _future(48)
    first = await _create_shipment(
        async_client,
        project_one['id'],
        [(equipment.id, ship_start, ship_end)],
        start=ship_start,
        end=ship_end,
    )
    booking_id = first['bookings'][0]['id']

    conflicting_start, conflicting_end = _future(96), _future(120)
    project_two = await _create_project(async_client, test_client.id)
    second = await _create_shipment(
        async_client,
        project_two['id'],
        [(equipment.id, conflicting_start, conflicting_end)],
        start=conflicting_start,
        end=conflicting_end,
    )
    assert second['status'] in ('BOOKED', 'ACTIVE')

    response = await _update_booking(
        async_client, booking_id, conflicting_start, conflicting_end
    )
    assert response.status_code == 409, response.text
    assert 'not available' in response.json()['detail']

    detail = await _shipment_detail(async_client, project_one['id'], first['id'])
    assert _parse(detail['bookings'][0]['start_date']) == ship_start
    assert _parse(detail['bookings'][0]['end_date']) == ship_end
    assert detail['bookings'][0]['has_different_dates'] is False


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ('start_delta', 'end_delta'),
    [
        (timedelta(days=2), timedelta(days=1)),
        (timedelta(days=2), timedelta(days=2)),
    ],
)
async def test_update_position_dates_rejects_invalid_period(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
    start_delta: timedelta,
    end_delta: timedelta,
) -> None:
    """Reversed and equal date pairs are rejected with 400."""
    project = await _create_project(async_client, test_client.id)
    equipment = await _make_equipment(db_session, test_category, 'Invalid period')
    ship_start, ship_end = _future(24), _future(72)
    created = await _create_shipment(
        async_client,
        project['id'],
        [(equipment.id, ship_start, ship_end)],
        start=ship_start,
        end=ship_end,
    )
    booking_id = created['bookings'][0]['id']
    base = _future(24)

    response = await _update_booking(
        async_client, booking_id, base + start_delta, base + end_delta
    )
    assert response.status_code == 400, response.text

    detail = await _shipment_detail(async_client, project['id'], created['id'])
    assert _parse(detail['bookings'][0]['start_date']) == ship_start
    assert _parse(detail['bookings'][0]['end_date']) == ship_end


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ('duration', 'expected_status'),
    [
        (timedelta(minutes=59), 400),
        (timedelta(hours=1), 200),
        (timedelta(days=365), 200),
        (timedelta(days=365, minutes=1), 400),
    ],
)
async def test_update_position_dates_enforces_duration_bounds(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
    duration: timedelta,
    expected_status: int,
) -> None:
    """Position duration follows backend bounds: 1 hour .. 365 days."""
    project = await _create_project(async_client, test_client.id)
    equipment = await _make_equipment(db_session, test_category, 'Duration bounds')
    ship_start, ship_end = _future(24), _future(72)
    created = await _create_shipment(
        async_client,
        project['id'],
        [(equipment.id, ship_start, ship_end)],
        start=ship_start,
        end=ship_end,
    )
    booking_id = created['bookings'][0]['id']
    new_start = _future(96)
    new_end = new_start + duration

    response = await _update_booking(async_client, booking_id, new_start, new_end)
    assert response.status_code == expected_status, response.text
    detail = await _shipment_detail(async_client, project['id'], created['id'])
    booking = detail['bookings'][0]
    if expected_status == 200:
        assert _parse(booking['start_date']) == new_start
        assert _parse(booking['end_date']) == new_end
    else:
        assert _parse(booking['start_date']) == ship_start
        assert _parse(booking['end_date']) == ship_end


@pytest.mark.asyncio
async def test_update_position_dates_rejects_accepted_position_but_allows_open_one(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """An accepted position is read-only; another open position stays editable."""
    project = await _create_project(async_client, test_client.id)
    accepted_equipment = await _make_equipment(
        db_session, test_category, 'Accepted camera'
    )
    open_equipment = await _make_equipment(db_session, test_category, 'Open lens')
    start, end = _active()
    created = await _create_shipment(
        async_client,
        project['id'],
        [
            (accepted_equipment.id, start, end),
            (open_equipment.id, start, end),
        ],
        start=start,
        end=end,
    )
    shipment_id = created['id']
    by_equipment = {booking['equipment_id']: booking for booking in created['bookings']}
    accepted_booking = by_equipment[accepted_equipment.id]
    open_booking = by_equipment[open_equipment.id]

    accepted = await _accept(
        async_client, project['id'], shipment_id, [accepted_booking['id']]
    )
    assert accepted.status_code == 200, accepted.text
    assert accepted.json()['status'] == 'ACTIVE'

    paginated = await async_client.get(
        f'/api/v1/projects/{project["id"]}/shipments/{shipment_id}/bookings/paginated'
    )
    assert paginated.status_code == 200, paginated.text
    paged_by_id = {item['id']: item for item in paginated.json()['items']}
    assert paged_by_id[accepted_booking['id']]['actual_return_date'] is not None
    assert paged_by_id[open_booking['id']]['actual_return_date'] is None

    new_start, new_end = _future(48), _future(72)
    rejected = await _update_booking(
        async_client, accepted_booking['id'], new_start, new_end
    )
    assert rejected.status_code == 400, rejected.text
    assert 'accepted position' in rejected.json()['detail'].lower()

    detail = await _shipment_detail(async_client, project['id'], shipment_id)
    detail_by_id = {item['id']: item for item in detail['bookings']}
    assert _parse(detail_by_id[accepted_booking['id']]['start_date']) == start
    assert _parse(detail_by_id[accepted_booking['id']]['end_date']) == end

    allowed = await _update_booking(
        async_client, open_booking['id'], new_start, new_end
    )
    assert allowed.status_code == 200, allowed.text
    updated_detail = await _shipment_detail(async_client, project['id'], shipment_id)
    updated_by_id = {item['id']: item for item in updated_detail['bookings']}
    assert _parse(updated_by_id[open_booking['id']]['start_date']) == new_start
    assert _parse(updated_by_id[open_booking['id']]['end_date']) == new_end


@pytest.mark.asyncio
@pytest.mark.parametrize('close_as', ['cancelled', 'completed'])
async def test_update_position_dates_rejected_for_closed_shipment(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
    close_as: str,
) -> None:
    """COMPLETED and CANCELLED shipments reject position date edits with 400."""
    project = await _create_project(async_client, test_client.id)
    equipment = await _make_equipment(
        db_session, test_category, f'Closed shipment {close_as}'
    )
    start, end = _active()
    created = await _create_shipment(
        async_client,
        project['id'],
        [(equipment.id, start, end)],
        start=start,
        end=end,
    )
    shipment_id = created['id']
    booking_id = created['bookings'][0]['id']
    url = f'/api/v1/projects/{project["id"]}/shipments/{shipment_id}'

    if close_as == 'cancelled':
        closed = await async_client.patch(url, json={'status': 'CANCELLED'})
        assert closed.status_code == 200, closed.text
    else:
        closed = await _accept(async_client, project['id'], shipment_id, [booking_id])
        assert closed.status_code == 200, closed.text
        assert closed.json()['status'] == 'COMPLETED'

    response = await _update_booking(async_client, booking_id, _future(48), _future(72))
    assert response.status_code == 400, response.text

    detail = await _shipment_detail(async_client, project['id'], shipment_id)
    assert _parse(detail['bookings'][0]['start_date']) == start
    assert _parse(detail['bookings'][0]['end_date']) == end


@pytest.mark.asyncio
async def test_shipment_period_change_preserves_individual_position_dates(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """A position with its own dates keeps them when the shipment period moves."""
    project = await _create_project(async_client, test_client.id)
    matching_equipment = await _make_equipment(
        db_session, test_category, 'Matching tripod'
    )
    custom_equipment = await _make_equipment(db_session, test_category, 'Custom slider')
    ship_start, ship_end = _future(24), _future(72)
    created = await _create_shipment(
        async_client,
        project['id'],
        [
            (matching_equipment.id, ship_start, ship_end),
            (custom_equipment.id, ship_start, ship_end),
        ],
        start=ship_start,
        end=ship_end,
    )
    shipment_id = created['id']
    by_equipment = {booking['equipment_id']: booking for booking in created['bookings']}
    custom_booking = by_equipment[custom_equipment.id]
    matching_booking = by_equipment[matching_equipment.id]

    custom_start, custom_end = _future(30), _future(54)
    edited = await _update_booking(
        async_client, custom_booking['id'], custom_start, custom_end
    )
    assert edited.status_code == 200, edited.text

    new_ship_start, new_ship_end = _future(96), _future(144)
    patched = await async_client.patch(
        f'/api/v1/projects/{project["id"]}/shipments/{shipment_id}',
        json={
            'start_date': new_ship_start.isoformat(),
            'end_date': new_ship_end.isoformat(),
        },
    )
    assert patched.status_code == 200, patched.text

    detail = await _shipment_detail(async_client, project['id'], shipment_id)
    assert _parse(detail['start_date']) == new_ship_start
    assert _parse(detail['end_date']) == new_ship_end
    detail_by_id = {item['id']: item for item in detail['bookings']}
    custom = detail_by_id[custom_booking['id']]
    assert _parse(custom['start_date']) == custom_start
    assert _parse(custom['end_date']) == custom_end
    assert custom['has_different_dates'] is True
    matching = detail_by_id[matching_booking['id']]
    assert _parse(matching['start_date']) == new_ship_start
    assert _parse(matching['end_date']) == new_ship_end
    assert matching['has_different_dates'] is False


@pytest.mark.asyncio
@pytest.mark.parametrize('closed_status', ['COMPLETED', 'CANCELLED'])
async def test_update_dates_rejected_for_closed_position_without_return(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
    closed_status: str,
) -> None:
    """A closed booking status without actual_return_date also freezes dates."""
    project = await _create_project(async_client, test_client.id)
    equipment = await _make_equipment(
        db_session, test_category, f'Closed position {closed_status}'
    )
    start, end = _active()
    created = await _create_shipment(
        async_client,
        project['id'],
        [(equipment.id, start, end)],
        start=start,
        end=end,
    )
    shipment_id = created['id']
    booking_id = created['bookings'][0]['id']

    status_response = await async_client.patch(
        f'/api/v1/bookings/{booking_id}/status',
        json={'booking_status': closed_status},
    )
    assert status_response.status_code == 200, status_response.text
    assert status_response.json()['booking_status'] == closed_status
    closed_booking = await db_session.get(Booking, booking_id, populate_existing=True)
    assert closed_booking is not None
    assert closed_booking.actual_return_date is None

    rejected = await _update_booking(async_client, booking_id, _future(48), _future(72))
    assert rejected.status_code == 400, rejected.text
    assert 'closed position' in rejected.json()['detail'].lower()

    shifted_start = start + timedelta(seconds=1)
    if shifted_start.second == 0:
        shifted_start = start - timedelta(seconds=1)
    seconds_only = await _update_booking(async_client, booking_id, shifted_start, end)
    assert seconds_only.status_code == 400, seconds_only.text
    assert 'closed position' in seconds_only.json()['detail'].lower()

    detail = await _shipment_detail(async_client, project['id'], shipment_id)
    booking = next(item for item in detail['bookings'] if item['id'] == booking_id)
    assert _parse(booking['start_date']) == start
    assert _parse(booking['end_date']) == end


@pytest.mark.asyncio
@pytest.mark.parametrize('closed_status', ['COMPLETED', 'CANCELLED'])
async def test_shipment_period_change_keeps_closed_position_dates(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
    closed_status: str,
) -> None:
    """A closed position without actual_return_date is not moved with the period."""
    project = await _create_project(async_client, test_client.id)
    closed_equipment = await _make_equipment(
        db_session, test_category, f'Period closed {closed_status}'
    )
    open_equipment = await _make_equipment(
        db_session, test_category, f'Period open {closed_status}'
    )
    ship_start, ship_end = _future(24), _future(72)
    created = await _create_shipment(
        async_client,
        project['id'],
        [
            (closed_equipment.id, ship_start, ship_end),
            (open_equipment.id, ship_start, ship_end),
        ],
        start=ship_start,
        end=ship_end,
    )
    shipment_id = created['id']
    by_equipment = {booking['equipment_id']: booking for booking in created['bookings']}
    closed_booking = by_equipment[closed_equipment.id]
    open_booking = by_equipment[open_equipment.id]

    status_response = await async_client.patch(
        f"/api/v1/bookings/{closed_booking['id']}/status",
        json={'booking_status': closed_status},
    )
    assert status_response.status_code == 200, status_response.text
    closed_row = await db_session.get(
        Booking, closed_booking['id'], populate_existing=True
    )
    assert closed_row is not None
    assert closed_row.actual_return_date is None

    new_ship_start, new_ship_end = _future(96), _future(144)
    patched = await async_client.patch(
        f"/api/v1/projects/{project['id']}/shipments/{shipment_id}",
        json={
            'start_date': new_ship_start.isoformat(),
            'end_date': new_ship_end.isoformat(),
        },
    )
    assert patched.status_code == 200, patched.text

    detail = await _shipment_detail(async_client, project['id'], shipment_id)
    detail_by_id = {item['id']: item for item in detail['bookings']}
    closed_after = detail_by_id[closed_booking['id']]
    assert _parse(closed_after['start_date']) == ship_start
    assert _parse(closed_after['end_date']) == ship_end
    open_after = detail_by_id[open_booking['id']]
    assert _parse(open_after['start_date']) == new_ship_start
    assert _parse(open_after['end_date']) == new_ship_end
