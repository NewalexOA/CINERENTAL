"""Integration tests for shipment API (story 2)."""

from datetime import datetime, timedelta, timezone
from typing import Any
from uuid import uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from backend.models import (
    Booking,
    Category,
    Client,
    Equipment,
    EquipmentStatus,
    Project,
    Shipment,
    ShipmentStatus,
)


def _parse(value: str) -> datetime:
    return datetime.fromisoformat(value.replace('Z', '+00:00'))


def _future(hours: int) -> datetime:
    return (datetime.now(timezone.utc) + timedelta(days=1)).replace(
        microsecond=0
    ) + timedelta(hours=hours)


async def _make_equipment(
    db_session: AsyncSession,
    category: Category,
    name: str,
    serial_number: str | None = None,
) -> Equipment:
    barcode = f'BC-{uuid4().hex[:12]}'
    equipment = Equipment(
        name=name,
        category_id=category.id,
        barcode=barcode,
        serial_number=serial_number or f'SN-{uuid4().hex[:8]}',
        replacement_cost=1000,
        status=EquipmentStatus.AVAILABLE,
    )
    db_session.add(equipment)
    await db_session.commit()
    await db_session.refresh(equipment)
    return equipment


async def _make_client(db_session: AsyncSession, name: str) -> Client:
    client = Client(
        name=name,
        phone='+7 900 000-00-00',
        company=f'{name} Company',
        email=f'{uuid4().hex[:8]}@example.com',
    )
    db_session.add(client)
    await db_session.commit()
    await db_session.refresh(client)
    return client


async def _create_empty_project(
    async_client: AsyncClient,
    client_id: int,
    with_plan: bool = True,
) -> dict[str, Any]:
    payload = {
        'name': f'Shipment test project {uuid4().hex[:8]}',
        'client_id': client_id,
    }
    if with_plan:
        payload['start_date'] = _future(0).isoformat()
        payload['end_date'] = _future(120).isoformat()
    response = await async_client.post('/api/v1/projects/', json=payload)
    assert response.status_code == 201, response.text
    return dict(response.json())


async def _create_shipment(
    async_client: AsyncClient,
    project_id: int,
    bookings: list[dict],
    **extra: Any,
) -> Any:
    response = await async_client.post(
        f'/api/v1/projects/{project_id}/shipments',
        json={'bookings': bookings, **extra},
    )
    return response


