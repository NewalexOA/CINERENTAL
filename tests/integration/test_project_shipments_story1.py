"""Integration tests for story 1: shipments data model and project creation."""

from datetime import datetime, timedelta, timezone
from uuid import uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from backend.models import (
    Category,
    Client,
    Equipment,
    EquipmentStatus,
    Project,
    Shipment,
)


def _parse(value: str) -> datetime:
    return datetime.fromisoformat(value.replace('Z', '+00:00'))


def _future(hours: int) -> datetime:
    return (datetime.now(timezone.utc) + timedelta(days=1)).replace(
        microsecond=0
    ) + timedelta(hours=hours)


@pytest.mark.asyncio
async def test_create_empty_project_without_dates(
    async_client: AsyncClient,
    test_client: Client,
) -> None:
    """A project can be saved with only a name and main client."""
    name = f'Empty project {uuid4().hex[:8]}'
    response = await async_client.post(
        '/api/v1/projects/',
        json={'name': name, 'client_id': test_client.id},
    )
    assert response.status_code == 201, response.text
    data = response.json()
    assert data['start_date'] is None
    assert data['end_date'] is None

    detail = await async_client.get(f"/api/v1/projects/{data['id']}")
    assert detail.status_code == 200, detail.text
    body = detail.json()
    assert body['start_date'] is None
    assert body['end_date'] is None
    assert body['shipments'] == []
    assert body['bookings'] == []
    assert body['next_shipment_number'] == 1

    # Project-level print routes were removed in story 2.
    api_print = await async_client.get(f"/api/v1/projects/{data['id']}/print")
    assert api_print.status_code == 404
    html_print = await async_client.get(f"/projects/{data['id']}/print")
    assert html_print.status_code == 404


@pytest.mark.asyncio
async def test_create_project_with_bookings_creates_first_shipment(
    async_client: AsyncClient,
    test_client: Client,
    test_equipment: Equipment,
) -> None:
    """POST /projects/ atomically creates the project, «Отгрузка №1» and bookings."""
    plan_start = _future(0)
    plan_end = _future(120)
    item_start = _future(24)
    item_end = _future(72)
    name = f'Project with equipment {uuid4().hex[:8]}'

    response = await async_client.post(
        '/api/v1/projects/',
        json={
            'name': name,
            'client_id': test_client.id,
            'start_date': plan_start.isoformat(),
            'end_date': plan_end.isoformat(),
            'bookings': [
                {
                    'equipment_id': test_equipment.id,
                    'start_date': item_start.isoformat(),
                    'end_date': item_end.isoformat(),
                    'quantity': 1,
                }
            ],
        },
    )
    assert response.status_code == 201, response.text
    project_id = response.json()['id']

    detail = await async_client.get(f'/api/v1/projects/{project_id}')
    assert detail.status_code == 200, detail.text
    data = detail.json()

    assert len(data['shipments']) == 1
    shipment = data['shipments'][0]
    assert shipment['number'] == 1
    assert shipment['name'] == 'Отгрузка №1'
    assert shipment['status'] == 'BOOKED'
    assert shipment['contact_client_id'] == test_client.id
    assert shipment['contact_client_name'] == test_client.name
    assert _parse(shipment['start_date']) == _parse(data['start_date'])
    assert _parse(shipment['end_date']) == _parse(data['end_date'])

    assert len(data['bookings']) == 1
    booking = data['bookings'][0]
    assert booking['project_id'] == project_id
    assert booking['shipment_id'] == shipment['id']
    assert booking['contact_client_id'] == test_client.id
    assert _parse(booking['start_date']) == item_start
    assert _parse(booking['end_date']) == item_end


