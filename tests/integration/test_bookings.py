"""Integration tests for booking functionality."""

from datetime import datetime, timedelta, timezone
from typing import Any, Dict, cast

from fastapi import status
from httpx import AsyncClient

from backend.core.timezone_utils import MOSCOW_TZ
from tests.conftest import async_test


def _booking_payload(
    client_id: int,
    equipment_id: int,
    project_id: int,
    shipment_id: int,
    start_date: datetime,
    end_date: datetime,
) -> Dict[str, Any]:
    """Build a valid POST /api/v1/bookings/ payload."""
    return {
        'client_id': client_id,
        'equipment_id': equipment_id,
        'project_id': project_id,
        'shipment_id': shipment_id,
        'start_date': start_date.isoformat(),
        'end_date': end_date.isoformat(),
        'total_amount': 300.00,
    }


@async_test
async def test_create_booking(
    async_client: AsyncClient,
    test_client: Any,
    test_equipment: Any,
    test_project: Any,
    test_shipment: Any,
) -> None:
    """Test creating a booking."""
    start_date = datetime.now() + timedelta(days=1)
    end_date = start_date + timedelta(days=3)

    data = _booking_payload(
        test_client.id,
        test_equipment.id,
        test_project.id,
        test_shipment.id,
        start_date,
        end_date,
    )

    response = await async_client.post('/api/v1/bookings/', json=data)
    assert response.status_code == status.HTTP_201_CREATED

    result = cast(Dict[str, Any], response.json())
    assert result['equipment_id'] == data['equipment_id']
    assert result['client_id'] == data['client_id']
    assert result['project_id'] == test_project.id
    assert result['shipment_id'] == test_shipment.id
    assert result['contact_client_id'] == test_client.id
    assert result['booking_status'] == 'ACTIVE'
    assert result['payment_status'] == 'PENDING'


@async_test
async def test_create_booking_rejects_missing_shipment(
    async_client: AsyncClient,
    test_client: Any,
    test_equipment: Any,
    test_project: Any,
) -> None:
    """POST /bookings/ without shipment_id is a validation error."""
    start_date = datetime.now() + timedelta(days=1)
    data = {
        'client_id': test_client.id,
        'equipment_id': test_equipment.id,
        'project_id': test_project.id,
        'start_date': start_date.isoformat(),
        'end_date': (start_date + timedelta(days=3)).isoformat(),
        'total_amount': 300.00,
    }
    response = await async_client.post('/api/v1/bookings/', json=data)
    assert response.status_code == status.HTTP_400_BAD_REQUEST


@async_test
async def test_create_booking_rejects_foreign_shipment(
    async_client: AsyncClient,
    test_client: Any,
    test_equipment: Any,
    test_project: Any,
    test_shipment: Any,
) -> None:
    """A shipment of another project is rejected without creating a booking."""
    other_project = await async_client.post(
        '/api/v1/projects/',
        json={'name': 'Other project', 'client_id': test_client.id},
    )
    assert other_project.status_code == status.HTTP_201_CREATED
    start_date = datetime.now() + timedelta(days=1)
    data = _booking_payload(
        test_client.id,
        test_equipment.id,
        other_project.json()['id'],
        test_shipment.id,
        start_date,
        start_date + timedelta(days=3),
    )
    response = await async_client.post('/api/v1/bookings/', json=data)
    assert response.status_code == status.HTTP_400_BAD_REQUEST


@async_test
async def test_create_booking_rejects_mismatched_client(
    async_client: AsyncClient,
    test_client: Any,
    test_equipment: Any,
    test_project: Any,
    test_shipment: Any,
) -> None:
    """client_id, when sent, must match the project main client."""
    start_date = datetime.now() + timedelta(days=1)
    data = _booking_payload(
        test_client.id + 99999,
        test_equipment.id,
        test_project.id,
        test_shipment.id,
        start_date,
        start_date + timedelta(days=3),
    )
    response = await async_client.post('/api/v1/bookings/', json=data)
    assert response.status_code == status.HTTP_400_BAD_REQUEST


