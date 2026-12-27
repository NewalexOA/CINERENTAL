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
    BookingStatus,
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
    description: str | None = None,
    barcode: str | None = None,
) -> Equipment:
    equipment = Equipment(
        name=name,
        description=description,
        category_id=category.id,
        barcode=barcode or f'BC-{uuid4().hex[:12]}',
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
    """Defaults: number, name, contact, project period and BOOKED status."""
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
    assert data['status'] == 'BOOKED'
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
async def test_shipment_paginated_search_all_fields_case_insensitive_trim_and_scope(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """Search matches name, description, barcode and serial by substring."""
    project = await _create_empty_project(async_client, test_client.id, with_plan=False)
    name_equipment = await _make_equipment(
        db_session,
        test_category,
        'Уникальное Название Камеры',
        description='Прочее описание',
    )
    description_equipment = await _make_equipment(
        db_session,
        test_category,
        'Камера описания',
        description='Специальное Описание Для Поиска',
    )
    barcode_equipment = await _make_equipment(
        db_session,
        test_category,
        'Камера штрихкода',
        barcode='BC-UNIQUE-98765',
    )
    serial_equipment = await _make_equipment(
        db_session,
        test_category,
        'Камера серийника',
        serial_number='SN-UNIQUE-54321',
    )
    start, end = _future(24), _future(48)
    created = await _create_shipment(
        async_client,
        project['id'],
        [
            {
                'equipment_id': item.id,
                'start_date': start.isoformat(),
                'end_date': end.isoformat(),
            }
            for item in (
                name_equipment,
                description_equipment,
                barcode_equipment,
                serial_equipment,
            )
        ],
    )
    assert created.status_code == 201, created.text
    shipment_id = created.json()['id']
    base = (
        f"/api/v1/projects/{project['id']}/shipments/{shipment_id}"
        '/bookings/paginated'
    )

    async def search(params: dict[str, Any]) -> dict[str, Any]:
        response = await async_client.get(base, params=params)
        assert response.status_code == 200, response.text
        return dict(response.json())

    by_name = await search({'query': 'уникальное название'})
    assert by_name['total'] == 1
    assert by_name['items'][0]['equipment_id'] == name_equipment.id

    by_description = await search({'query': '  ОПИСАНИЕ ДЛЯ ПОИСКА  '})
    assert by_description['total'] == 1
    assert by_description['items'][0]['equipment_id'] == description_equipment.id
    assert (
        by_description['items'][0]['equipment_description']
        == 'Специальное Описание Для Поиска'
    )

    by_barcode = await search({'query': 'unique-987'})
    assert by_barcode['total'] == 1
    assert by_barcode['items'][0]['equipment_id'] == barcode_equipment.id

    by_serial = await search({'query': 'sn-unique-543'})
    assert by_serial['total'] == 1
    assert by_serial['items'][0]['equipment_id'] == serial_equipment.id

    # Query shorter than 3 characters after trimming is ignored.
    for short_query in ('  ', '', '  ка  ', 'zz', '  zz '):
        short_page = await search({'query': short_query})
        assert short_page['total'] == 4, short_query

    # A 3-character query after trimming is applied.
    no_match = await search({'query': 'zzz'})
    assert no_match['total'] == 0

    # Search is limited to the selected shipment of the project.
    other_equipment = await _make_equipment(
        db_session, test_category, 'Уникальное Название Другого'
    )
    other = await _create_shipment(
        async_client,
        project['id'],
        [
            {
                'equipment_id': other_equipment.id,
                'start_date': start.isoformat(),
                'end_date': end.isoformat(),
            }
        ],
    )
    assert other.status_code == 201, other.text
    scoped = await search({'query': 'уникальное название'})
    assert scoped['total'] == 1
    assert scoped['items'][0]['equipment_id'] == name_equipment.id


@pytest.mark.asyncio
async def test_shipment_paginated_search_pagination_completed_and_removed(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """Search paginates matching positions and respects visibility AD-14."""
    project = await _create_empty_project(async_client, test_client.id, with_plan=False)
    equipment = [
        await _make_equipment(db_session, test_category, f'Pagination Camera {index}')
        for index in range(5)
    ]
    other_equipment = await _make_equipment(
        db_session, test_category, 'Unrelated Stand'
    )
    start, end = _future(24), _future(48)
    created = await _create_shipment(
        async_client,
        project['id'],
        [
            {
                'equipment_id': item.id,
                'start_date': start.isoformat(),
                'end_date': end.isoformat(),
            }
            for item in [*equipment, other_equipment]
        ],
    )
    assert created.status_code == 201, created.text
    shipment_id = created.json()['id']
    base = (
        f"/api/v1/projects/{project['id']}/shipments/{shipment_id}"
        '/bookings/paginated'
    )
    booking_by_equipment = {
        booking['equipment_id']: booking for booking in created.json()['bookings']
    }

    async def fetch(**params: Any) -> dict[str, Any]:
        response = await async_client.get(base, params=params)
        assert response.status_code == 200, response.text
        return dict(response.json())

    first_page = await fetch(query='pagination camera', page=1, size=2)
    assert first_page['total'] == 5
    assert first_page['pages'] == 3
    assert len(first_page['items']) == 2

    second_page = await fetch(query='pagination camera', page=2, size=2)
    assert second_page['total'] == 5
    assert len(second_page['items']) == 2

    third_page = await fetch(query='pagination camera', page=3, size=2)
    assert third_page['total'] == 5
    assert len(third_page['items']) == 1

    seen_ids = {
        item['id']
        for page in (first_page, second_page, third_page)
        for item in page['items']
    }
    expected_ids = {booking_by_equipment[item.id]['id'] for item in equipment}
    assert seen_ids == expected_ids
    assert booking_by_equipment[other_equipment.id]['id'] not in seen_ids

    # Completed and closed positions stay in the shipment listing.
    completed_booking = await db_session.get(
        Booking, booking_by_equipment[equipment[0].id]['id']
    )
    cancelled_booking = await db_session.get(
        Booking, booking_by_equipment[equipment[1].id]['id']
    )
    assert completed_booking is not None and cancelled_booking is not None
    now = datetime.now(timezone.utc)
    completed_booking.booking_status = BookingStatus.COMPLETED
    completed_booking.deleted_at = now
    cancelled_booking.booking_status = BookingStatus.CANCELLED
    cancelled_booking.deleted_at = now
    await db_session.commit()

    with_completed = await fetch(query='pagination camera', page=1, size=10)
    assert with_completed['total'] == 5
    statuses = {item['id']: item['booking_status'] for item in with_completed['items']}
    assert statuses[booking_by_equipment[equipment[0].id]['id']] == 'COMPLETED'
    assert statuses[booking_by_equipment[equipment[1].id]['id']] == 'CANCELLED'

    # A position removed from the shipment is excluded from search results.
    removed_booking = await db_session.get(
        Booking, booking_by_equipment[equipment[2].id]['id']
    )
    assert removed_booking is not None
    removed_booking.removed_from_shipment_at = now
    await db_session.commit()

    after_removal = await fetch(query='pagination camera', page=1, size=10)
    assert after_removal['total'] == 4
    removed_id = booking_by_equipment[equipment[2].id]['id']
    assert removed_id not in {item['id'] for item in after_removal['items']}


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
    client_id = test_client.id
    project = await _create_empty_project(async_client, client_id)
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

    invalid_status = await async_client.patch(
        f"/api/v1/projects/{project['id']}/shipments/{shipment_id}",
        json={'status': 'UNKNOWN'},
    )
    assert invalid_status.status_code == 400

    null_status = await async_client.patch(
        f"/api/v1/projects/{project['id']}/shipments/{shipment_id}",
        json={'status': None},
    )
    assert null_status.status_code == 400

    null_contact = await async_client.patch(
        f"/api/v1/projects/{project['id']}/shipments/{shipment_id}",
        json={'contact_client_id': None},
    )
    assert null_contact.status_code == 400

    wrong_project = await _create_empty_project(async_client, client_id)
    mismatch = await async_client.patch(
        f"/api/v1/projects/{wrong_project['id']}/shipments/{shipment_id}",
        json={'name': 'Нет'},
    )
    assert mismatch.status_code == 404


async def _load_booking(db_session: AsyncSession, booking_id: int) -> Booking:
    result = await db_session.execute(
        select(Booking)
        .where(Booking.id == booking_id)
        .execution_options(populate_existing=True)
    )
    booking = result.scalar_one_or_none()
    assert booking is not None
    return booking


async def _load_bookings_for_shipment(
    db_session: AsyncSession, shipment_id: int
) -> list[Booking]:
    result = await db_session.execute(
        select(Booking)
        .where(Booking.shipment_id == shipment_id)
        .order_by(Booking.id)
        .execution_options(populate_existing=True)
    )
    return list(result.scalars().all())


@pytest.mark.asyncio
async def test_patch_shipment_contact_syncs_all_live_positions(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """Contact change updates the shipment and all its live positions."""
    project = await _create_empty_project(async_client, test_client.id, with_plan=False)
    equipment = [
        await _make_equipment(db_session, test_category, f'Contact camera {i}')
        for i in range(4)
    ]
    start, end = _future(24), _future(48)
    shipments_payload = [
        {
            'equipment_id': item.id,
            'start_date': start.isoformat(),
            'end_date': end.isoformat(),
        }
        for item in equipment
    ]
    created = await _create_shipment(async_client, project['id'], shipments_payload)
    assert created.status_code == 201, created.text
    shipment_id = created.json()['id']

    other_equipment = await _make_equipment(
        db_session, test_category, 'Other shipment camera'
    )
    other_shipment = await _create_shipment(
        async_client,
        project['id'],
        [
            {
                'equipment_id': other_equipment.id,
                'start_date': start.isoformat(),
                'end_date': end.isoformat(),
            }
        ],
    )
    assert other_shipment.status_code == 201, other_shipment.text
    other_shipment_id = other_shipment.json()['id']

    other_project = await _create_empty_project(
        async_client, test_client.id, with_plan=False
    )
    other_project_shipment = await _create_shipment(
        async_client,
        other_project['id'],
        [
            {
                'equipment_id': (
                    await _make_equipment(
                        db_session, test_category, 'Other project camera'
                    )
                ).id,
                'start_date': start.isoformat(),
                'end_date': end.isoformat(),
            }
        ],
    )
    assert other_project_shipment.status_code == 201, other_project_shipment.text

    rows = await _load_bookings_for_shipment(db_session, shipment_id)
    assert len(rows) == 4
    returned_booking, completed_booking, removed_booking, plain_booking = rows
    returned_id = returned_booking.id
    completed_id = completed_booking.id
    removed_id = removed_booking.id
    plain_id = plain_booking.id
    now = datetime.now(timezone.utc)
    returned_booking.actual_return_date = now
    completed_booking.booking_status = BookingStatus.COMPLETED
    completed_booking.deleted_at = now
    removed_booking.removed_from_shipment_at = now
    await db_session.commit()

    original_client_ids = {row.id: row.client_id for row in rows}
    new_contact = await _make_client(db_session, 'New shipment contact')

    patched = await async_client.patch(
        f"/api/v1/projects/{project['id']}/shipments/{shipment_id}",
        json={'contact_client_id': new_contact.id},
    )
    assert patched.status_code == 200, patched.text
    data = patched.json()
    assert data['contact_client_id'] == new_contact.id
    assert data['contact_client_name'] == new_contact.name

    for booking_id in (returned_id, completed_id, plain_id):
        booking = await _load_booking(db_session, booking_id)
        assert booking.contact_client_id == new_contact.id
        assert booking.client_id == original_client_ids[booking_id]

    removed_after = await _load_booking(db_session, removed_id)
    assert removed_after.contact_client_id == test_client.id

    other_shipment_positions = await _load_bookings_for_shipment(
        db_session, other_shipment_id
    )
    assert other_shipment_positions
    assert all(
        booking.contact_client_id == test_client.id
        for booking in other_shipment_positions
    )

    other_project_positions = await _load_bookings_for_shipment(
        db_session, other_project_shipment.json()['id']
    )
    assert other_project_positions
    assert all(
        booking.contact_client_id == test_client.id
        for booking in other_project_positions
    )

    project_detail = await async_client.get(f"/api/v1/projects/{project['id']}")
    assert project_detail.status_code == 200
    assert project_detail.json()['client_id'] == test_client.id

    # PATCH with the same contact still synchronizes every live position.
    stale = await _load_booking(db_session, plain_id)
    stale.contact_client_id = test_client.id
    await db_session.commit()

    resynced = await async_client.patch(
        f"/api/v1/projects/{project['id']}/shipments/{shipment_id}",
        json={'contact_client_id': new_contact.id},
    )
    assert resynced.status_code == 200, resynced.text
    assert resynced.json()['contact_client_id'] == new_contact.id
    plain_after = await _load_booking(db_session, plain_id)
    assert plain_after.contact_client_id == new_contact.id

    removed_still = await _load_booking(db_session, removed_id)
    assert removed_still.contact_client_id == test_client.id


@pytest.mark.asyncio
async def test_patch_shipment_rejects_invalid_contact_without_changes(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """Deleted or missing contact is 400 and rolls back the whole PATCH."""
    client_id = test_client.id
    project = await _create_empty_project(async_client, client_id)
    equipment = await _make_equipment(db_session, test_category, 'Bad contact cam')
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
    assert created.status_code == 201, created.text
    shipment_id = created.json()['id']
    booking_id = created.json()['bookings'][0]['id']

    deleted_client = await _make_client(db_session, 'Deleted patch contact')
    deleted_client.deleted_at = datetime.now(timezone.utc)
    await db_session.commit()

    for contact_id in (deleted_client.id, 999999):
        response = await async_client.patch(
            f"/api/v1/projects/{project['id']}/shipments/{shipment_id}",
            json={'contact_client_id': contact_id, 'status': 'CANCELLED'},
        )
        assert response.status_code == 400, response.text

    detail = await async_client.get(
        f"/api/v1/projects/{project['id']}/shipments/{shipment_id}"
    )
    assert detail.status_code == 200, detail.text
    data = detail.json()
    assert data['contact_client_id'] == client_id
    assert data['status'] == 'BOOKED'
    booking = await _load_booking(db_session, booking_id)
    assert booking.contact_client_id == client_id


@pytest.mark.asyncio
async def test_patch_shipment_status_cascades_only_to_its_positions(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """PATCH recalculates COMPLETED and cascades only to this shipment."""
    project = await _create_empty_project(async_client, test_client.id, with_plan=False)
    equipment = [
        await _make_equipment(db_session, test_category, f'Status camera {i}')
        for i in range(5)
    ]
    start, end = _future(24), _future(48)
    created = await _create_shipment(
        async_client,
        project['id'],
        [
            {
                'equipment_id': item.id,
                'start_date': start.isoformat(),
                'end_date': end.isoformat(),
            }
            for item in equipment
        ],
    )
    assert created.status_code == 201, created.text
    shipment_id = created.json()['id']

    other_equipment = await _make_equipment(
        db_session, test_category, 'Other status camera'
    )
    other_shipment = await _create_shipment(
        async_client,
        project['id'],
        [
            {
                'equipment_id': other_equipment.id,
                'start_date': start.isoformat(),
                'end_date': end.isoformat(),
            }
        ],
    )
    assert other_shipment.status_code == 201, other_shipment.text
    other_booking_id = other_shipment.json()['bookings'][0]['id']

    rows = await _load_bookings_for_shipment(db_session, shipment_id)
    assert len(rows) == 5
    (
        active_booking,
        returned_booking,
        completed_booking,
        cancelled_booking,
        removed_booking,
    ) = rows
    active_id = active_booking.id
    returned_id = returned_booking.id
    completed_id = completed_booking.id
    cancelled_id = cancelled_booking.id
    removed_id = removed_booking.id
    now = datetime.now(timezone.utc)
    # All live positions are closed: active and returned are returned while
    # still in a non-final status, so the next PATCH completes and cascades.
    active_booking.actual_return_date = now
    returned_booking.actual_return_date = now
    completed_booking.booking_status = BookingStatus.COMPLETED
    cancelled_booking.booking_status = BookingStatus.CANCELLED
    removed_booking.removed_from_shipment_at = now
    await db_session.commit()

    equipment_ids = [item.id for item in equipment]

    async def load_equipment_statuses() -> dict[int, EquipmentStatus]:
        result = await db_session.execute(
            select(Equipment)
            .where(Equipment.id.in_(equipment_ids))
            .execution_options(populate_existing=True)
        )
        return {item.id: item.status for item in result.scalars().all()}

    before_equipment = await load_equipment_statuses()

    completed = await async_client.patch(
        f"/api/v1/projects/{project['id']}/shipments/{shipment_id}",
        json={'notes': 'status recalculation'},
    )
    assert completed.status_code == 200, completed.text
    assert completed.json()['status'] == 'COMPLETED'

    active_after = await _load_booking(db_session, active_id)
    assert active_after.booking_status == BookingStatus.COMPLETED
    assert active_after.deleted_at is not None
    assert active_after.removed_from_shipment_at is None

    returned_after = await _load_booking(db_session, returned_id)
    assert returned_after.booking_status == BookingStatus.COMPLETED
    assert returned_after.deleted_at is not None
    assert returned_after.actual_return_date is not None
    assert returned_after.actual_return_date == now

    completed_after = await _load_booking(db_session, completed_id)
    assert completed_after.booking_status == BookingStatus.COMPLETED
    assert completed_after.deleted_at is not None

    cancelled_after = await _load_booking(db_session, cancelled_id)
    assert cancelled_after.booking_status == BookingStatus.CANCELLED
    assert cancelled_after.deleted_at is not None

    removed_after = await _load_booking(db_session, removed_id)
    assert removed_after.booking_status == BookingStatus.ACTIVE
    assert removed_after.deleted_at is None
    assert removed_after.removed_from_shipment_at is not None

    other_after = await _load_booking(db_session, other_booking_id)
    assert other_after.booking_status == BookingStatus.ACTIVE
    assert other_after.deleted_at is None

    after_equipment = await load_equipment_statuses()
    assert after_equipment == before_equipment

    first_deleted_at = {
        booking_id: (await _load_booking(db_session, booking_id)).deleted_at
        for booking_id in (active_id, returned_id, completed_id, cancelled_id)
    }
    repeat = await async_client.patch(
        f"/api/v1/projects/{project['id']}/shipments/{shipment_id}",
        json={'notes': 'repeat recalculation'},
    )
    assert repeat.status_code == 200, repeat.text
    assert repeat.json()['status'] == 'COMPLETED'
    for booking_id, deleted_at in first_deleted_at.items():
        assert (await _load_booking(db_session, booking_id)).deleted_at == deleted_at

    # Manual status transitions other than CANCELLED are rejected and do not
    # touch positions.
    for rejected_status in ('BOOKED', 'ACTIVE', 'OVERDUE', 'COMPLETED'):
        rejected = await async_client.patch(
            f"/api/v1/projects/{project['id']}/shipments/{shipment_id}",
            json={'status': rejected_status},
        )
        assert rejected.status_code == 400, rejected.text
    for booking_id in (active_id, returned_id, completed_id):
        booking = await _load_booking(db_session, booking_id)
        assert booking.booking_status == BookingStatus.COMPLETED
        assert booking.deleted_at is not None
    still_cancelled = await _load_booking(db_session, cancelled_id)
    assert still_cancelled.booking_status == BookingStatus.CANCELLED
    assert still_cancelled.deleted_at is not None

    # CANCELLED uses the same cascade on its own shipment only.
    await db_session.refresh(test_category)
    cancelled_shipment = await _create_shipment(
        async_client,
        project['id'],
        [
            {
                'equipment_id': (
                    await _make_equipment(
                        db_session, test_category, 'Cancel cascade camera'
                    )
                ).id,
                'start_date': start.isoformat(),
                'end_date': end.isoformat(),
            }
        ],
    )
    assert cancelled_shipment.status_code == 201, cancelled_shipment.text
    cancel_shipment_id = cancelled_shipment.json()['id']
    cancel_booking_id = cancelled_shipment.json()['bookings'][0]['id']

    cancelled = await async_client.patch(
        f"/api/v1/projects/{project['id']}/shipments/{cancel_shipment_id}",
        json={'status': 'CANCELLED'},
    )
    assert cancelled.status_code == 200, cancelled.text
    assert cancelled.json()['status'] == 'CANCELLED'
    cancel_booking = await _load_booking(db_session, cancel_booking_id)
    assert cancel_booking.booking_status == BookingStatus.COMPLETED
    assert cancel_booking.deleted_at is not None
    other_still = await _load_booking(db_session, other_booking_id)
    assert other_still.booking_status == BookingStatus.ACTIVE
    assert other_still.deleted_at is None


@pytest.mark.asyncio
async def test_patch_shipment_contact_and_status_in_one_request(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """PATCH applies contact sync and the CANCELLED cascade in one request."""
    client_id = test_client.id
    project = await _create_empty_project(async_client, client_id, with_plan=False)
    equipment = await _make_equipment(db_session, test_category, 'Combined camera')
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
    assert created.status_code == 201, created.text
    shipment_id = created.json()['id']
    booking_id = created.json()['bookings'][0]['id']
    new_contact = await _make_client(db_session, 'Combined contact')
    new_contact_id = new_contact.id

    response = await async_client.patch(
        f"/api/v1/projects/{project['id']}/shipments/{shipment_id}",
        json={'contact_client_id': new_contact_id, 'status': 'CANCELLED'},
    )
    assert response.status_code == 200, response.text
    data = response.json()
    assert data['contact_client_id'] == new_contact_id
    assert data['contact_client_name'] == 'Combined contact'
    assert data['status'] == 'CANCELLED'
    assert data['bookings'][0]['contact_client_id'] == new_contact_id
    assert data['bookings'][0]['booking_status'] == 'COMPLETED'

    booking = await _load_booking(db_session, booking_id)
    assert booking.contact_client_id == new_contact_id
    assert booking.booking_status == BookingStatus.COMPLETED
    assert booking.deleted_at is not None
    assert booking.client_id == client_id
    project_detail = await async_client.get(f"/api/v1/projects/{project['id']}")
    assert project_detail.status_code == 200
    assert project_detail.json()['client_id'] == client_id


@pytest.mark.asyncio
async def test_patch_shipment_dates_recalculate_status_to_active(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """Moving the period to the current time recomputes BOOKED -> ACTIVE."""
    client_id = test_client.id
    project = await _create_empty_project(async_client, client_id, with_plan=False)
    equipment = await _make_equipment(db_session, test_category, 'Active status camera')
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
    assert created.status_code == 201, created.text
    shipment_id = created.json()['id']
    booking_id = created.json()['bookings'][0]['id']
    assert created.json()['status'] == 'BOOKED'

    now = datetime.now(timezone.utc)
    active_start = (now - timedelta(hours=2)).replace(microsecond=0)
    active_end = (now + timedelta(hours=30)).replace(microsecond=0)
    response = await async_client.patch(
        f"/api/v1/projects/{project['id']}/shipments/{shipment_id}",
        json={
            'start_date': active_start.isoformat(),
            'end_date': active_end.isoformat(),
        },
    )
    assert response.status_code == 200, response.text
    data = response.json()
    assert data['status'] == 'ACTIVE'
    assert data['contact_client_id'] == client_id
    assert data['bookings'][0]['booking_status'] == 'ACTIVE'
    assert _parse(data['start_date']) == active_start
    assert _parse(data['end_date']) == active_end

    booking = await _load_booking(db_session, booking_id)
    assert booking.booking_status == BookingStatus.ACTIVE
    assert booking.deleted_at is None
    assert booking.actual_return_date is None
    assert booking.contact_client_id == client_id
    assert booking.start_date == active_start
    assert booking.end_date == active_end

    shipment_detail = await async_client.get(
        f"/api/v1/projects/{project['id']}/shipments/{shipment_id}"
    )
    assert shipment_detail.status_code == 200
    assert shipment_detail.json()['status'] == 'ACTIVE'


@pytest.mark.asyncio
async def test_patch_contact_rolls_back_when_status_is_invalid(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """Bulk contact update rolls back when the same PATCH has an invalid status."""
    client_id = test_client.id
    project = await _create_empty_project(async_client, client_id, with_plan=False)
    equipment = [
        await _make_equipment(db_session, test_category, f'Rollback camera {i}')
        for i in range(2)
    ]
    equipment_ids = [item.id for item in equipment]
    start, end = _future(24), _future(48)
    created = await _create_shipment(
        async_client,
        project['id'],
        [
            {
                'equipment_id': equipment_id,
                'start_date': start.isoformat(),
                'end_date': end.isoformat(),
            }
            for equipment_id in equipment_ids
        ],
    )
    assert created.status_code == 201, created.text
    shipment_id = created.json()['id']
    booking_ids = [item['id'] for item in created.json()['bookings']]
    new_contact = await _make_client(db_session, 'Rollback contact')
    new_contact_id = new_contact.id

    for payload in (
        {'contact_client_id': new_contact_id, 'status': None},
        {'contact_client_id': new_contact_id, 'status': 'UNKNOWN'},
    ):
        response = await async_client.patch(
            f"/api/v1/projects/{project['id']}/shipments/{shipment_id}",
            json=payload,
        )
        assert response.status_code == 400, (payload, response.text)

        detail = await async_client.get(
            f"/api/v1/projects/{project['id']}/shipments/{shipment_id}"
        )
        assert detail.status_code == 200, detail.text
        assert detail.json()['contact_client_id'] == client_id
        assert detail.json()['status'] == 'BOOKED'
        for booking_id in booking_ids:
            booking = await _load_booking(db_session, booking_id)
            assert booking.contact_client_id == client_id

    valid = await async_client.patch(
        f"/api/v1/projects/{project['id']}/shipments/{shipment_id}",
        json={'contact_client_id': new_contact_id},
    )
    assert valid.status_code == 200, valid.text
    assert valid.json()['contact_client_id'] == new_contact_id
    for booking_id in booking_ids:
        assert (
            await _load_booking(db_session, booking_id)
        ).contact_client_id == new_contact_id


@pytest.mark.asyncio
async def test_patch_shipment_status_cascades_pending_confirmed_overdue(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """Cascade completes non-final statuses and leaves project/shipment context."""
    client_id = test_client.id
    project = await _create_empty_project(async_client, client_id, with_plan=False)
    project_patch = await async_client.patch(
        f"/api/v1/projects/{project['id']}", json={'status': 'ACTIVE'}
    )
    assert project_patch.status_code == 200, project_patch.text
    assert project_patch.json()['status'] == 'ACTIVE'

    equipment = [
        await _make_equipment(db_session, test_category, f'Cascade status camera {i}')
        for i in range(3)
    ]
    equipment_ids = [item.id for item in equipment]
    start, end = _future(24), _future(48)
    created = await _create_shipment(
        async_client,
        project['id'],
        [
            {
                'equipment_id': equipment_id,
                'start_date': start.isoformat(),
                'end_date': end.isoformat(),
            }
            for equipment_id in equipment_ids
        ],
    )
    assert created.status_code == 201, created.text
    shipment_id = created.json()['id']

    other_contact = await _make_client(db_session, 'Other shipment contact')
    other_contact_id = other_contact.id
    other_equipment = await _make_equipment(
        db_session, test_category, 'Untouched cascade camera'
    )
    other_shipment = await _create_shipment(
        async_client,
        project['id'],
        [
            {
                'equipment_id': other_equipment.id,
                'start_date': start.isoformat(),
                'end_date': end.isoformat(),
            }
        ],
        contact_client_id=other_contact_id,
    )
    assert other_shipment.status_code == 201, other_shipment.text
    other_shipment_id = other_shipment.json()['id']
    other_booking_id = other_shipment.json()['bookings'][0]['id']

    rows = await _load_bookings_for_shipment(db_session, shipment_id)
    assert len(rows) == 3
    booking_ids = [row.id for row in rows]
    for row, new_booking_status in zip(
        rows,
        (BookingStatus.PENDING, BookingStatus.CONFIRMED, BookingStatus.OVERDUE),
    ):
        row.booking_status = new_booking_status
    await db_session.commit()

    response = await async_client.patch(
        f"/api/v1/projects/{project['id']}/shipments/{shipment_id}",
        json={'status': 'CANCELLED'},
    )
    assert response.status_code == 200, response.text
    data = response.json()
    assert data['status'] == 'CANCELLED'
    assert data['contact_client_id'] == client_id

    for booking_id in booking_ids:
        booking = await _load_booking(db_session, booking_id)
        assert booking.booking_status == BookingStatus.COMPLETED
        assert booking.deleted_at is not None
        assert booking.contact_client_id == client_id
        assert booking.client_id == client_id

    other_booking = await _load_booking(db_session, other_booking_id)
    assert other_booking.booking_status == BookingStatus.ACTIVE
    assert other_booking.deleted_at is None
    assert other_booking.contact_client_id == other_contact_id
    other_detail = await async_client.get(
        f"/api/v1/projects/{project['id']}/shipments/{other_shipment_id}"
    )
    assert other_detail.status_code == 200, other_detail.text
    assert other_detail.json()['status'] == 'BOOKED'
    assert other_detail.json()['contact_client_id'] == other_contact_id

    project_detail = await async_client.get(f"/api/v1/projects/{project['id']}")
    assert project_detail.status_code == 200
    payload = project_detail.json()
    assert payload['status'] == 'ACTIVE'
    assert payload['client_id'] == client_id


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
    # Print assets stay on the current origin so the page renders correctly
    # when opened through the frontend proxy rather than the API host.
    assert 'href="/static/css/print.css"' in text
    assert 'src="/static/img/logo.png"' in text
    assert 'src="/static/js/modules/print.js"' in text
    assert 'http://testserver/static' not in text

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
        status=ShipmentStatus.BOOKED,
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


@pytest.mark.asyncio
async def test_shipment_paginated_exposes_actual_return_date_after_acceptance(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """Paginated shipment positions carry actual_return_date through accept/revert."""
    project = await _create_empty_project(async_client, test_client.id, with_plan=False)
    equipment = await _make_equipment(db_session, test_category, 'Return date camera')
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
    assert created.status_code == 201, created.text
    shipment_id = created.json()['id']
    booking_id = created.json()['bookings'][0]['id']
    url = f"/api/v1/projects/{project['id']}/shipments/{shipment_id}/bookings/paginated"

    before = await async_client.get(url)
    assert before.status_code == 200, before.text
    before_item = before.json()['items'][0]
    assert before_item['booking_status'] == 'ACTIVE'
    assert before_item['actual_return_date'] is None

    acceptance_date = datetime(2026, 12, 27, 0, 0, tzinfo=timezone.utc)
    accepted = await async_client.post(
        f"/api/v1/projects/{project['id']}/shipments/{shipment_id}/acceptance",
        json={
            'acceptance_date': acceptance_date.isoformat(),
            'accepted_booking_ids': [booking_id],
            'reverted_booking_ids': [],
        },
    )
    assert accepted.status_code == 200, accepted.text

    returned = await async_client.get(url)
    assert returned.status_code == 200, returned.text
    returned_item = returned.json()['items'][0]
    assert returned_item['booking_status'] == 'COMPLETED'
    assert (
        datetime.fromisoformat(returned_item['actual_return_date']) == acceptance_date
    )

    reverted = await async_client.post(
        f"/api/v1/projects/{project['id']}/shipments/{shipment_id}/acceptance",
        json={
            'acceptance_date': acceptance_date.isoformat(),
            'accepted_booking_ids': [],
            'reverted_booking_ids': [booking_id],
        },
    )
    assert reverted.status_code == 200, reverted.text

    after_revert = await async_client.get(url)
    assert after_revert.status_code == 200, after_revert.text
    reverted_item = after_revert.json()['items'][0]
    assert reverted_item['booking_status'] == 'ACTIVE'
    assert reverted_item['actual_return_date'] is None


@pytest.mark.asyncio
async def test_paginated_shipment_positions_use_print_order(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """Pagination preserves the print form ordering across pages."""
    suffix = uuid4().hex[:8]
    root_a = Category(name=f'Order root A {suffix}', description='root A')
    root_b = Category(name=f'Order root B {suffix}', description='root B')
    db_session.add_all([root_a, root_b])
    await db_session.commit()
    await db_session.refresh(root_a)
    await db_session.refresh(root_b)
    child_a1 = Category(
        name=f'Order child A1 {suffix}', description='child A1', parent_id=root_a.id
    )
    child_a2 = Category(
        name=f'Order child A2 {suffix}', description='child A2', parent_id=root_a.id
    )
    db_session.add_all([child_a1, child_a2])
    await db_session.commit()
    await db_session.refresh(child_a1)
    await db_session.refresh(child_a2)

    no_serial = await _make_equipment(db_session, child_a1, 'Zeta no serial')
    no_serial.serial_number = None
    serial_9 = await _make_equipment(
        db_session, child_a1, 'Beta serial 9', serial_number='SER-9'
    )
    serial_3 = await _make_equipment(
        db_session, child_a1, 'Gamma serial 3', serial_number='SER-3'
    )
    serial_2 = await _make_equipment(
        db_session, child_a2, 'Delta serial 2', serial_number='SER-2'
    )
    name_beta = await _make_equipment(
        db_session, root_b, 'Beta tie', serial_number='SER-5'
    )
    name_alpha = await _make_equipment(
        db_session, root_b, 'Alpha tie', serial_number='SER-5'
    )
    serial_1 = await _make_equipment(
        db_session, root_b, 'Epsilon serial 1', serial_number='SER-1'
    )
    await db_session.commit()

    equipments = [
        no_serial,
        serial_9,
        serial_3,
        serial_2,
        name_beta,
        name_alpha,
        serial_1,
    ]
    project = await _create_empty_project(async_client, test_client.id, with_plan=False)
    start, end = _future(24), _future(48)
    created = await _create_shipment(
        async_client,
        project['id'],
        [
            {
                'equipment_id': equipment.id,
                'start_date': start.isoformat(),
                'end_date': end.isoformat(),
            }
            for equipment in equipments
        ],
        start_date=start.isoformat(),
        end_date=end.isoformat(),
    )
    assert created.status_code == 201, created.text
    shipment_id = created.json()['id']
    url = (
        f"/api/v1/projects/{project['id']}/shipments/{shipment_id}"
        '/bookings/paginated'
    )

    ordered_ids: list[int] = []
    for page_number in (1, 2, 3, 4):
        page = await async_client.get(url, params={'page': page_number, 'size': 2})
        assert page.status_code == 200, page.text
        payload = page.json()
        assert payload['pages'] == 4
        ordered_ids.extend(item['equipment_id'] for item in payload['items'])

    expected = [
        no_serial.id,
        serial_9.id,
        serial_3.id,
        serial_2.id,
        name_alpha.id,
        name_beta.id,
        serial_1.id,
    ]
    assert ordered_ids == expected

    printed = await async_client.get(
        f"/api/v1/projects/{project['id']}/shipments/{shipment_id}/print"
    )
    assert printed.status_code == 200, printed.text
    html = printed.text
    positions = [
        html.index(equipment.name)
        for equipment in [
            no_serial,
            serial_9,
            serial_3,
            serial_2,
            name_alpha,
            name_beta,
            serial_1,
        ]
    ]
    assert positions == sorted(positions)


@pytest.mark.asyncio
async def test_paginated_positions_keep_print_order_for_orphaned_child_category(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
) -> None:
    """A live category with a soft-deleted parent keeps its print-form path."""
    suffix = uuid4().hex[:8]
    live_root = Category(name=f'Orphan root {suffix}', description='live root')
    db_session.add(live_root)
    await db_session.commit()
    await db_session.refresh(live_root)

    deleted_parent = Category(
        name=f'Orphan deleted parent {suffix}', description='deleted parent'
    )
    db_session.add(deleted_parent)
    await db_session.commit()
    await db_session.refresh(deleted_parent)
    orphan_child = Category(
        name=f'Orphan child {suffix}',
        description='live child',
        parent_id=deleted_parent.id,
    )
    db_session.add(orphan_child)
    await db_session.commit()
    await db_session.refresh(orphan_child)
    deleted_parent.deleted_at = datetime.now(timezone.utc)
    await db_session.commit()

    root_equipment = await _make_equipment(db_session, live_root, 'Alpha root item')
    orphan_equipment = await _make_equipment(
        db_session, orphan_child, 'Zeta orphan item'
    )
    root_equipment.serial_number = None
    orphan_equipment.serial_number = None
    await db_session.commit()

    project = await _create_empty_project(async_client, test_client.id, with_plan=False)
    start, end = _future(24), _future(48)
    created = await _create_shipment(
        async_client,
        project['id'],
        [
            {
                'equipment_id': orphan_equipment.id,
                'start_date': start.isoformat(),
                'end_date': end.isoformat(),
            },
            {
                'equipment_id': root_equipment.id,
                'start_date': start.isoformat(),
                'end_date': end.isoformat(),
            },
        ],
        start_date=start.isoformat(),
        end_date=end.isoformat(),
    )
    assert created.status_code == 201, created.text
    shipment_id = created.json()['id']

    paginated = await async_client.get(
        f"/api/v1/projects/{project['id']}/shipments/{shipment_id}"
        '/bookings/paginated',
        params={'page': 1, 'size': 10},
    )
    assert paginated.status_code == 200, paginated.text
    ordered_ids = [item['equipment_id'] for item in paginated.json()['items']]
    assert ordered_ids == [root_equipment.id, orphan_equipment.id]

    printed = await async_client.get(
        f"/api/v1/projects/{project['id']}/shipments/{shipment_id}/print"
    )
    assert printed.status_code == 200, printed.text
    html = printed.text
    assert html.index(root_equipment.name) < html.index(orphan_equipment.name)