@pytest.mark.asyncio
async def test_create_project_without_plan_uses_position_min_max(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_equipment: Equipment,
    test_category: Category,
) -> None:
    """Without planned dates the shipment period is MIN(start)/MAX(end)."""
    equipment2 = Equipment(
        name='Second equipment',
        category_id=test_category.id,
        barcode='98765432101',
        serial_number='SN-SECOND',
        replacement_cost=1000,
        status=EquipmentStatus.AVAILABLE,
    )
    db_session.add(equipment2)
    await db_session.commit()

    early_start = _future(24)
    early_end = _future(48)
    late_start = _future(36)
    late_end = _future(96)
    response = await async_client.post(
        '/api/v1/projects/',
        json={
            'name': f'No plan project {uuid4().hex[:8]}',
            'client_id': test_client.id,
            'bookings': [
                {
                    'equipment_id': test_equipment.id,
                    'start_date': early_start.isoformat(),
                    'end_date': early_end.isoformat(),
                },
                {
                    'equipment_id': equipment2.id,
                    'start_date': late_start.isoformat(),
                    'end_date': late_end.isoformat(),
                },
            ],
        },
    )
    assert response.status_code == 201, response.text
    project_id = response.json()['id']

    data = (await async_client.get(f'/api/v1/projects/{project_id}')).json()
    assert data['start_date'] is None
    assert data['end_date'] is None
    assert len(data['shipments']) == 1
    shipment = data['shipments'][0]
    assert _parse(shipment['start_date']) == early_start
    assert _parse(shipment['end_date']) == late_end

    by_equipment = {b['equipment_id']: b for b in data['bookings']}
    assert _parse(by_equipment[test_equipment.id]['start_date']) == early_start
    assert _parse(by_equipment[test_equipment.id]['end_date']) == early_end
    assert _parse(by_equipment[equipment2.id]['start_date']) == late_start
    assert _parse(by_equipment[equipment2.id]['end_date']) == late_end


@pytest.mark.asyncio
async def test_project_creation_rolls_back_on_position_error(
    async_client: AsyncClient,
    test_client: Client,
    test_equipment: Equipment,
    test_project: Project,
    test_shipment: Shipment,
) -> None:
    """A conflicting position removes project, shipment and bookings."""
    client_id = test_client.id
    equipment_id = test_equipment.id
    project_id = test_project.id
    shipment_id = test_shipment.id
    start = _future(24)
    end = _future(48)
    existing = await async_client.post(
        '/api/v1/bookings/',
        json={
            'project_id': project_id,
            'shipment_id': shipment_id,
            'equipment_id': equipment_id,
            'start_date': start.isoformat(),
            'end_date': end.isoformat(),
            'total_amount': 0,
        },
    )
    assert existing.status_code == 201, existing.text
    bookings_before = (
        await async_client.get(
            '/api/v1/bookings/', params={'equipment_id': equipment_id}
        )
    ).json()['total']

    name = f'Conflict project {uuid4().hex[:8]}'
    response = await async_client.post(
        '/api/v1/projects/',
        json={
            'name': name,
            'client_id': client_id,
            'bookings': [
                {
                    'equipment_id': equipment_id,
                    'start_date': start.isoformat(),
                    'end_date': end.isoformat(),
                }
            ],
        },
    )
    assert response.status_code == 409, response.text

    projects = (
        await async_client.get('/api/v1/projects/', params={'query': name})
    ).json()
    assert projects == []
    bookings_after = (
        await async_client.get(
            '/api/v1/bookings/', params={'equipment_id': equipment_id}
        )
    ).json()['total']
    assert bookings_after == bookings_before


@pytest.mark.asyncio
async def test_project_creation_rolls_back_on_unknown_equipment(
    async_client: AsyncClient,
    test_client: Client,
) -> None:
    """Unknown equipment returns 404 and leaves no project."""
    start = _future(24)
    name = f'Unknown equipment project {uuid4().hex[:8]}'
    response = await async_client.post(
        '/api/v1/projects/',
        json={
            'name': name,
            'client_id': test_client.id,
            'start_date': start.isoformat(),
            'end_date': _future(48).isoformat(),
            'bookings': [
                {
                    'equipment_id': 999999,
                    'start_date': start.isoformat(),
                    'end_date': _future(48).isoformat(),
                }
            ],
        },
    )
    assert response.status_code == 404, response.text
    projects = (
        await async_client.get('/api/v1/projects/', params={'query': name})
    ).json()
    assert projects == []


