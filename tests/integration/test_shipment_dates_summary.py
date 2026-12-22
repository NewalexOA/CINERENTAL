"""Integration tests for project summary period and shipment period (story 4)."""

from datetime import datetime, timedelta, timezone
from typing import Any
from uuid import uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from backend.models import (
    Booking,
    BookingStatus,
    Category,
    Client,
    Equipment,
    EquipmentStatus,
    Project,
    ProjectStatus,
    Shipment,
    ShipmentStatus,
)

BASE_TIME = datetime(2027, 1, 10, 10, 0, tzinfo=timezone.utc)


def _future(days: int, hours: int = 0) -> datetime:
    """Return a frozen future datetime relative to the fixed test base."""
    return BASE_TIME + timedelta(days=days, hours=hours)


def _parse(value: str) -> datetime:
    return datetime.fromisoformat(value.replace('Z', '+00:00'))


async def _make_equipment(
    db_session: AsyncSession, category: Category, name: str
) -> Equipment:
    equipment = Equipment(
        name=name,
        category_id=category.id,
        barcode=f'BC-{uuid4().hex[:12]}',
        serial_number=f'SN-{uuid4().hex[:8]}',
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
    name: str,
    start: datetime | None = None,
    end: datetime | None = None,
) -> dict[str, Any]:
    payload: dict[str, Any] = {
        'name': f'{name} {uuid4().hex[:6]}',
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
    bookings: list[dict[str, Any]],
    **extra: Any,
) -> dict[str, Any]:
    response = await async_client.post(
        f'/api/v1/projects/{project_id}/shipments',
        json={'bookings': bookings, **extra},
    )
    assert response.status_code == 201, response.text
    return dict(response.json())


async def _reload_booking(db_session: AsyncSession, booking_id: int) -> Booking:
    result = await db_session.execute(
        select(Booking)
        .where(Booking.id == booking_id)
        .execution_options(populate_existing=True)
    )
    booking = result.scalar_one()
    return booking