@async_test
async def test_create_booking_rejects_contact_client_in_body(
    async_client: AsyncClient,
    test_client: Any,
    test_equipment: Any,
    test_project: Any,
    test_shipment: Any,
) -> None:
    """contact_client_id is not accepted in the request body."""
    start_date = datetime.now() + timedelta(days=1)
    data = _booking_payload(
        test_client.id,
        test_equipment.id,
        test_project.id,
        test_shipment.id,
        start_date,
        start_date + timedelta(days=3),
    )
    data['contact_client_id'] = test_client.id
    response = await async_client.post('/api/v1/bookings/', json=data)
    assert response.status_code == status.HTTP_400_BAD_REQUEST


@async_test
async def test_get_bookings(
    async_client: AsyncClient,
    test_client: Any,
    test_equipment: Any,
    test_project: Any,
    test_shipment: Any,
) -> None:
    """Test getting a list of bookings."""
    start_date = datetime.now() + timedelta(days=1)
    end_date = start_date + timedelta(days=3)

    create_data = _booking_payload(
        test_client.id,
        test_equipment.id,
        test_project.id,
        test_shipment.id,
        start_date,
        end_date,
    )
    await async_client.post('/api/v1/bookings/', json=create_data)

    response = await async_client.get('/api/v1/bookings/')
    assert response.status_code == status.HTTP_200_OK

    pagination_response = response.json()
    assert 'items' in pagination_response
    assert 'total' in pagination_response
    assert 'page' in pagination_response

    bookings = pagination_response['items']
    assert isinstance(bookings, list)
    assert len(bookings) > 0
    assert any(
        b['project_id'] == test_project.id and b['shipment_id'] == test_shipment.id
        for b in bookings
    )

    client_id = test_client.id
    url = f'/api/v1/bookings/?client_id={client_id}'
    response = await async_client.get(url)
    assert response.status_code == status.HTTP_200_OK

    client_pagination_response = response.json()
    client_bookings = client_pagination_response['items']
    assert isinstance(client_bookings, list)
    assert len(client_bookings) > 0
    assert all(booking.get('client_id') == client_id for booking in client_bookings)


@async_test
async def test_get_booking_by_id(
    async_client: AsyncClient,
    test_client: Any,
    test_equipment: Any,
    test_project: Any,
    test_shipment: Any,
) -> None:
    """Test getting a booking by ID."""
    start_date = datetime.now() + timedelta(days=1)
    end_date = start_date + timedelta(days=3)

    create_data = _booking_payload(
        test_client.id,
        test_equipment.id,
        test_project.id,
        test_shipment.id,
        start_date,
        end_date,
    )
    create_response = await async_client.post('/api/v1/bookings/', json=create_data)
    booking_id = create_response.json()['id']

    response = await async_client.get(f'/api/v1/bookings/{booking_id}')
    assert response.status_code == status.HTTP_200_OK

    booking = response.json()
    assert booking['id'] == booking_id
    assert booking['client_id'] == test_client.id
    assert booking['equipment_id'] == test_equipment.id


@async_test
async def test_update_booking(
    async_client: AsyncClient,
    test_client: Any,
    test_equipment: Any,
    test_project: Any,
    test_shipment: Any,
) -> None:
    """Test updating a booking."""
    start_date = datetime.now(timezone.utc) + timedelta(days=1)
    end_date = start_date + timedelta(days=3)

    create_data = _booking_payload(
        test_client.id,
        test_equipment.id,
        test_project.id,
        test_shipment.id,
        start_date,
        end_date,
    )
    create_response = await async_client.post('/api/v1/bookings/', json=create_data)
    booking_id = create_response.json()['id']

    new_end_date = start_date + timedelta(days=5)
    update_data = {'end_date': new_end_date.isoformat()}

    response = await async_client.put(
        f'/api/v1/bookings/{booking_id}',
        json=update_data,
    )
    assert response.status_code == status.HTTP_200_OK

    updated_booking = response.json()
    assert updated_booking['id'] == booking_id
    assert (
        datetime.fromisoformat(updated_booking['end_date'].replace('Z', '+00:00'))
        == new_end_date
    )