@pytest.mark.asyncio
async def test_project_planned_dates_validation_and_clearing(
    async_client: AsyncClient,
    test_client: Client,
) -> None:
    """One date is 400; end<=start is 400; PATCH pair null clears dates."""
    client_id = test_client.id
    start = _future(24)
    end = _future(48)

    one_date = await async_client.post(
        '/api/v1/projects/',
        json={
            'name': f'One date {uuid4().hex[:8]}',
            'client_id': client_id,
            'start_date': start.isoformat(),
        },
    )
    assert one_date.status_code == 400

    end_before_start = await async_client.post(
        '/api/v1/projects/',
        json={
            'name': f'Bad dates {uuid4().hex[:8]}',
            'client_id': client_id,
            'start_date': end.isoformat(),
            'end_date': start.isoformat(),
        },
    )
    assert end_before_start.status_code == 400

    equal_dates = await async_client.post(
        '/api/v1/projects/',
        json={
            'name': f'Equal dates {uuid4().hex[:8]}',
            'client_id': client_id,
            'start_date': start.isoformat(),
            'end_date': start.isoformat(),
        },
    )
    assert equal_dates.status_code == 400

    created = await async_client.post(
        '/api/v1/projects/',
        json={
            'name': f'Clearable {uuid4().hex[:8]}',
            'client_id': client_id,
            'start_date': start.isoformat(),
            'end_date': end.isoformat(),
        },
    )
    assert created.status_code == 201, created.text
    project_id = created.json()['id']

    one_null = await async_client.patch(
        f'/api/v1/projects/{project_id}',
        json={'start_date': None, 'end_date': end.isoformat()},
    )
    assert one_null.status_code == 400

    cleared = await async_client.patch(
        f'/api/v1/projects/{project_id}',
        json={'start_date': None, 'end_date': None},
    )
    assert cleared.status_code == 200, cleared.text
    assert cleared.json()['start_date'] is None
    assert cleared.json()['end_date'] is None


@pytest.mark.asyncio
async def test_old_attach_and_detach_routes_are_gone(
    async_client: AsyncClient,
    test_project: Project,
    test_shipment: Shipment,
) -> None:
    """The legacy project-bookings attach/detach routes answer 404."""
    post_response = await async_client.post(
        f'/api/v1/projects/{test_project.id}/bookings/1'
    )
    assert post_response.status_code == 404
    delete_response = await async_client.delete(
        f'/api/v1/projects/{test_project.id}/bookings/1'
    )
    assert delete_response.status_code == 404


@pytest.mark.asyncio
async def test_batch_requires_project_and_shipment_context(
    async_client: AsyncClient,
    test_client: Client,
    test_equipment: Equipment,
    test_project: Project,
    test_shipment: Shipment,
) -> None:
    """Batch context is checked before the loop; partial success is preserved."""
    client_id = test_client.id
    equipment_id = test_equipment.id
    project_id = test_project.id
    shipment_id = test_shipment.id
    start = _future(24)
    end = _future(48)
    item = {
        'equipment_id': equipment_id,
        'start_date': start.isoformat(),
        'end_date': end.isoformat(),
        'quantity': 1,
        'total_amount': 0,
    }

    missing_shipment = await async_client.post(
        '/api/v1/bookings/batch',
        params={'project_id': project_id},
        json=[item],
    )
    assert missing_shipment.status_code == 400

    other_project = await async_client.post(
        '/api/v1/projects/',
        json={'name': f'Other {uuid4().hex[:8]}', 'client_id': client_id},
    )
    assert other_project.status_code == 201
    other_project_id = other_project.json()['id']
    wrong_context = await async_client.post(
        '/api/v1/bookings/batch',
        params={'project_id': other_project_id, 'shipment_id': shipment_id},
        json=[item],
    )
    assert wrong_context.status_code == 400

    before = (await async_client.get(f'/api/v1/projects/{project_id}/bookings')).json()
    assert before == []

    item_context_mismatch = await async_client.post(
        '/api/v1/bookings/batch',
        params={'project_id': project_id, 'shipment_id': shipment_id},
        json=[{**item, 'project_id': other_project_id}],
    )
    assert item_context_mismatch.status_code == 400
    after_mismatch = (
        await async_client.get(f'/api/v1/projects/{project_id}/bookings')
    ).json()
    assert after_mismatch == []

    partial = await async_client.post(
        '/api/v1/bookings/batch',
        params={'project_id': project_id, 'shipment_id': shipment_id},
        json=[item, {**item, 'equipment_id': 999999}],
    )
    assert partial.status_code == 201, partial.text
    result = partial.json()
    assert result['created_count'] == 1
    assert result['failed_count'] == 1
    assert result['created_bookings'][0]['shipment_id'] == shipment_id
    assert result['created_bookings'][0]['project_id'] == project_id
    assert result['failed_bookings'][0]['equipment_id'] == 999999