@pytest.mark.asyncio
async def test_project_summary_period_rules_and_endpoints(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """Summary uses only DRAFT/ACTIVE/COMPLETED shipments and live positions."""
    plan_start, plan_end = _future(10), _future(40)
    project = await _create_project(
        async_client, test_client.id, 'Summary', plan_start, plan_end
    )
    project_id = project['id']
    assert project['summary_start_date'] is None
    assert project['summary_end_date'] is None
    assert _parse(project['start_date']) == plan_start
    assert _parse(project['end_date']) == plan_end

    e_draft = await _make_equipment(db_session, test_category, 'Draft cam')
    e_active = await _make_equipment(db_session, test_category, 'Active cam')
    e_completed = await _make_equipment(db_session, test_category, 'Done cam')
    e_cancelled = await _make_equipment(db_session, test_category, 'Cancel cam')
    e_deleted = await _make_equipment(db_session, test_category, 'Deleted cam')

    draft = await _create_shipment(
        async_client,
        project_id,
        [
            {
                'equipment_id': e_draft.id,
                'start_date': _future(12).isoformat(),
                'end_date': _future(14).isoformat(),
            }
        ],
        start_date=_future(12).isoformat(),
        end_date=_future(14).isoformat(),
    )
    active = await _create_shipment(
        async_client,
        project_id,
        [
            {
                'equipment_id': e_active.id,
                'start_date': _future(15).isoformat(),
                'end_date': _future(18).isoformat(),
            }
        ],
        start_date=_future(15).isoformat(),
        end_date=_future(18).isoformat(),
    )
    completed = await _create_shipment(
        async_client,
        project_id,
        [
            {
                'equipment_id': e_completed.id,
                'start_date': _future(11).isoformat(),
                'end_date': _future(22).isoformat(),
            }
        ],
        start_date=_future(11).isoformat(),
        end_date=_future(22).isoformat(),
    )
    cancelled = await _create_shipment(
        async_client,
        project_id,
        [
            {
                'equipment_id': e_cancelled.id,
                'start_date': _future(1).isoformat(),
                'end_date': _future(30).isoformat(),
            }
        ],
        start_date=_future(1).isoformat(),
        end_date=_future(30).isoformat(),
    )
    deleted = await _create_shipment(
        async_client,
        project_id,
        [
            {
                'equipment_id': e_deleted.id,
                'start_date': _future(1).isoformat(),
                'end_date': _future(35).isoformat(),
            }
        ],
        start_date=_future(1).isoformat(),
        end_date=_future(35).isoformat(),
    )

    # Completed shipment counts even with booking.deleted_at set and a
    # CANCELLED booking status; project status is also ignored.
    completed_row = await db_session.get(Shipment, completed['id'])
    assert completed_row is not None
    completed_row.status = ShipmentStatus.COMPLETED
    cancelled_row = await db_session.get(Shipment, cancelled['id'])
    assert cancelled_row is not None
    cancelled_row.status = ShipmentStatus.CANCELLED
    deleted_row = await db_session.get(Shipment, deleted['id'])
    assert deleted_row is not None
    deleted_row.deleted_at = datetime.now(timezone.utc)
    completed_booking = await _reload_booking(
        db_session, completed['bookings'][0]['id']
    )
    completed_booking.deleted_at = datetime.now(timezone.utc)
    completed_booking.booking_status = BookingStatus.CANCELLED
    active_booking = await _reload_booking(db_session, active['bookings'][0]['id'])
    e_removed = await _make_equipment(db_session, test_category, 'Removed cam')
    removed_booking = Booking(
        equipment_id=e_removed.id,
        client_id=test_client.id,
        contact_client_id=test_client.id,
        project_id=project_id,
        shipment_id=draft['id'],
        start_date=_future(1),
        end_date=_future(45),
        booking_status=BookingStatus.ACTIVE,
        payment_status=active_booking.payment_status,
        total_amount=0,
        deposit_amount=0,
        removed_from_shipment_at=datetime.now(timezone.utc),
    )
    db_session.add(removed_booking)
    project_row = await db_session.get(Project, project_id)
    assert project_row is not None
    project_row.status = ProjectStatus.CANCELLED
    await db_session.commit()

    expected_start = _future(11)
    expected_end = _future(22)

    def assert_summary(item: dict[str, Any]) -> None:
        assert _parse(item['summary_start_date']) == expected_start
        assert _parse(item['summary_end_date']) == expected_end
        assert _parse(item['start_date']) == plan_start
        assert _parse(item['end_date']) == plan_end

    detail = await async_client.get(f'/api/v1/projects/{project_id}')
    assert detail.status_code == 200, detail.text
    assert_summary(detail.json())

    listing = await async_client.get('/api/v1/projects/')
    assert listing.status_code == 200, listing.text
    listed = [item for item in listing.json() if item['id'] == project_id]
    assert len(listed) == 1
    assert_summary(listed[0])

    paginated = await async_client.get(
        '/api/v1/projects/paginated',
        params={'client_id': test_client.id, 'size': 100},
    )
    assert paginated.status_code == 200, paginated.text
    paged = [item for item in paginated.json()['items'] if item['id'] == project_id]
    assert len(paged) == 1
    assert_summary(paged[0])

    updated = await async_client.put(
        f'/api/v1/projects/{project_id}',
        json={
            'name': project['name'],
            'start_date': plan_start.isoformat(),
            'end_date': plan_end.isoformat(),
        },
    )
    assert updated.status_code == 200, updated.text
    assert_summary(updated.json())


@pytest.mark.asyncio
async def test_project_without_counted_positions_has_null_summary(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """Test scenario."""
    plan_start, plan_end = _future(5), _future(9)
    project = await _create_project(
        async_client, test_client.id, 'Empty summary', plan_start, plan_end
    )
    equipment = await _make_equipment(db_session, test_category, 'Only cancelled')
    shipment = await _create_shipment(
        async_client,
        project['id'],
        [
            {
                'equipment_id': equipment.id,
                'start_date': _future(6).isoformat(),
                'end_date': _future(7).isoformat(),
            }
        ],
        start_date=_future(6).isoformat(),
        end_date=_future(7).isoformat(),
    )
    shipment_row = await db_session.get(Shipment, shipment['id'])
    assert shipment_row is not None
    shipment_row.status = ShipmentStatus.CANCELLED
    await db_session.commit()

    detail = (await async_client.get(f"/api/v1/projects/{project['id']}")).json()
    assert detail['summary_start_date'] is None
    assert detail['summary_end_date'] is None
    assert _parse(detail['start_date']) == plan_start
    assert _parse(detail['end_date']) == plan_end

    listing = (await async_client.get('/api/v1/projects/')).json()
    found = [item for item in listing if item['id'] == project['id']][0]
    assert found['summary_start_date'] is None
    assert found['summary_end_date'] is None


@pytest.mark.asyncio
async def test_patch_shipment_period_updates_matching_positions_and_reports_conflicts(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """Test scenario."""
    plan_start, plan_end = _future(10), _future(20)
    project = await _create_project(
        async_client, test_client.id, 'Patch period', plan_start, plan_end
    )
    project_id = project['id']
    e_matching = await _make_equipment(db_session, test_category, 'Matching')
    e_custom = await _make_equipment(db_session, test_category, 'Custom')
    e_accepted = await _make_equipment(db_session, test_category, 'Accepted')
    e_removed = await _make_equipment(db_session, test_category, 'Removed')
    e_conflict = await _make_equipment(db_session, test_category, 'Conflict')

    shipment = await _create_shipment(
        async_client,
        project_id,
        [
            {
                'equipment_id': e_matching.id,
                'start_date': plan_start.isoformat(),
                'end_date': plan_end.isoformat(),
            },
            {
                'equipment_id': e_custom.id,
                'start_date': _future(11).isoformat(),
                'end_date': _future(19).isoformat(),
            },
            {
                'equipment_id': e_accepted.id,
                'start_date': plan_start.isoformat(),
                'end_date': plan_end.isoformat(),
            },
            {
                'equipment_id': e_removed.id,
                'start_date': plan_start.isoformat(),
                'end_date': plan_end.isoformat(),
            },
            {
                'equipment_id': e_conflict.id,
                'start_date': plan_start.isoformat(),
                'end_date': plan_end.isoformat(),
            },
        ],
        start_date=plan_start.isoformat(),
        end_date=plan_end.isoformat(),
    )
    shipment_id = shipment['id']
    by_equipment = {item['equipment_id']: item['id'] for item in shipment['bookings']}

    # Mark accepted/removed states and create a competing booking for the
    # conflict equipment inside the requested new period.
    accepted = await _reload_booking(db_session, by_equipment[e_accepted.id])
    accepted.actual_return_date = _future(12)
    removed = await _reload_booking(db_session, by_equipment[e_removed.id])
    removed.removed_from_shipment_at = datetime.now(timezone.utc)
    await db_session.commit()

    new_start, new_end = _future(23), _future(27)
    other_project = await _create_project(
        async_client, test_client.id, 'Competing', _future(23), _future(27)
    )
    other_shipment = await _create_shipment(
        async_client,
        other_project['id'],
        [
            {
                'equipment_id': e_conflict.id,
                'start_date': new_start.isoformat(),
                'end_date': new_end.isoformat(),
            }
        ],
        start_date=new_start.isoformat(),
        end_date=new_end.isoformat(),
    )
    assert other_shipment['id']

    # Pair validation errors.
    for payload in (
        {'start_date': new_start.isoformat()},
        {'end_date': new_end.isoformat()},
        {'start_date': None, 'end_date': None},
        {'start_date': new_end.isoformat(), 'end_date': new_start.isoformat()},
    ):
        bad = await async_client.patch(
            f'/api/v1/projects/{project_id}/shipments/{shipment_id}', json=payload
        )
        assert bad.status_code == 400, (payload, bad.text)

    patched = await async_client.patch(
        f'/api/v1/projects/{project_id}/shipments/{shipment_id}',
        json={'start_date': new_start.isoformat(), 'end_date': new_end.isoformat()},
    )
    assert patched.status_code == 200, patched.text
    data = patched.json()
    assert _parse(data['start_date']) == new_start
    assert _parse(data['end_date']) == new_end
    assert len(data['date_conflicts']) == 1
    conflict = data['date_conflicts'][0]
    assert conflict['booking_id'] == by_equipment[e_conflict.id]
    assert conflict['equipment_id'] == e_conflict.id
    assert _parse(conflict['current_start_date']) == plan_start
    assert _parse(conflict['current_end_date']) == plan_end
    assert _parse(conflict['requested_start_date']) == new_start
    assert _parse(conflict['requested_end_date']) == new_end
    assert conflict['reason'] == 'equipment_unavailable'

    booking_states = {}
    for equipment in (e_matching, e_custom, e_accepted, e_removed, e_conflict):
        row = await _reload_booking(db_session, by_equipment[equipment.id])
        booking_states[equipment.name] = (row.start_date, row.end_date)
    assert booking_states['Matching'] == (new_start, new_end)
    assert booking_states['Custom'] == (_future(11), _future(19))
    assert booking_states['Accepted'] == (plan_start, plan_end)
    assert booking_states['Removed'] == (plan_start, plan_end)
    assert booking_states['Conflict'] == (plan_start, plan_end)

    detail = await async_client.get(
        f'/api/v1/projects/{project_id}/shipments/{shipment_id}'
    )
    assert detail.status_code == 200, detail.text
    assert detail.json()['date_conflicts'] == []

    # Summary is recomputed from booking dates of this DRAFT shipment.
    project_detail = (await async_client.get(f'/api/v1/projects/{project_id}')).json()
    expected_start = min(plan_start, _future(11), new_start)
    expected_end = max(plan_end, _future(19), new_end)
    assert _parse(project_detail['summary_start_date']) == expected_start
    assert _parse(project_detail['summary_end_date']) == expected_end


@pytest.mark.asyncio
async def test_project_plan_change_and_dobor_do_not_rewrite_dates(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """Test scenario."""
    plan_start, plan_end = _future(8), _future(12)
    project = await _create_project(
        async_client, test_client.id, 'Plan and dob', plan_start, plan_end
    )
    project_id = project['id']
    e_initial = await _make_equipment(db_session, test_category, 'Initial')
    e_added = await _make_equipment(db_session, test_category, 'Added')
    shipment = await _create_shipment(
        async_client,
        project_id,
        [
            {
                'equipment_id': e_initial.id,
                'start_date': plan_start.isoformat(),
                'end_date': plan_end.isoformat(),
            }
        ],
        start_date=plan_start.isoformat(),
        end_date=plan_end.isoformat(),
    )
    shipment_id = shipment['id']
    initial_booking_id = shipment['bookings'][0]['id']

    new_plan_start, new_plan_end = _future(30), _future(34)
    updated = await async_client.put(
        f'/api/v1/projects/{project_id}',
        json={
            'name': project['name'],
            'start_date': new_plan_start.isoformat(),
            'end_date': new_plan_end.isoformat(),
        },
    )
    assert updated.status_code == 200, updated.text
    shipment_after_plan = (
        await async_client.get(f'/api/v1/projects/{project_id}/shipments/{shipment_id}')
    ).json()
    assert _parse(shipment_after_plan['start_date']) == plan_start
    assert _parse(shipment_after_plan['end_date']) == plan_end
    assert _parse(shipment_after_plan['bookings'][0]['start_date']) == plan_start
    assert _parse(shipment_after_plan['bookings'][0]['end_date']) == plan_end
    assert _parse(updated.json()['summary_start_date']) == plan_start
    assert _parse(updated.json()['summary_end_date']) == plan_end

    # Dobor: position dates outside the shipment period are preserved.
    added_start, added_end = _future(5), _future(16)
    added_response = await async_client.post(
        '/api/v1/bookings/',
        json={
            'client_id': test_client.id,
            'equipment_id': e_added.id,
            'project_id': project_id,
            'shipment_id': shipment_id,
            'start_date': added_start.isoformat(),
            'end_date': added_end.isoformat(),
            'total_amount': 0,
        },
    )
    assert added_response.status_code == 201, added_response.text
    added_booking = added_response.json()
    assert _parse(added_booking['start_date']) == added_start
    assert _parse(added_booking['end_date']) == added_end
    db_session.expire_all()

    shipment_after_add = (
        await async_client.get(f'/api/v1/projects/{project_id}/shipments/{shipment_id}')
    ).json()
    assert _parse(shipment_after_add['start_date']) == plan_start
    assert _parse(shipment_after_add['end_date']) == plan_end
    assert len(shipment_after_add['bookings']) == 2
    original = await _reload_booking(db_session, initial_booking_id)
    assert original.start_date == plan_start
    assert original.end_date == plan_end

    project_after_add = (
        await async_client.get(f'/api/v1/projects/{project_id}')
    ).json()
    assert _parse(project_after_add['start_date']) == new_plan_start
    assert _parse(project_after_add['end_date']) == new_plan_end
    assert _parse(project_after_add['summary_start_date']) == added_start
    assert _parse(project_after_add['summary_end_date']) == added_end


@pytest.mark.asyncio
async def test_patch_shipment_period_minute_precision_and_partial_date_match(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """Matching uses UTC minute equality; a single differing date keeps dates."""
    start, end = _future(10), _future(20)
    project = await _create_project(
        async_client, test_client.id, 'Minute precision', start, end
    )
    e_same_minute = await _make_equipment(db_session, test_category, 'Same minute')
    e_start_diff = await _make_equipment(db_session, test_category, 'Start differs')
    e_end_diff = await _make_equipment(db_session, test_category, 'End differs')

    shipment = await _create_shipment(
        async_client,
        project['id'],
        [
            {
                'equipment_id': e_same_minute.id,
                'start_date': start.replace(second=45).isoformat(),
                'end_date': end.replace(second=30).isoformat(),
            },
            {
                'equipment_id': e_start_diff.id,
                'start_date': (start + timedelta(minutes=1)).isoformat(),
                'end_date': end.isoformat(),
            },
            {
                'equipment_id': e_end_diff.id,
                'start_date': start.isoformat(),
                'end_date': (end + timedelta(minutes=1)).isoformat(),
            },
        ],
        start_date=start.isoformat(),
        end_date=end.isoformat(),
    )
    booking_ids = {b['equipment_id']: b['id'] for b in shipment['bookings']}
    new_start, new_end = _future(30), _future(35)

    patched = await async_client.patch(
        f"/api/v1/projects/{project['id']}/shipments/{shipment['id']}",
        json={'start_date': new_start.isoformat(), 'end_date': new_end.isoformat()},
    )
    assert patched.status_code == 200, patched.text
    assert patched.json()['date_conflicts'] == []

    states = {
        equipment.name: await _reload_booking(db_session, booking_ids[equipment.id])
        for equipment in (e_same_minute, e_start_diff, e_end_diff)
    }
    assert states['Same minute'].start_date == new_start
    assert states['Same minute'].end_date == new_end
    assert states['Start differs'].start_date == start + timedelta(minutes=1)
    assert states['Start differs'].end_date == end
    assert states['End differs'].start_date == start
    assert states['End differs'].end_date == end + timedelta(minutes=1)


@pytest.mark.asyncio
async def test_patch_shipment_period_invalid_pairs_and_duration_bounds(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """Test scenario."""
    start, end = _future(10), _future(20)
    project = await _create_project(
        async_client, test_client.id, 'Duration', start, end
    )
    equipment = await _make_equipment(db_session, test_category, 'Duration cam')
    shipment = await _create_shipment(
        async_client,
        project['id'],
        [
            {
                'equipment_id': equipment.id,
                'start_date': start.isoformat(),
                'end_date': end.isoformat(),
            }
        ],
        start_date=start.isoformat(),
        end_date=end.isoformat(),
    )
    url = f"/api/v1/projects/{project['id']}/shipments/{shipment['id']}"
    new_start = _future(30)
    too_short_end = new_start + timedelta(minutes=30)
    too_long_end = new_start + timedelta(days=365, hours=1)

    for payload in (
        {'start_date': None, 'end_date': end.isoformat()},
        {'start_date': new_start.isoformat(), 'end_date': None},
        {'start_date': new_start.isoformat(), 'end_date': new_start.isoformat()},
        {
            'start_date': new_start.isoformat(),
            'end_date': too_short_end.isoformat(),
        },
        {'start_date': new_start.isoformat(), 'end_date': too_long_end.isoformat()},
    ):
        response = await async_client.patch(url, json=payload)
        assert response.status_code == 400, (payload, response.text)

    detail = await async_client.get(url)
    assert detail.status_code == 200, detail.text
    assert _parse(detail.json()['start_date']) == start
    assert _parse(detail.json()['end_date']) == end


@pytest.mark.asyncio
async def test_equipment_availability_ignores_removed_positions(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """Test scenario."""
    start, end = _future(10), _future(12)
    project = await _create_project(
        async_client, test_client.id, 'Removed availability', start, end
    )
    equipment = await _make_equipment(db_session, test_category, 'Removed avail')
    shipment = await _create_shipment(
        async_client,
        project['id'],
        [
            {
                'equipment_id': equipment.id,
                'start_date': start.isoformat(),
                'end_date': end.isoformat(),
            }
        ],
        start_date=start.isoformat(),
        end_date=end.isoformat(),
    )
    removed = await _reload_booking(db_session, shipment['bookings'][0]['id'])
    removed.removed_from_shipment_at = datetime.now(timezone.utc)
    await db_session.commit()

    from backend.repositories import BookingRepository

    assert (
        await BookingRepository(db_session).check_availability(equipment.id, start, end)
        is True
    )

    other_project = await _create_project(
        async_client, test_client.id, 'Removed availability other', start, end
    )
    other_shipment = await _create_shipment(
        async_client,
        other_project['id'],
        [
            {
                'equipment_id': equipment.id,
                'start_date': start.isoformat(),
                'end_date': end.isoformat(),
            }
        ],
        start_date=start.isoformat(),
        end_date=end.isoformat(),
    )
    assert other_shipment['id']


@pytest.mark.asyncio
async def test_patch_shipment_period_skips_deleted_and_removed_and_checks_overdue(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """Test scenario."""
    start, end = _future(10), _future(20)
    project = await _create_project(
        async_client, test_client.id, 'Skip states', start, end
    )
    e_deleted = await _make_equipment(db_session, test_category, 'Deleted pos')
    e_removed = await _make_equipment(db_session, test_category, 'Removed pos')
    e_overdue = await _make_equipment(db_session, test_category, 'Overdue pos')
    shipment = await _create_shipment(
        async_client,
        project['id'],
        [
            {
                'equipment_id': equipment.id,
                'start_date': start.isoformat(),
                'end_date': end.isoformat(),
            }
            for equipment in (e_deleted, e_removed, e_overdue)
        ],
        start_date=start.isoformat(),
        end_date=end.isoformat(),
    )
    target_ids = {b['equipment_id']: b['id'] for b in shipment['bookings']}
    deleted_row = await _reload_booking(db_session, target_ids[e_deleted.id])
    deleted_row.deleted_at = datetime.now(timezone.utc)
    removed_row = await _reload_booking(db_session, target_ids[e_removed.id])
    removed_row.removed_from_shipment_at = datetime.now(timezone.utc)
    await db_session.commit()

    new_start, new_end = _future(30), _future(33)
    other_project = await _create_project(
        async_client, test_client.id, 'Competing overdue', new_start, new_end
    )
    other_shipment = await _create_shipment(
        async_client,
        other_project['id'],
        [
            {
                'equipment_id': equipment.id,
                'start_date': new_start.isoformat(),
                'end_date': new_end.isoformat(),
            }
            for equipment in (e_deleted, e_removed, e_overdue)
        ],
        start_date=new_start.isoformat(),
        end_date=new_end.isoformat(),
    )
    other_ids = {b['equipment_id']: b['id'] for b in other_shipment['bookings']}
    overdue_competitor = await _reload_booking(db_session, other_ids[e_overdue.id])
    overdue_competitor.booking_status = BookingStatus.OVERDUE
    await db_session.commit()

    patched = await async_client.patch(
        f"/api/v1/projects/{project['id']}/shipments/{shipment['id']}",
        json={'start_date': new_start.isoformat(), 'end_date': new_end.isoformat()},
    )
    assert patched.status_code == 200, patched.text
    conflicts = patched.json()['date_conflicts']
    assert [item['booking_id'] for item in conflicts] == [target_ids[e_overdue.id]]
    assert conflicts[0]['equipment_id'] == e_overdue.id
    assert conflicts[0]['reason'] == 'equipment_unavailable'

    for equipment in (e_deleted, e_removed, e_overdue):
        row = await _reload_booking(db_session, target_ids[equipment.id])
        assert row.start_date == start
        assert row.end_date == end


@pytest.mark.asyncio
async def test_post_project_and_payment_status_return_summary_fields(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """Test scenario."""
    plan_start, plan_end = _future(10), _future(20)
    booking_start, booking_end = _future(12), _future(18)
    equipment = await _make_equipment(db_session, test_category, 'Create summary')

    created = await async_client.post(
        '/api/v1/projects/',
        json={
            'name': f'Create summary {uuid4().hex[:6]}',
            'client_id': test_client.id,
            'start_date': plan_start.isoformat(),
            'end_date': plan_end.isoformat(),
            'bookings': [
                {
                    'equipment_id': equipment.id,
                    'start_date': booking_start.isoformat(),
                    'end_date': booking_end.isoformat(),
                    'quantity': 1,
                }
            ],
        },
    )
    assert created.status_code == 201, created.text
    created_data = created.json()
    assert _parse(created_data['start_date']) == plan_start
    assert _parse(created_data['end_date']) == plan_end
    assert _parse(created_data['summary_start_date']) == booking_start
    assert _parse(created_data['summary_end_date']) == booking_end

    paid = await async_client.patch(
        f"/api/v1/projects/{created_data['id']}/payment-status",
        json={'payment_status': 'PAID', 'captcha_code': '0990'},
    )
    assert paid.status_code == 200, paid.text
    paid_data = paid.json()
    assert paid_data['payment_status'] == 'PAID'
    assert _parse(paid_data['summary_start_date']) == booking_start
    assert _parse(paid_data['summary_end_date']) == booking_end

    empty = await _create_project(async_client, test_client.id, 'Empty create')
    assert empty['summary_start_date'] is None
    assert empty['summary_end_date'] is None