@async_test
async def test_delete_booking(
    async_client: AsyncClient,
    test_client: Any,
    test_equipment: Any,
    test_project: Any,
    test_shipment: Any,
) -> None:
    """Test deleting a booking."""
    start_date = datetime.now() + timedelta(days=1)
    end_date = start_date + timedelta(days=3)

    create_data = _booking_payload(
        test_client.id,
        test_equipment.id,
        test_project.id,
        test_shipment.id,
        start_date,
        end_date,
    )
    create_response = await async_client.post('/api/v1/bookings/', json=create_data)
    booking_id = create_response.json()['id']

    response = await async_client.delete(f'/api/v1/bookings/{booking_id}')
    assert response.status_code == status.HTTP_204_NO_CONTENT

    get_response = await async_client.get(f'/api/v1/bookings/{booking_id}')
    assert get_response.status_code == status.HTTP_404_NOT_FOUND


@async_test
async def test_update_booking_status(
    async_client: AsyncClient,
    test_client: Any,
    test_equipment: Any,
    test_project: Any,
    test_shipment: Any,
) -> None:
    """Test updating a booking status via the dedicated endpoint."""
    start_date = datetime.now() + timedelta(days=1)
    end_date = start_date + timedelta(days=3)

    create_data = _booking_payload(
        test_client.id,
        test_equipment.id,
        test_project.id,
        test_shipment.id,
        start_date,
        end_date,
    )
    create_response = await async_client.post('/api/v1/bookings/', json=create_data)
    booking_id = create_response.json()['id']

    status_data = {'booking_status': 'COMPLETED'}
    url = f'/api/v1/bookings/{booking_id}/status'
    response = await async_client.patch(url, json=status_data)
    assert response.status_code == status.HTTP_200_OK
    updated_booking = response.json()
    assert updated_booking['id'] == booking_id
    assert updated_booking['booking_status'] == 'COMPLETED'

    status_data = {'booking_status': 'PENDING'}
    response = await async_client.patch(url, json=status_data)
    assert response.status_code == status.HTTP_200_OK
    updated_booking = response.json()
    assert updated_booking['booking_status'] == 'PENDING'


@async_test
async def test_booking_not_found(async_client: AsyncClient) -> None:
    """Test handling of non-existent booking."""
    response = await async_client.get('/api/v1/bookings/9999')
    assert response.status_code == status.HTTP_404_NOT_FOUND

    update_data = {'end_date': datetime.now().isoformat()}
    response = await async_client.put('/api/v1/bookings/9999', json=update_data)
    assert response.status_code == status.HTTP_404_NOT_FOUND

    response = await async_client.delete('/api/v1/bookings/9999')
    assert response.status_code == status.HTTP_404_NOT_FOUND


@async_test
async def test_update_booking_rejects_status_field(
    async_client: AsyncClient,
    test_client: Any,
    test_equipment: Any,
    test_project: Any,
    test_shipment: Any,
) -> None:
    """PUT/PATCH /bookings/{id} accepts only dates and quantity."""
    start_date = datetime.now() + timedelta(days=1)
    end_date = start_date + timedelta(days=3)

    create_data = _booking_payload(
        test_client.id,
        test_equipment.id,
        test_project.id,
        test_shipment.id,
        start_date,
        end_date,
    )
    create_response = await async_client.post('/api/v1/bookings/', json=create_data)
    booking_id = create_response.json()['id']

    new_end_date = start_date + timedelta(days=5)
    response = await async_client.put(
        f'/api/v1/bookings/{booking_id}',
        json={'end_date': new_end_date.isoformat(), 'booking_status': 'COMPLETED'},
    )
    assert response.status_code == status.HTTP_400_BAD_REQUEST


@async_test
async def test_filter_by_equipment_id(
    async_client: AsyncClient,
    test_client: Any,
    test_equipment: Any,
    test_project: Any,
    test_shipment: Any,
) -> None:
    """Test filtering bookings by equipment_id."""
    start_date = datetime.now() + timedelta(days=1)
    end_date = start_date + timedelta(days=3)
    data = _booking_payload(
        test_client.id,
        test_equipment.id,
        test_project.id,
        test_shipment.id,
        start_date,
        end_date,
    )
    await async_client.post('/api/v1/bookings/', json=data)
    url = f'/api/v1/bookings/?equipment_id={test_equipment.id}'
    response = await async_client.get(url)
    assert response.status_code == status.HTTP_200_OK
    pagination_response = response.json()
    bookings = pagination_response['items']
    assert any(b['equipment_id'] == test_equipment.id for b in bookings)