@pytest.mark.asyncio
async def test_booking_update_contract(
    async_client: AsyncClient,
    test_client: Client,
    test_equipment: Equipment,
    test_project: Project,
    test_shipment: Shipment,
) -> None:
    """PUT accepts membership assertions; PATCH is restricted to patchable fields."""
    client_id = test_client.id
    equipment_id = test_equipment.id
    project_id = test_project.id
    shipment_id = test_shipment.id
    start = _future(24)
    end = _future(48)
    created = await async_client.post(
        '/api/v1/bookings/',
        json={
            'project_id': project_id,
            'shipment_id': shipment_id,
            'equipment_id': equipment_id,
            'start_date': start.isoformat(),
            'end_date': end.isoformat(),
            'total_amount': 10,
        },
    )
    assert created.status_code == 201, created.text
    booking_id = created.json()['id']

    for payload in (
        {'client_id': client_id},
        {'equipment_id': equipment_id},
        {'contact_client_id': client_id},
        {'project_id': project_id + 999},
        {'shipment_id': shipment_id + 999},
    ):
        response = await async_client.patch(
            f'/api/v1/bookings/{booking_id}', json=payload
        )
        assert response.status_code == 400, (payload, response.text)

    mismatched = await async_client.put(
        f'/api/v1/bookings/{booking_id}',
        json={
            'quantity': 2,
            'project_id': project_id + 999,
            'shipment_id': shipment_id,
        },
    )
    assert mismatched.status_code == 400, mismatched.text

    ok = await async_client.put(
        f'/api/v1/bookings/{booking_id}',
        json={
            'quantity': 2,
            'project_id': project_id,
            'shipment_id': shipment_id,
        },
    )
    assert ok.status_code == 200, ok.text
    assert ok.json()['quantity'] == 2
    assert ok.json()['project_id'] == project_id
    assert ok.json()['shipment_id'] == shipment_id


@pytest.mark.asyncio
async def test_changing_project_plan_dates_keeps_shipment_and_booking_dates(
    async_client: AsyncClient,
    test_client: Client,
    test_equipment: Equipment,
) -> None:
    """Changing planned project dates does not cascade to shipment/positions."""
    plan_start = _future(0)
    plan_end = _future(120)
    item_start = _future(24)
    item_end = _future(72)
    response = await async_client.post(
        '/api/v1/projects/',
        json={
            'name': f'Plan change {uuid4().hex[:8]}',
            'client_id': test_client.id,
            'start_date': plan_start.isoformat(),
            'end_date': plan_end.isoformat(),
            'bookings': [
                {
                    'equipment_id': test_equipment.id,
                    'start_date': item_start.isoformat(),
                    'end_date': item_end.isoformat(),
                }
            ],
        },
    )
    assert response.status_code == 201, response.text
    project_id = response.json()['id']

    before = (await async_client.get(f'/api/v1/projects/{project_id}')).json()
    shipment_before = before['shipments'][0]
    booking_before = before['bookings'][0]

    new_plan_start = _future(48)
    new_plan_end = _future(240)
    patched = await async_client.patch(
        f'/api/v1/projects/{project_id}',
        json={
            'start_date': new_plan_start.isoformat(),
            'end_date': new_plan_end.isoformat(),
        },
    )
    assert patched.status_code == 200, patched.text

    after = (await async_client.get(f'/api/v1/projects/{project_id}')).json()
    assert _parse(after['start_date']) == new_plan_start
    assert _parse(after['end_date']) == new_plan_end

    shipment_after = after['shipments'][0]
    assert _parse(shipment_after['start_date']) == _parse(shipment_before['start_date'])
    assert _parse(shipment_after['end_date']) == _parse(shipment_before['end_date'])

    booking_after = after['bookings'][0]
    assert _parse(booking_after['start_date']) == _parse(booking_before['start_date'])
    assert _parse(booking_after['end_date']) == _parse(booking_before['end_date'])