@pytest.mark.asyncio
async def test_list_shipments_orders_by_number_and_hides_deleted(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """GET /shipments returns non-deleted shipments ordered by number."""
    project = await _create_empty_project(async_client, test_client.id)
    equipment = await _make_equipment(db_session, test_category, 'List camera')
    start, end = _future(24), _future(72)
    first = await _create_shipment(
        async_client,
        project['id'],
        [
            {
                'equipment_id': equipment.id,
                'start_date': start.isoformat(),
                'end_date': end.isoformat(),
            }
        ],
    )
    assert first.status_code == 201, first.text
    second = await _create_shipment(
        async_client,
        project['id'],
        [
            {
                'equipment_id': equipment.id,
                'start_date': _future(96).isoformat(),
                'end_date': _future(144).isoformat(),
            }
        ],
    )
    assert second.status_code == 201, second.text
    third = await _create_shipment(
        async_client,
        project['id'],
        [
            {
                'equipment_id': equipment.id,
                'start_date': _future(168).isoformat(),
                'end_date': _future(216).isoformat(),
            }
        ],
    )
    assert third.status_code == 201, third.text

    # Hide the middle shipment directly (soft delete belongs to story 7).
    second_row = await db_session.get(Shipment, second.json()['id'])
    assert second_row is not None
    second_row.deleted_at = datetime.now(timezone.utc)
    await db_session.commit()

    response = await async_client.get(f"/api/v1/projects/{project['id']}/shipments")
    assert response.status_code == 200, response.text
    data = response.json()
    assert [item['number'] for item in data] == [1, 3]
    assert [item['id'] for item in data] == [
        first.json()['id'],
        third.json()['id'],
    ]

    trailing = await async_client.get(f"/api/v1/projects/{project['id']}/shipments/")
    assert trailing.status_code == 200, trailing.text
    assert [item['number'] for item in trailing.json()] == [1, 3]

    hidden = await async_client.get(
        f"/api/v1/projects/{project['id']}/shipments/{second.json()['id']}"
    )
    assert hidden.status_code == 404


@pytest.mark.asyncio
async def test_create_shipment_defaults(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """Defaults: number, name, contact, project period and DRAFT status."""
    plan_start, plan_end = _future(0), _future(120)
    project_response = await async_client.post(
        '/api/v1/projects/',
        json={
            'name': f'Default shipment {uuid4().hex[:8]}',
            'client_id': test_client.id,
            'start_date': plan_start.isoformat(),
            'end_date': plan_end.isoformat(),
        },
    )
    assert project_response.status_code == 201, project_response.text
    project = project_response.json()
    equipment = await _make_equipment(db_session, test_category, 'Default camera')
    item_start, item_end = _future(24), _future(48)

    created = await _create_shipment(
        async_client,
        project['id'],
        [
            {
                'equipment_id': equipment.id,
                'start_date': item_start.isoformat(),
                'end_date': item_end.isoformat(),
                'quantity': 1,
            }
        ],
    )
    assert created.status_code == 201, created.text
    data = created.json()
    assert data['project_id'] == project['id']
    assert data['project_name'] == project['name']
    assert data['number'] == 1
    assert data['name'] == 'Отгрузка №1'
    assert data['contact_client_id'] == test_client.id
    assert data['contact_client_name'] == test_client.name
    assert data['status'] == 'DRAFT'
    assert _parse(data['start_date']) == _parse(project['start_date'])
    assert _parse(data['end_date']) == _parse(project['end_date'])

    assert len(data['bookings']) == 1
    booking = data['bookings'][0]
    assert booking['shipment_id'] == data['id']
    assert booking['project_id'] == project['id']
    assert booking['contact_client_id'] == test_client.id
    assert _parse(booking['start_date']) == item_start
    assert _parse(booking['end_date']) == item_end

    detail = await async_client.get(f"/api/v1/projects/{project['id']}")
    assert detail.status_code == 200, detail.text
    assert detail.json()['next_shipment_number'] == 2

    second = await _create_shipment(
        async_client,
        project['id'],
        [
            {
                'equipment_id': equipment.id,
                'start_date': _future(72).isoformat(),
                'end_date': _future(96).isoformat(),
            }
        ],
    )
    assert second.status_code == 201, second.text
    assert second.json()['number'] == 2
    assert second.json()['name'] == 'Отгрузка №2'


@pytest.mark.asyncio
async def test_create_shipment_period_rules(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """No plan/request dates use position min/max; explicit pair wins."""
    project = await _create_empty_project(async_client, test_client.id, with_plan=False)
    equipment = await _make_equipment(db_session, test_category, 'Period camera')
    equipment2 = await _make_equipment(db_session, test_category, 'Period lens')
    early_start, early_end = _future(24), _future(48)
    late_start, late_end = _future(36), _future(96)

    first = await _create_shipment(
        async_client,
        project['id'],
        [
            {
                'equipment_id': equipment.id,
                'start_date': early_start.isoformat(),
                'end_date': early_end.isoformat(),
            },
            {
                'equipment_id': equipment2.id,
                'start_date': late_start.isoformat(),
                'end_date': late_end.isoformat(),
            },
        ],
    )
    assert first.status_code == 201, first.text
    first_data = first.json()
    assert _parse(first_data['start_date']) == early_start
    assert _parse(first_data['end_date']) == late_end

    contact = await _make_client(db_session, 'Shipment contact')
    requested_start, requested_end = _future(12), _future(60)
    item_start, item_end = _future(120), _future(144)
    second = await _create_shipment(
        async_client,
        project['id'],
        [
            {
                'equipment_id': equipment.id,
                'start_date': item_start.isoformat(),
                'end_date': item_end.isoformat(),
            }
        ],
        name='Explicit shipment',
        contact_client_id=contact.id,
        start_date=requested_start.isoformat(),
        end_date=requested_end.isoformat(),
        description='Shipment description',
        notes='Shipment notes',
    )
    assert second.status_code == 201, second.text
    second_data = second.json()
    assert second_data['number'] == 2
    assert second_data['name'] == 'Explicit shipment'
    assert second_data['contact_client_id'] == contact.id
    assert second_data['contact_client_name'] == contact.name
    assert second_data['description'] == 'Shipment description'
    assert second_data['notes'] == 'Shipment notes'
    assert _parse(second_data['start_date']) == requested_start
    assert _parse(second_data['end_date']) == requested_end
    assert second_data['bookings'][0]['contact_client_id'] == contact.id
    assert _parse(second_data['bookings'][0]['start_date']) == item_start


@pytest.mark.asyncio
async def test_create_shipment_rejects_invalid_contact(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """Explicit contact must exist and not be soft-deleted (400)."""
    project = await _create_empty_project(async_client, test_client.id)
    equipment = await _make_equipment(db_session, test_category, 'Contact camera')
    bookings = [
        {
            'equipment_id': equipment.id,
            'start_date': _future(24).isoformat(),
            'end_date': _future(48).isoformat(),
        }
    ]

    missing = await _create_shipment(
        async_client, project['id'], bookings, contact_client_id=999999
    )
    assert missing.status_code == 400, missing.text

    deleted_client = await _make_client(db_session, 'Deleted contact')
    deleted_client.deleted_at = datetime.now(timezone.utc)
    await db_session.commit()
    deleted = await _create_shipment(
        async_client,
        project['id'],
        bookings,
        contact_client_id=deleted_client.id,
    )
    assert deleted.status_code == 400, deleted.text

    listed = await async_client.get(f"/api/v1/projects/{project['id']}/shipments")
    assert listed.json() == []

    # A valid contact different from the project client is allowed and is
    # copied to every position while the project main client stays unchanged.
    other_contact = await _make_client(db_session, 'Other valid contact')
    created = await _create_shipment(
        async_client,
        project['id'],
        bookings,
        contact_client_id=other_contact.id,
    )
    assert created.status_code == 201, created.text
    data = created.json()
    assert data['contact_client_id'] == other_contact.id
    assert data['contact_client_name'] == other_contact.name
    assert data['bookings'][0]['contact_client_id'] == other_contact.id
    project_detail = await async_client.get(f"/api/v1/projects/{project['id']}")
    assert project_detail.json()['client_id'] == test_client.id


@pytest.mark.asyncio
async def test_create_shipment_on_deleted_project_is_404(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """A deleted project cannot receive a new shipment."""
    project = await _create_empty_project(async_client, test_client.id)
    equipment = await _make_equipment(
        db_session, test_category, 'Deleted project camera'
    )
    project_row = await db_session.get(Project, project['id'])
    assert project_row is not None
    project_row.deleted_at = datetime.now(timezone.utc)
    await db_session.commit()

    response = await _create_shipment(
        async_client,
        project['id'],
        [
            {
                'equipment_id': equipment.id,
                'start_date': _future(24).isoformat(),
                'end_date': _future(48).isoformat(),
            }
        ],
    )
    assert response.status_code == 404, response.text
    shipments = await db_session.execute(
        select(Shipment).where(Shipment.project_id == project['id'])
    )
    assert shipments.scalars().all() == []
    listed = await async_client.get(f"/api/v1/projects/{project['id']}/shipments")
    assert listed.status_code == 404


@pytest.mark.asyncio
async def test_create_shipment_validation_and_atomicity(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """Any position error rolls back the shipment and all positions."""
    project = await _create_empty_project(async_client, test_client.id)
    equipment = await _make_equipment(db_session, test_category, 'Atomic camera')
    valid_item = {
        'equipment_id': equipment.id,
        'start_date': _future(24).isoformat(),
        'end_date': _future(48).isoformat(),
    }

    empty = await _create_shipment(async_client, project['id'], [])
    assert empty.status_code == 400, empty.text

    extra_field = await _create_shipment(
        async_client, project['id'], [valid_item], unexpected='value'
    )
    assert extra_field.status_code == 400, extra_field.text

    one_date = await _create_shipment(
        async_client,
        project['id'],
        [valid_item],
        start_date=_future(24).isoformat(),
    )
    assert one_date.status_code == 400, one_date.text

    bad_dates = await _create_shipment(
        async_client,
        project['id'],
        [
            {
                'equipment_id': equipment.id,
                'start_date': _future(48).isoformat(),
                'end_date': _future(24).isoformat(),
            }
        ],
    )
    assert bad_dates.status_code == 400, bad_dates.text

    unknown_equipment = await _create_shipment(
        async_client,
        project['id'],
        [valid_item, {**valid_item, 'equipment_id': 999999}],
    )
    assert unknown_equipment.status_code == 404, unknown_equipment.text

    shipments = await async_client.get(f"/api/v1/projects/{project['id']}/shipments")
    assert shipments.json() == []
    bookings = await db_session.execute(
        select(Booking).where(Booking.project_id == project['id'])
    )
    assert bookings.scalars().all() == []

    # Availability conflict: overlapping serialized equipment booking.
    first = await _create_shipment(async_client, project['id'], [valid_item])
    assert first.status_code == 201, first.text
    conflict = await _create_shipment(
        async_client,
        project['id'],
        [
            {
                'equipment_id': equipment.id,
                'start_date': _future(30).isoformat(),
                'end_date': _future(40).isoformat(),
            }
        ],
    )
    assert conflict.status_code == 409, conflict.text
    shipments_after = await async_client.get(
        f"/api/v1/projects/{project['id']}/shipments"
    )
    assert len(shipments_after.json()) == 1


@pytest.mark.asyncio
async def test_shipment_detail_and_positions_are_scoped(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """Shipment detail/bookings/paginated show only the selected shipment."""
    project = await _create_empty_project(async_client, test_client.id, with_plan=False)
    equipment_one = await _make_equipment(db_session, test_category, 'Camera one')
    equipment_two = await _make_equipment(db_session, test_category, 'Camera two')
    start, end = _future(24), _future(48)
    first = await _create_shipment(
        async_client,
        project['id'],
        [
            {
                'equipment_id': equipment_one.id,
                'start_date': start.isoformat(),
                'end_date': end.isoformat(),
            }
        ],
    )
    second = await _create_shipment(
        async_client,
        project['id'],
        [
            {
                'equipment_id': equipment_two.id,
                'start_date': start.isoformat(),
                'end_date': end.isoformat(),
            }
        ],
    )
    assert first.status_code == 201, first.text
    assert second.status_code == 201, second.text
    first_id = first.json()['id']
    second_id = second.json()['id']

    detail = await async_client.get(
        f"/api/v1/projects/{project['id']}/shipments/{first_id}"
    )
    assert detail.status_code == 200, detail.text
    detail_bookings = detail.json()['bookings']
    assert [b['equipment_id'] for b in detail_bookings] == [equipment_one.id]
    assert detail_bookings[0]['has_different_dates'] is False

    listed = await async_client.get(
        f"/api/v1/projects/{project['id']}/shipments/{first_id}/bookings"
    )
    assert listed.status_code == 200, listed.text
    assert [b['equipment_id'] for b in listed.json()] == [equipment_one.id]
    assert listed.json()[0]['shipment_id'] == first_id

    paginated = await async_client.get(
        f"/api/v1/projects/{project['id']}/shipments/{first_id}/bookings/paginated"
    )
    assert paginated.status_code == 200, paginated.text
    page = paginated.json()
    assert page['total'] == 1
    assert page['items'][0]['equipment_id'] == equipment_one.id
    assert page['items'][0]['shipment_id'] == first_id
    assert page['items'][0]['shipment_name'] == first.json()['name']
    assert page['items'][0]['project_id'] == project['id']

    # A position explicitly removed from the shipment is hidden.
    booking_id = detail_bookings[0]['id']
    booking = await db_session.get(Booking, booking_id)
    assert booking is not None
    booking.removed_from_shipment_at = datetime.now(timezone.utc)
    await db_session.commit()
    after_removal = await async_client.get(
        f"/api/v1/projects/{project['id']}/shipments/{first_id}"
    )
    assert after_removal.json()['bookings'] == []

    wrong_pair = await async_client.get(
        f"/api/v1/projects/{project['id']}/shipments/999999"
    )
    assert wrong_pair.status_code == 404
    other_project = await _create_empty_project(async_client, test_client.id)
    mismatch = await async_client.get(
        f"/api/v1/projects/{other_project['id']}/shipments/{second_id}"
    )
    assert mismatch.status_code == 404


@pytest.mark.asyncio
async def test_shipment_paginated_search_category_and_removed_exclusion(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """Pagination filters by query/category and hides removed positions."""
    second_category = Category(
        name=f'Second category {uuid4().hex[:8]}',
        description='Second category for pagination',
    )
    db_session.add(second_category)
    await db_session.commit()
    await db_session.refresh(second_category)

    project = await _create_empty_project(async_client, test_client.id, with_plan=False)
    alpha = await _make_equipment(db_session, test_category, 'Alpha Camera')
    beta = await _make_equipment(db_session, second_category, 'Beta Lens')
    start, end = _future(24), _future(48)
    created = await _create_shipment(
        async_client,
        project['id'],
        [
            {
                'equipment_id': alpha.id,
                'start_date': start.isoformat(),
                'end_date': end.isoformat(),
            },
            {
                'equipment_id': beta.id,
                'start_date': start.isoformat(),
                'end_date': end.isoformat(),
            },
        ],
    )
    assert created.status_code == 201, created.text
    shipment_id = created.json()['id']
    base = (
        f"/api/v1/projects/{project['id']}/shipments/{shipment_id}"
        '/bookings/paginated'
    )

    by_query = await async_client.get(base, params={'query': 'alpha'})
    assert by_query.status_code == 200, by_query.text
    assert by_query.json()['total'] == 1
    assert by_query.json()['items'][0]['equipment_id'] == alpha.id

    by_category = await async_client.get(
        base, params={'category_id': second_category.id}
    )
    assert by_category.status_code == 200, by_category.text
    assert by_category.json()['total'] == 1
    assert by_category.json()['items'][0]['equipment_id'] == beta.id

    # LIKE metacharacters are escaped and must not match everything.
    for pattern in ('%%%', '___'):
        wildcard = await async_client.get(base, params={'query': pattern})
        assert wildcard.status_code == 200, wildcard.text
        assert wildcard.json()['total'] == 0, wildcard.text

    alpha_booking = next(
        booking
        for booking in created.json()['bookings']
        if booking['equipment_id'] == alpha.id
    )
    booking_row = await db_session.get(Booking, alpha_booking['id'])
    assert booking_row is not None
    booking_row.removed_from_shipment_at = datetime.now(timezone.utc)
    await db_session.commit()

    all_page = await async_client.get(base)
    assert all_page.status_code == 200, all_page.text
    assert all_page.json()['total'] == 1
    assert all_page.json()['items'][0]['equipment_id'] == beta.id

    removed_query = await async_client.get(base, params={'query': 'alpha'})
    assert removed_query.json()['total'] == 0

    listed = await async_client.get(
        f"/api/v1/projects/{project['id']}/shipments/{shipment_id}/bookings"
    )
    assert [item['equipment_id'] for item in listed.json()] == [beta.id]
    detail = await async_client.get(
        f"/api/v1/projects/{project['id']}/shipments/{shipment_id}"
    )
    assert [item['equipment_id'] for item in detail.json()['bookings']] == [beta.id]


@pytest.mark.asyncio
async def test_shipment_date_filter_paginated(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """Paginated date filter compares position dates with shipment period."""
    project = await _create_empty_project(async_client, test_client.id, with_plan=False)
    equipment = await _make_equipment(db_session, test_category, 'Filter camera')
    equipment2 = await _make_equipment(db_session, test_category, 'Filter lens')
    start, end = _future(24), _future(48)
    later_start, later_end = _future(30), _future(60)
    created = await _create_shipment(
        async_client,
        project['id'],
        [
            {
                'equipment_id': equipment.id,
                'start_date': start.isoformat(),
                'end_date': end.isoformat(),
            },
            {
                'equipment_id': equipment2.id,
                'start_date': later_start.isoformat(),
                'end_date': later_end.isoformat(),
            },
        ],
        start_date=start.isoformat(),
        end_date=end.isoformat(),
    )
    assert created.status_code == 201, created.text
    shipment_id = created.json()['id']
    by_equipment = {
        booking['equipment_id']: booking for booking in created.json()['bookings']
    }
    assert by_equipment[equipment.id]['has_different_dates'] is False
    assert by_equipment[equipment2.id]['has_different_dates'] is True

    different = await async_client.get(
        f"/api/v1/projects/{project['id']}/shipments/{shipment_id}/bookings/paginated",
        params={'date_filter': 'different'},
    )
    assert different.status_code == 200, different.text
    assert different.json()['total'] == 1
    assert different.json()['items'][0]['equipment_id'] == equipment2.id
    matching = await async_client.get(
        f"/api/v1/projects/{project['id']}/shipments/{shipment_id}/bookings/paginated",
        params={'date_filter': 'matching'},
    )
    assert matching.status_code == 200, matching.text
    assert matching.json()['total'] == 1
    assert matching.json()['items'][0]['equipment_id'] == equipment.id


@pytest.mark.asyncio
async def test_patch_shipment_title_fields(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """PATCH updates name/description/notes and rejects empty names."""
    project = await _create_empty_project(async_client, test_client.id)
    equipment = await _make_equipment(db_session, test_category, 'Patch camera')
    created = await _create_shipment(
        async_client,
        project['id'],
        [
            {
                'equipment_id': equipment.id,
                'start_date': _future(24).isoformat(),
                'end_date': _future(48).isoformat(),
            }
        ],
    )
    shipment_id = created.json()['id']
    patched = await async_client.patch(
        f"/api/v1/projects/{project['id']}/shipments/{shipment_id}",
        json={
            'name': 'Переименованная отгрузка',
            'description': 'Новое описание',
            'notes': 'Новые заметки',
        },
    )
    assert patched.status_code == 200, patched.text
    data = patched.json()
    assert data['name'] == 'Переименованная отгрузка'
    assert data['description'] == 'Новое описание'
    assert data['notes'] == 'Новые заметки'
    assert data['number'] == 1
    assert len(data['bookings']) == 1

    partial = await async_client.patch(
        f"/api/v1/projects/{project['id']}/shipments/{shipment_id}",
        json={'notes': None},
    )
    assert partial.status_code == 200, partial.text
    assert partial.json()['notes'] is None
    assert partial.json()['name'] == 'Переименованная отгрузка'

    for payload in ({'name': ''}, {'name': '   '}, {'name': None}):
        response = await async_client.patch(
            f"/api/v1/projects/{project['id']}/shipments/{shipment_id}",
            json=payload,
        )
        assert response.status_code == 400, (payload, response.text)

    trimmed = await async_client.patch(
        f"/api/v1/projects/{project['id']}/shipments/{shipment_id}",
        json={'name': '  Отгрузка с пробелами  '},
    )
    assert trimmed.status_code == 200, trimmed.text
    assert trimmed.json()['name'] == 'Отгрузка с пробелами'

    for payload in (
        {'name': 'x' * 256},
        {'description': 'x' * 1001},
        {'notes': 'x' * 1001},
    ):
        response = await async_client.patch(
            f"/api/v1/projects/{project['id']}/shipments/{shipment_id}",
            json=payload,
        )
        assert response.status_code == 400, (list(payload), response.text)

    # Story 2 supports only name/description/notes in PATCH.
    unsupported = await async_client.patch(
        f"/api/v1/projects/{project['id']}/shipments/{shipment_id}",
        json={'status': 'ACTIVE'},
    )
    assert unsupported.status_code == 400

    wrong_project = await _create_empty_project(async_client, test_client.id)
    mismatch = await async_client.patch(
        f"/api/v1/projects/{wrong_project['id']}/shipments/{shipment_id}",
        json={'name': 'Нет'},
    )
    assert mismatch.status_code == 404


@pytest.mark.asyncio
async def test_print_shipment_html_and_old_print_404(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """Print HTML uses shipment context and old print endpoints are gone."""
    project = await _create_empty_project(async_client, test_client.id, with_plan=False)
    equipment_one = await _make_equipment(db_session, test_category, 'Print camera one')
    equipment_two = await _make_equipment(db_session, test_category, 'Print camera two')
    contact = await _make_client(db_session, 'Print contact')
    start, end = _future(24), _future(48)
    first = await _create_shipment(
        async_client,
        project['id'],
        [
            {
                'equipment_id': equipment_one.id,
                'start_date': start.isoformat(),
                'end_date': end.isoformat(),
            }
        ],
        name='Камера 1',
        contact_client_id=contact.id,
        description='Описание первой отгрузки',
        notes='Заметки первой отгрузки',
    )
    assert first.status_code == 201, first.text
    first_id = first.json()['id']
    second = await _create_shipment(
        async_client,
        project['id'],
        [
            {
                'equipment_id': equipment_two.id,
                'start_date': _future(72).isoformat(),
                'end_date': _future(96).isoformat(),
            }
        ],
        name='Камера 2',
    )
    assert second.status_code == 201, second.text

    html = await async_client.get(
        f"/api/v1/projects/{project['id']}/shipments/{first_id}/print"
    )
    assert html.status_code == 200, html.text
    assert html.headers['content-type'].startswith('text/html')
    text = html.text
    assert project['name'] in text
    assert 'Камера 1' in text
    assert 'Камера 2' not in text
    assert contact.name in text
    assert 'Print camera one' in text
    assert 'Print camera two' not in text
    assert 'Описание первой отгрузки' in text
    assert 'Заметки первой отгрузки' in text
    assert 'Даты оборудования' not in text

    # Old project print URLs are removed.
    assert (
        await async_client.get(f"/api/v1/projects/{project['id']}/print")
    ).status_code == 404
    assert (
        await async_client.get(f"/projects/{project['id']}/print")
    ).status_code == 404

    missing = await async_client.get(
        f"/api/v1/projects/{project['id']}/shipments/999999/print"
    )
    assert missing.status_code == 404
    assert missing.headers['content-type'].startswith('text/html')
    assert 'Ошибка печати' in missing.text

    # Print error for a deleted shipment is rendered as HTML as well.
    second_row = await db_session.get(Shipment, second.json()['id'])
    assert second_row is not None
    second_row.deleted_at = datetime.now(timezone.utc)
    await db_session.commit()
    deleted_print = await async_client.get(
        f"/api/v1/projects/{project['id']}/shipments/{second.json()['id']}/print"
    )
    assert deleted_print.status_code == 404
    assert deleted_print.headers['content-type'].startswith('text/html')
    assert 'Ошибка печати' in deleted_print.text


@pytest.mark.asyncio
async def test_print_uses_shipment_period_not_project_plan(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """Print shows the shipment period even when it differs from project plan."""
    base_time = (datetime.now(timezone.utc) + timedelta(days=10)).replace(
        hour=9, minute=0, second=0, microsecond=0
    )
    plan_start = base_time
    plan_end = base_time + timedelta(days=5)
    shipment_start = base_time + timedelta(days=2)
    shipment_end = base_time + timedelta(days=3)
    project_response = await async_client.post(
        '/api/v1/projects/',
        json={
            'name': f'Print period project {uuid4().hex[:8]}',
            'client_id': test_client.id,
            'start_date': plan_start.isoformat(),
            'end_date': plan_end.isoformat(),
        },
    )
    assert project_response.status_code == 201, project_response.text
    project = project_response.json()
    equipment = await _make_equipment(db_session, test_category, 'Period print camera')
    created = await _create_shipment(
        async_client,
        project['id'],
        [
            {
                'equipment_id': equipment.id,
                'start_date': shipment_start.isoformat(),
                'end_date': shipment_end.isoformat(),
            }
        ],
        start_date=shipment_start.isoformat(),
        end_date=shipment_end.isoformat(),
    )
    assert created.status_code == 201, created.text
    shipment_id = created.json()['id']
    html = await async_client.get(
        f"/api/v1/projects/{project['id']}/shipments/{shipment_id}/print"
    )
    assert html.status_code == 200, html.text

    def moscow_date(value: datetime) -> str:
        return (value + timedelta(hours=3)).strftime('%d.%m.%Y')

    assert moscow_date(shipment_start) in html.text
    assert moscow_date(shipment_end) in html.text
    assert moscow_date(plan_start) not in html.text
    assert moscow_date(plan_end) not in html.text


@pytest.mark.asyncio
async def test_print_shows_dates_column_when_position_differs(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """Date column appears when a position differs from shipment period."""
    project = await _create_empty_project(async_client, test_client.id)
    equipment_one = await _make_equipment(db_session, test_category, 'Dates camera one')
    equipment_two = await _make_equipment(db_session, test_category, 'Dates camera two')
    early_start, early_end = _future(24), _future(48)
    late_start, late_end = _future(36), _future(96)
    created = await _create_shipment(
        async_client,
        project['id'],
        [
            {
                'equipment_id': equipment_one.id,
                'start_date': early_start.isoformat(),
                'end_date': early_end.isoformat(),
            },
            {
                'equipment_id': equipment_two.id,
                'start_date': late_start.isoformat(),
                'end_date': late_end.isoformat(),
            },
        ],
    )
    assert created.status_code == 201, created.text
    shipment_id = created.json()['id']
    html = await async_client.get(
        f"/api/v1/projects/{project['id']}/shipments/{shipment_id}/print"
    )
    assert html.status_code == 200, html.text
    assert 'Даты оборудования' in html.text
    assert 'Dates camera one' in html.text
    assert 'Dates camera two' in html.text


@pytest.mark.asyncio
async def test_next_shipment_number_includes_deleted(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """Deleted shipment numbers are never reused."""
    project = await _create_empty_project(async_client, test_client.id)
    equipment = await _make_equipment(db_session, test_category, 'Number camera')
    first = await _create_shipment(
        async_client,
        project['id'],
        [
            {
                'equipment_id': equipment.id,
                'start_date': _future(24).isoformat(),
                'end_date': _future(48).isoformat(),
            }
        ],
    )
    assert first.status_code == 201, first.text
    deleted = Shipment(
        project_id=project['id'],
        number=5,
        name='Отгрузка №5',
        contact_client_id=test_client.id,
        start_date=_future(24),
        end_date=_future(48),
        status=ShipmentStatus.DRAFT,
        deleted_at=datetime.now(timezone.utc),
    )
    db_session.add(deleted)
    await db_session.commit()

    detail = await async_client.get(f"/api/v1/projects/{project['id']}")
    assert detail.status_code == 200, detail.text
    assert detail.json()['next_shipment_number'] == 6

    created = await _create_shipment(
        async_client,
        project['id'],
        [
            {
                'equipment_id': equipment.id,
                'start_date': _future(120).isoformat(),
                'end_date': _future(144).isoformat(),
            }
        ],
    )
    assert created.status_code == 201, created.text
    assert created.json()['number'] == 6
    assert created.json()['name'] == 'Отгрузка №6'