@async_test
async def test_filter_by_status(
    async_client: AsyncClient,
    test_client: Any,
    test_equipment: Any,
    test_project: Any,
    test_shipment: Any,
) -> None:
    """Test filtering bookings by booking_status."""
    start_date = datetime.now() + timedelta(days=1)
    end_date = start_date + timedelta(days=3)
    data = _booking_payload(
        test_client.id,
        test_equipment.id,
        test_project.id,
        test_shipment.id,
        start_date,
        end_date,
    )
    create_response = await async_client.post('/api/v1/bookings/', json=data)
    booking_id = create_response.json()['id']

    status_data = {'booking_status': 'COMPLETED'}
    await async_client.patch(f'/api/v1/bookings/{booking_id}/status', json=status_data)

    url = '/api/v1/bookings/?booking_status=COMPLETED'
    response = await async_client.get(url)
    assert response.status_code == status.HTTP_200_OK
    pagination_response = response.json()
    bookings = pagination_response['items']
    assert any(
        b['id'] == booking_id and b['booking_status'] == 'COMPLETED' for b in bookings
    )


@async_test
async def test_filter_by_payment_status(
    async_client: AsyncClient,
    test_client: Any,
    test_equipment: Any,
    test_project: Any,
    test_shipment: Any,
) -> None:
    """Test filtering bookings by payment_status."""
    start_date = datetime.now() + timedelta(days=1)
    end_date = start_date + timedelta(days=3)
    data = _booking_payload(
        test_client.id,
        test_equipment.id,
        test_project.id,
        test_shipment.id,
        start_date,
        end_date,
    )
    create_response = await async_client.post('/api/v1/bookings/', json=data)
    booking_id = create_response.json()['id']
    payment_data = {'payment_status': 'PAID'}
    await async_client.patch(
        f'/api/v1/bookings/{booking_id}/payment', json=payment_data
    )
    url = '/api/v1/bookings/?payment_status=PAID'
    response = await async_client.get(url)
    assert response.status_code == status.HTTP_200_OK
    pagination_response = response.json()
    bookings = pagination_response['items']
    assert any(
        b['id'] == booking_id and b['payment_status'] == 'PAID' for b in bookings
    )


@async_test
async def test_filter_by_date_range(
    async_client: AsyncClient,
    test_client: Any,
    test_equipment: Any,
    test_project: Any,
    test_shipment: Any,
) -> None:
    """Test filtering bookings by start_date and end_date."""
    start_date = datetime.now(MOSCOW_TZ) + timedelta(days=10)
    end_date = start_date + timedelta(days=3)
    data = _booking_payload(
        test_client.id,
        test_equipment.id,
        test_project.id,
        test_shipment.id,
        start_date,
        end_date,
    )
    await async_client.post('/api/v1/bookings/', json=data)
    response = await async_client.get(
        '/api/v1/bookings/',
        params={
            'start_date': start_date.isoformat(),
            'end_date': end_date.isoformat(),
        },
    )
    assert response.status_code == status.HTTP_200_OK
    pagination_response = response.json()
    bookings = pagination_response['items']
    expected_start = start_date.astimezone(timezone.utc).isoformat()[:10]
    expected_end = end_date.astimezone(timezone.utc).isoformat()[:10]
    assert any(
        b['start_date'].startswith(expected_start)
        and b['end_date'].startswith(expected_end)
        for b in bookings
    )