@pytest.mark.asyncio
async def test_new_booking_copies_shipment_contact_different_from_project_client(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_equipment: Equipment,
    test_project: Project,
    test_shipment: Shipment,
) -> None:
    """The booking contact comes from the shipment, not the project client."""
    client_id = test_client.id
    project_id = test_project.id
    shipment_id = test_shipment.id
    equipment_id = test_equipment.id

    other_contact = Client(name='Shipment contact')
    db_session.add(other_contact)
    await db_session.commit()
    await db_session.refresh(other_contact)
    other_contact_id = other_contact.id

    test_shipment.contact_client_id = other_contact_id
    await db_session.commit()

    start = _future(24)
    end = _future(48)
    response = await async_client.post(
        '/api/v1/bookings/',
        json={
            'project_id': project_id,
            'shipment_id': shipment_id,
            'equipment_id': equipment_id,
            'start_date': start.isoformat(),
            'end_date': end.isoformat(),
            'total_amount': 0,
        },
    )
    assert response.status_code == 201, response.text
    data = response.json()
    assert data['client_id'] == client_id
    assert data['contact_client_id'] == other_contact_id


@pytest.mark.asyncio
async def test_put_booking_membership_assertions(
    async_client: AsyncClient,
    test_client: Client,
    test_equipment: Equipment,
    test_project: Project,
    test_shipment: Shipment,
) -> None:
    """PUT accepts matching project/shipment assertions and rejects mismatches."""
    equipment_id = test_equipment.id
    project_id = test_project.id
    shipment_id = test_shipment.id
    start = _future(24)
    end = _future(48)
    created = await async_client.post(
        '/api/v1/bookings/',
        json={
            'project_id': project_id,
            'shipment_id': shipment_id,
            'equipment_id': equipment_id,
            'start_date': start.isoformat(),
            'end_date': end.isoformat(),
            'total_amount': 0,
        },
    )
    assert created.status_code == 201, created.text
    booking_id = created.json()['id']

    ok = await async_client.put(
        f'/api/v1/bookings/{booking_id}',
        json={
            'project_id': project_id,
            'shipment_id': shipment_id,
            'quantity': 3,
        },
    )
    assert ok.status_code == 200, ok.text
    assert ok.json()['quantity'] == 3
    assert ok.json()['project_id'] == project_id
    assert ok.json()['shipment_id'] == shipment_id

    mismatch_project = await async_client.put(
        f'/api/v1/bookings/{booking_id}',
        json={
            'project_id': project_id + 999,
            'shipment_id': shipment_id,
            'quantity': 4,
        },
    )
    assert mismatch_project.status_code == 400, mismatch_project.text

    mismatch_shipment = await async_client.put(
        f'/api/v1/bookings/{booking_id}',
        json={
            'project_id': project_id,
            'shipment_id': shipment_id + 999,
            'quantity': 5,
        },
    )
    assert mismatch_shipment.status_code == 400, mismatch_shipment.text

    stored = await async_client.get(f'/api/v1/bookings/{booking_id}')
    assert stored.status_code == 200, stored.text
    assert stored.json()['quantity'] == 3