@async_test
async def test_filter_by_active_only(
    async_client: AsyncClient,
    test_client: Any,
    test_equipment: Any,
    test_project: Any,
    test_shipment: Any,
) -> None:
    """Test filtering bookings by active_only flag."""
    start_date = datetime.now() + timedelta(days=1)
    end_date = start_date + timedelta(days=3)
    data = _booking_payload(
        test_client.id,
        test_equipment.id,
        test_project.id,
        test_shipment.id,
        start_date,
        end_date,
    )
    await async_client.post('/api/v1/bookings/', json=data)
    url = '/api/v1/bookings/?active_only=true'
    response = await async_client.get(url)
    assert response.status_code == status.HTTP_200_OK
    pagination_response = response.json()
    bookings = pagination_response['items']
    assert all(
        b['booking_status'] in ['PENDING', 'CONFIRMED', 'ACTIVE', 'OVERDUE']
        for b in bookings
    )


@async_test
async def test_filter_by_equipment_query(
    async_client: AsyncClient,
    test_client: Any,
    test_equipment: Any,
    test_project: Any,
    test_shipment: Any,
) -> None:
    """Test filtering bookings by equipment_query (name or serial number)."""
    start_date = datetime.now() + timedelta(days=1)
    end_date = start_date + timedelta(days=3)
    data = _booking_payload(
        test_client.id,
        test_equipment.id,
        test_project.id,
        test_shipment.id,
        start_date,
        end_date,
    )
    await async_client.post('/api/v1/bookings/', json=data)
    url = f'/api/v1/bookings/?equipment_query={test_equipment.name}'
    response = await async_client.get(url)
    assert response.status_code == status.HTTP_200_OK
    pagination_response = response.json()
    bookings = pagination_response['items']
    assert any(b['equipment_id'] == test_equipment.id for b in bookings)


BOOKING_RESPONSE_FIELDS = {
    'id',
    'equipment_id',
    'client_id',
    'start_date',
    'end_date',
    'total_amount',
    'quantity',
    'project_id',
    'booking_status',
    'payment_status',
    'created_at',
    'updated_at',
    'equipment_name',
    'client_name',
    'project_name',
    'shipment_id',
    'shipment_name',
    'contact_client_id',
    'contact_client_name',
}


async def _create_booking_for_patch(
    async_client: AsyncClient,
    test_client: Any,
    test_equipment: Any,
    test_project: Any,
    test_shipment: Any,
    start_date: datetime,
    end_date: datetime,
) -> Dict[str, Any]:
    """Create a booking through the API and return its response body."""
    payload = {
        'client_id': test_client.id,
        'equipment_id': test_equipment.id,
        'project_id': test_project.id,
        'shipment_id': test_shipment.id,
        'start_date': start_date.isoformat(),
        'end_date': end_date.isoformat(),
        'total_amount': 300.00,
    }
    response = await async_client.post('/api/v1/bookings/', json=payload)
    assert response.status_code == status.HTTP_201_CREATED
    return cast(Dict[str, Any], response.json())


def _assert_extra_forbidden(detail: Any, field: str) -> None:
    """Assert validation detail has an extra_forbidden error for the field."""
    assert isinstance(detail, list)
    matching = [
        item
        for item in detail
        if isinstance(item, dict)
        and item.get('type') == 'extra_forbidden'
        and list(item.get('loc', [])) == ['body', field]
    ]
    assert matching, f'No extra_forbidden for {field}: {detail}'


@async_test
async def test_patch_booking_rejects_booking_status(
    async_client: AsyncClient,
    test_client: Any,
    test_equipment: Any,
    test_project: Any,
    test_shipment: Any,
) -> None:
    """PATCH /bookings/{id} must reject booking_status with 400."""
    start_date = datetime.now() + timedelta(days=1)
    end_date = start_date + timedelta(days=3)
    booking = await _create_booking_for_patch(
        async_client,
        test_client,
        test_equipment,
        test_project,
        test_shipment,
        start_date,
        end_date,
    )
    booking_id = booking['id']
    url = f'/api/v1/bookings/{booking_id}'

    before = await async_client.get(url)
    assert before.status_code == status.HTTP_200_OK
    assert before.json()['booking_status'] == 'ACTIVE'
    assert before.json()['payment_status'] == 'PENDING'

    response = await async_client.patch(url, json={'booking_status': 'COMPLETED'})
    assert response.status_code == status.HTTP_400_BAD_REQUEST
    _assert_extra_forbidden(response.json()['detail'], 'booking_status')

    after = await async_client.get(url)
    assert after.status_code == status.HTTP_200_OK
    assert after.json()['booking_status'] == 'ACTIVE'
    assert after.json()['payment_status'] == 'PENDING'


@async_test
async def test_patch_booking_rejects_payment_status(
    async_client: AsyncClient,
    test_client: Any,
    test_equipment: Any,
    test_project: Any,
    test_shipment: Any,
) -> None:
    """PATCH /bookings/{id} must reject payment_status with 400."""
    start_date = datetime.now() + timedelta(days=1)
    end_date = start_date + timedelta(days=3)
    booking = await _create_booking_for_patch(
        async_client,
        test_client,
        test_equipment,
        test_project,
        test_shipment,
        start_date,
        end_date,
    )
    booking_id = booking['id']
    url = f'/api/v1/bookings/{booking_id}'

    before = await async_client.get(url)
    assert before.status_code == status.HTTP_200_OK
    assert before.json()['booking_status'] == 'ACTIVE'
    assert before.json()['payment_status'] == 'PENDING'

    response = await async_client.patch(url, json={'payment_status': 'PAID'})
    assert response.status_code == status.HTTP_400_BAD_REQUEST
    _assert_extra_forbidden(response.json()['detail'], 'payment_status')

    after = await async_client.get(url)
    assert after.status_code == status.HTTP_200_OK
    assert after.json()['booking_status'] == 'ACTIVE'
    assert after.json()['payment_status'] == 'PENDING'


@async_test
async def test_patch_booking_rejects_project_id(
    async_client: AsyncClient,
    test_client: Any,
    test_equipment: Any,
    test_project: Any,
    test_shipment: Any,
) -> None:
    """PATCH /bookings/{id} must reject project_id with 400."""
    start_date = datetime.now() + timedelta(days=1)
    end_date = start_date + timedelta(days=3)
    booking = await _create_booking_for_patch(
        async_client,
        test_client,
        test_equipment,
        test_project,
        test_shipment,
        start_date,
        end_date,
    )
    booking_id = booking['id']
    url = f'/api/v1/bookings/{booking_id}'

    before = await async_client.get(url)
    assert before.status_code == status.HTTP_200_OK
    assert before.json()['booking_status'] == 'ACTIVE'
    assert before.json()['payment_status'] == 'PENDING'

    response = await async_client.patch(url, json={'project_id': 1})
    assert response.status_code == status.HTTP_400_BAD_REQUEST
    _assert_extra_forbidden(response.json()['detail'], 'project_id')

    after = await async_client.get(url)
    assert after.status_code == status.HTTP_200_OK
    assert after.json()['booking_status'] == 'ACTIVE'
    assert after.json()['payment_status'] == 'PENDING'


@async_test
async def test_patch_booking_rejects_unknown_field(
    async_client: AsyncClient,
    test_client: Any,
    test_equipment: Any,
    test_project: Any,
    test_shipment: Any,
) -> None:
    """PATCH /bookings/{id} rejects an arbitrary unknown field with 400."""
    start_date = datetime.now() + timedelta(days=1)
    end_date = start_date + timedelta(days=3)
    booking = await _create_booking_for_patch(
        async_client,
        test_client,
        test_equipment,
        test_project,
        test_shipment,
        start_date,
        end_date,
    )
    booking_id = booking['id']
    url = f'/api/v1/bookings/{booking_id}'

    before = await async_client.get(url)
    assert before.status_code == status.HTTP_200_OK

    response = await async_client.patch(url, json={'notes': 'x'})
    assert response.status_code == status.HTTP_400_BAD_REQUEST
    _assert_extra_forbidden(response.json()['detail'], 'notes')

    after = await async_client.get(url)
    assert after.status_code == status.HTTP_200_OK
    assert after.json() == before.json()