@pytest.mark.asyncio
async def test_print_with_null_plan_dates_and_differing_positions(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_equipment: Equipment,
    test_category: Category,
) -> None:
    """Print endpoints handle NULL plan dates and show differing position dates."""
    equipment2 = Equipment(
        name='Print second equipment',
        category_id=test_category.id,
        barcode='98765432101',
        serial_number='SN-PRINT-2',
        replacement_cost=1000,
        status=EquipmentStatus.AVAILABLE,
    )
    db_session.add(equipment2)
    await db_session.commit()
    await db_session.refresh(equipment2)

    early_start = _future(24)
    early_end = _future(48)
    late_start = _future(36)
    late_end = _future(96)
    response = await async_client.post(
        '/api/v1/projects/',
        json={
            'name': f'Print no plan {uuid4().hex[:8]}',
            'client_id': test_client.id,
            'bookings': [
                {
                    'equipment_id': test_equipment.id,
                    'start_date': early_start.isoformat(),
                    'end_date': early_end.isoformat(),
                },
                {
                    'equipment_id': equipment2.id,
                    'start_date': late_start.isoformat(),
                    'end_date': late_end.isoformat(),
                },
            ],
        },
    )
    assert response.status_code == 201, response.text
    project_id = response.json()['id']

    detail = await async_client.get(f'/api/v1/projects/{project_id}')
    assert detail.status_code == 200, detail.text
    body = detail.json()
    assert body['start_date'] is None
    assert body['end_date'] is None
    shipment_id = body['shipments'][0]['id']

    shipment_print = await async_client.get(
        f'/api/v1/projects/{project_id}/shipments/{shipment_id}/print'
    )
    assert shipment_print.status_code == 200, shipment_print.text
    assert 'Даты оборудования' in shipment_print.text
    assert 'Test Equipment' in shipment_print.text
    assert 'Print second equipment' in shipment_print.text

    # Old project-level print routes are gone.
    assert (
        await async_client.get(f'/api/v1/projects/{project_id}/print')
    ).status_code == 404
    assert (await async_client.get(f'/projects/{project_id}/print')).status_code == 404


@pytest.mark.asyncio
async def test_booking_creation_error_mapping(
    async_client: AsyncClient,
    test_client: Client,
    test_equipment: Equipment,
    test_project: Project,
    test_shipment: Shipment,
) -> None:
    """Booking creation maps missing entities to 404 and bad dates to 400."""
    project_id = test_project.id
    shipment_id = test_shipment.id
    equipment_id = test_equipment.id
    start = _future(24)
    end = _future(48)
    base = {
        'project_id': project_id,
        'shipment_id': shipment_id,
        'equipment_id': equipment_id,
        'start_date': start.isoformat(),
        'end_date': end.isoformat(),
        'total_amount': 0,
    }

    for override in (
        {'project_id': 999999},
        {'shipment_id': 999999},
        {'equipment_id': 999999},
    ):
        response = await async_client.post(
            '/api/v1/bookings/', json={**base, **override}
        )
        assert response.status_code == 404, (override, response.text)

    invalid_range = await async_client.post(
        '/api/v1/bookings/',
        json={
            **base,
            'start_date': end.isoformat(),
            'end_date': start.isoformat(),
        },
    )
    assert invalid_range.status_code == 400, invalid_range.text

    too_short = await async_client.post(
        '/api/v1/bookings/',
        json={
            **base,
            'end_date': (start + timedelta(minutes=30)).isoformat(),
        },
    )
    assert too_short.status_code == 400, too_short.text


@pytest.mark.asyncio
async def test_patch_conflicting_booking_dates_returns_409(
    async_client: AsyncClient,
    test_client: Client,
    test_equipment: Equipment,
    test_project: Project,
    test_shipment: Shipment,
) -> None:
    """PATCH conflicting booking dates returns 409, not 500."""
    project_id = test_project.id
    shipment_id = test_shipment.id
    equipment_id = test_equipment.id

    first_start = _future(24)
    first_end = _future(48)
    first = await async_client.post(
        '/api/v1/bookings/',
        json={
            'project_id': project_id,
            'shipment_id': shipment_id,
            'equipment_id': equipment_id,
            'start_date': first_start.isoformat(),
            'end_date': first_end.isoformat(),
            'total_amount': 0,
        },
    )
    assert first.status_code == 201, first.text

    second_start = _future(72)
    second_end = _future(96)
    second = await async_client.post(
        '/api/v1/bookings/',
        json={
            'project_id': project_id,
            'shipment_id': shipment_id,
            'equipment_id': equipment_id,
            'start_date': second_start.isoformat(),
            'end_date': second_end.isoformat(),
            'total_amount': 0,
        },
    )
    assert second.status_code == 201, second.text
    second_id = second.json()['id']

    response = await async_client.patch(
        f'/api/v1/bookings/{second_id}',
        json={
            'start_date': _future(30).isoformat(),
            'end_date': _future(36).isoformat(),
        },
    )
    assert response.status_code == 409, response.text

    stored = await async_client.get(f'/api/v1/bookings/{second_id}')
    assert stored.status_code == 200, stored.text
    assert _parse(stored.json()['start_date']) == second_start
    assert _parse(stored.json()['end_date']) == second_end