@async_test
async def test_patch_booking_rejects_status_with_valid_field(
    async_client: AsyncClient,
    test_client: Any,
    test_equipment: Any,
    test_project: Any,
    test_shipment: Any,
) -> None:
    """PATCH with quantity plus booking_status returns 400 and no changes."""
    start_date = datetime.now() + timedelta(days=1)
    end_date = start_date + timedelta(days=3)
    booking = await _create_booking_for_patch(
        async_client,
        test_client,
        test_equipment,
        test_project,
        test_shipment,
        start_date,
        end_date,
    )
    booking_id = booking['id']
    url = f'/api/v1/bookings/{booking_id}'

    before = await async_client.get(url)
    assert before.status_code == status.HTTP_200_OK
    assert before.json()['quantity'] == 1

    response = await async_client.patch(
        url, json={'quantity': 2, 'booking_status': 'COMPLETED'}
    )
    assert response.status_code == status.HTTP_400_BAD_REQUEST
    _assert_extra_forbidden(response.json()['detail'], 'booking_status')

    after = await async_client.get(url)
    assert after.status_code == status.HTTP_200_OK
    assert after.json()['booking_status'] == 'ACTIVE'
    assert after.json()['payment_status'] == 'PENDING'
    assert after.json()['quantity'] == 1


@async_test
async def test_patch_booking_updates_quantity(
    async_client: AsyncClient,
    test_client: Any,
    test_equipment: Any,
    test_project: Any,
    test_shipment: Any,
) -> None:
    """PATCH /bookings/{id} with quantity returns updated BookingResponse."""
    start_date = datetime.now() + timedelta(days=1)
    end_date = start_date + timedelta(days=3)
    booking = await _create_booking_for_patch(
        async_client,
        test_client,
        test_equipment,
        test_project,
        test_shipment,
        start_date,
        end_date,
    )
    booking_id = booking['id']
    url = f'/api/v1/bookings/{booking_id}'

    response = await async_client.patch(url, json={'quantity': 2})
    assert response.status_code == status.HTTP_200_OK

    body = cast(Dict[str, Any], response.json())
    assert set(body.keys()) == BOOKING_RESPONSE_FIELDS
    assert body['id'] == booking_id
    assert body['quantity'] == 2


@async_test
async def test_patch_booking_updates_dates(
    async_client: AsyncClient,
    test_client: Any,
    test_equipment: Any,
    test_project: Any,
    test_shipment: Any,
) -> None:
    """PATCH /bookings/{id} with valid dates returns updated BookingResponse."""
    start_date = datetime.now() + timedelta(days=1)
    end_date = start_date + timedelta(days=3)
    booking = await _create_booking_for_patch(
        async_client,
        test_client,
        test_equipment,
        test_project,
        test_shipment,
        start_date,
        end_date,
    )
    booking_id = booking['id']
    url = f'/api/v1/bookings/{booking_id}'

    new_start = datetime.now(timezone.utc) + timedelta(days=10)
    new_end = new_start + timedelta(days=3)
    response = await async_client.patch(
        url,
        json={
            'start_date': new_start.isoformat(),
            'end_date': new_end.isoformat(),
        },
    )
    assert response.status_code == status.HTTP_200_OK

    body = cast(Dict[str, Any], response.json())
    assert set(body.keys()) == BOOKING_RESPONSE_FIELDS
    assert datetime.fromisoformat(body['start_date']) == new_start
    assert datetime.fromisoformat(body['end_date']) == new_end


@async_test
async def test_patch_booking_rejects_zero_quantity(
    async_client: AsyncClient,
    test_client: Any,
    test_equipment: Any,
    test_project: Any,
    test_shipment: Any,
) -> None:
    """PATCH /bookings/{id} with quantity=0 returns 400."""
    start_date = datetime.now() + timedelta(days=1)
    end_date = start_date + timedelta(days=3)
    booking = await _create_booking_for_patch(
        async_client,
        test_client,
        test_equipment,
        test_project,
        test_shipment,
        start_date,
        end_date,
    )
    url = f'/api/v1/bookings/{booking["id"]}'

    response = await async_client.patch(url, json={'quantity': 0})
    assert response.status_code == status.HTTP_400_BAD_REQUEST


@async_test
async def test_patch_booking_rejects_start_after_end(
    async_client: AsyncClient,
    test_client: Any,
    test_equipment: Any,
    test_project: Any,
    test_shipment: Any,
) -> None:
    """PATCH /bookings/{id} with start_date after end_date returns 400."""
    start_date = datetime.now() + timedelta(days=1)
    end_date = start_date + timedelta(days=3)
    booking = await _create_booking_for_patch(
        async_client,
        test_client,
        test_equipment,
        test_project,
        test_shipment,
        start_date,
        end_date,
    )
    url = f'/api/v1/bookings/{booking["id"]}'

    later = datetime.now(timezone.utc) + timedelta(days=12)
    earlier = datetime.now(timezone.utc) + timedelta(days=10)
    response = await async_client.patch(
        url,
        json={
            'start_date': later.isoformat(),
            'end_date': earlier.isoformat(),
        },
    )
    assert response.status_code == status.HTTP_400_BAD_REQUEST


@async_test
async def test_patch_booking_overlap_returns_409(
    async_client: AsyncClient,
    test_client: Any,
    test_equipment: Any,
    test_project: Any,
    test_shipment: Any,
) -> None:
    """PATCH /bookings/{id} into another booking's range returns 409."""
    start_a = datetime.now(timezone.utc) + timedelta(days=1)
    end_a = start_a + timedelta(days=2)
    booking_a = await _create_booking_for_patch(
        async_client,
        test_client,
        test_equipment,
        test_project,
        test_shipment,
        start_a,
        end_a,
    )

    start_b = start_a + timedelta(days=10)
    end_b = start_b + timedelta(days=2)
    await _create_booking_for_patch(
        async_client,
        test_client,
        test_equipment,
        test_project,
        test_shipment,
        start_b,
        end_b,
    )

    url = f'/api/v1/bookings/{booking_a["id"]}'
    response = await async_client.patch(
        url,
        json={
            'start_date': start_b.isoformat(),
            'end_date': end_b.isoformat(),
        },
    )
    assert response.status_code == status.HTTP_409_CONFLICT


@async_test
async def test_patch_booking_not_found(async_client: AsyncClient) -> None:
    """PATCH /bookings/{id} for a missing booking returns 404."""
    response = await async_client.patch('/api/v1/bookings/9999', json={'quantity': 2})
    assert response.status_code == status.HTTP_404_NOT_FOUND


@async_test
async def test_patch_booking_empty_body_keeps_booking(
    async_client: AsyncClient,
    test_client: Any,
    test_equipment: Any,
    test_project: Any,
    test_shipment: Any,
) -> None:
    """PATCH /bookings/{id} with an empty body returns 200 without changes."""
    start_date = datetime.now() + timedelta(days=1)
    end_date = start_date + timedelta(days=3)
    booking = await _create_booking_for_patch(
        async_client,
        test_client,
        test_equipment,
        test_project,
        test_shipment,
        start_date,
        end_date,
    )
    booking_id = booking['id']
    url = f'/api/v1/bookings/{booking_id}'

    before = await async_client.get(url)
    assert before.status_code == status.HTTP_200_OK

    response = await async_client.patch(url, json={})
    assert response.status_code == status.HTTP_200_OK

    body = cast(Dict[str, Any], response.json())
    assert set(body.keys()) == BOOKING_RESPONSE_FIELDS
    before_body = cast(Dict[str, Any], before.json())
    for field_name in BOOKING_RESPONSE_FIELDS:
        assert body[field_name] == before_body[field_name]


@async_test
async def test_patch_booking_rejects_year_out_of_range(
    async_client: AsyncClient,
    test_client: Any,
    test_equipment: Any,
    test_project: Any,
    test_shipment: Any,
) -> None:
    """PATCH /bookings/{id} with a year outside 2020-2100 returns 400."""
    start_date = datetime.now() + timedelta(days=1)
    end_date = start_date + timedelta(days=3)
    booking = await _create_booking_for_patch(
        async_client,
        test_client,
        test_equipment,
        test_project,
        test_shipment,
        start_date,
        end_date,
    )
    url = f'/api/v1/bookings/{booking["id"]}'

    response = await async_client.patch(
        url,
        json={
            'start_date': '0026-04-19T10:00:00',
            'end_date': '0026-04-25T18:00:00',
        },
    )
    assert response.status_code == status.HTTP_400_BAD_REQUEST
