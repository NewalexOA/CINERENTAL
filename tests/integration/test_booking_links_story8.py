"""Story 8 — booking links, contact names and equipment history visibility."""

from datetime import datetime, timedelta, timezone
from typing import Any, cast
from uuid import uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from backend.models import (
    Booking,
    BookingStatus,
    Category,
    Client,
    Equipment,
    EquipmentStatus,
    PaymentStatus,
    Project,
    Shipment,
    ShipmentStatus,
)


def _base(hours: int = 0) -> datetime:
    return (datetime.now(timezone.utc) + timedelta(days=2)).replace(
        microsecond=0
    ) + timedelta(hours=hours)


async def _make_equipment(
    db_session: AsyncSession,
    category: Category,
    *,
    status: EquipmentStatus = EquipmentStatus.AVAILABLE,
) -> Equipment:
    equipment = Equipment(
        name=f'Story8 equipment {uuid4().hex[:8]}',
        category_id=category.id,
        barcode=f'BC-{uuid4().hex[:12]}',
        serial_number=f'SN-{uuid4().hex[:10]}',
        replacement_cost=1000,
        status=status,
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


async def _make_project(
    db_session: AsyncSession,
    client: Client,
    *,
    name: str | None = None,
    deleted_at: datetime | None = None,
) -> Project:
    project = Project(
        name=name or f'Story8 project {uuid4().hex[:8]}',
        client_id=client.id,
        deleted_at=deleted_at,
    )
    db_session.add(project)
    await db_session.commit()
    await db_session.refresh(project)
    return project


async def _make_shipment(
    db_session: AsyncSession,
    project: Project,
    client: Client,
    *,
    number: int = 1,
    name: str | None = None,
    status: ShipmentStatus = ShipmentStatus.BOOKED,
    contact_client_id: int | None = None,
    deleted_at: datetime | None = None,
) -> Shipment:
    start = _base(0)
    shipment = Shipment(
        project_id=project.id,
        number=number,
        name=name or f'Отгрузка №{number}',
        contact_client_id=contact_client_id or client.id,
        start_date=start,
        end_date=start + timedelta(days=2),
        status=status,
        deleted_at=deleted_at,
    )
    db_session.add(shipment)
    await db_session.commit()
    await db_session.refresh(shipment)
    return shipment


async def _make_booking(
    db_session: AsyncSession,
    project: Project,
    shipment: Shipment,
    equipment: Equipment,
    client: Client,
    *,
    status: BookingStatus = BookingStatus.ACTIVE,
    deleted_at: datetime | None = None,
    removed_at: datetime | None = None,
    actual_return_date: datetime | None = None,
) -> Booking:
    booking = Booking(
        client_id=client.id,
        contact_client_id=shipment.contact_client_id,
        equipment_id=equipment.id,
        project_id=project.id,
        shipment_id=shipment.id,
        start_date=shipment.start_date,
        end_date=shipment.end_date,
        booking_status=status,
        payment_status=PaymentStatus.PENDING,
        actual_return_date=actual_return_date,
        deleted_at=deleted_at,
        removed_from_shipment_at=removed_at,
        quantity=1,
        total_amount=0,
        deposit_amount=0,
    )
    db_session.add(booking)
    await db_session.commit()
    await db_session.refresh(booking)
    return booking


async def _create_project_api(
    async_client: AsyncClient, client_id: int, name: str | None = None
) -> dict[str, Any]:
    response = await async_client.post(
        '/api/v1/projects/',
        json={
            'name': name or f'Story8 API project {uuid4().hex[:8]}',
            'client_id': client_id,
        },
    )
    assert response.status_code == 201, response.text
    return cast(dict[str, Any], response.json())


async def _create_shipment_api(
    async_client: AsyncClient,
    project_id: int,
    bookings: list[dict[str, Any]],
    *,
    name: str,
    contact_client_id: int | None = None,
) -> dict[str, Any]:
    payload: dict[str, Any] = {'name': name, 'bookings': bookings}
    if contact_client_id is not None:
        payload['contact_client_id'] = contact_client_id
    response = await async_client.post(
        f'/api/v1/projects/{project_id}/shipments', json=payload
    )
    assert response.status_code == 201, response.text
    return cast(dict[str, Any], response.json())


def _assert_booking_link_fields(
    data: dict[str, Any],
    *,
    project_id: int,
    project_name: str,
    shipment_id: int,
    shipment_name: str,
    contact_id: int | None,
    contact_name: str | None,
) -> None:
    assert data['project_id'] == project_id
    assert data['project_name'] == project_name
    assert data['shipment_id'] == shipment_id
    assert data['shipment_name'] == shipment_name
    assert data['contact_client_id'] == contact_id
    assert data['contact_client_name'] == contact_name


@pytest.mark.asyncio
async def test_booking_endpoints_include_project_shipment_and_contact_fields(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """All BookingResponse endpoints return the six link/name fields."""
    contact = await _make_client(db_session, 'Story8 Contact Alpha')
    project = await _create_project_api(
        async_client, test_client.id, f'Story8 Project {uuid4().hex[:6]}'
    )
    project_id = project['id']
    project_name = project['name']
    equipment_one = await _make_equipment(db_session, test_category)
    start = _base(0)
    end = start + timedelta(days=2)
    shipment_name = 'Story8 Отгрузка Один'
    shipment = await _create_shipment_api(
        async_client,
        project_id,
        [
            {
                'equipment_id': equipment_one.id,
                'start_date': start.isoformat(),
                'end_date': end.isoformat(),
            }
        ],
        name=shipment_name,
        contact_client_id=contact.id,
    )
    shipment_id = shipment['id']

    equipment_two = await _make_equipment(db_session, test_category)
    created = await async_client.post(
        '/api/v1/bookings/',
        json={
            'project_id': project_id,
            'shipment_id': shipment_id,
            'equipment_id': equipment_two.id,
            'start_date': start.isoformat(),
            'end_date': end.isoformat(),
            'total_amount': 0,
        },
    )
    assert created.status_code == 201, created.text
    expected = {
        'project_id': project_id,
        'project_name': project_name,
        'shipment_id': shipment_id,
        'shipment_name': shipment_name,
        'contact_id': contact.id,
        'contact_name': contact.name,
    }
    _assert_booking_link_fields(created.json(), **expected)
    booking_id = created.json()['id']

    fetched = await async_client.get(f'/api/v1/bookings/{booking_id}')
    assert fetched.status_code == 200, fetched.text
    _assert_booking_link_fields(fetched.json(), **expected)

    listed = await async_client.get('/api/v1/bookings/?page=1&size=100')
    assert listed.status_code == 200, listed.text
    listed_item = next(
        item for item in listed.json()['items'] if item['id'] == booking_id
    )
    _assert_booking_link_fields(listed_item, **expected)

    client_bookings = await async_client.get(
        f'/api/v1/clients/{test_client.id}/bookings'
    )
    assert client_bookings.status_code == 200, client_bookings.text
    client_item = next(
        item for item in client_bookings.json() if item['id'] == booking_id
    )
    _assert_booking_link_fields(client_item, **expected)

    updated = await async_client.put(
        f'/api/v1/bookings/{booking_id}',
        json={
            'start_date': start.isoformat(),
            'end_date': end.isoformat(),
            'quantity': 1,
        },
    )
    assert updated.status_code == 200, updated.text
    _assert_booking_link_fields(updated.json(), **expected)

    patched = await async_client.patch(
        f'/api/v1/bookings/{booking_id}',
        json={'quantity': 1},
    )
    assert patched.status_code == 200, patched.text
    _assert_booking_link_fields(patched.json(), **expected)

    status_changed = await async_client.patch(
        f'/api/v1/bookings/{booking_id}/status',
        json={'booking_status': 'ACTIVE'},
    )
    assert status_changed.status_code == 200, status_changed.text
    _assert_booking_link_fields(status_changed.json(), **expected)

    history = await async_client.get(f'/api/v1/equipment/{equipment_two.id}/bookings')
    assert history.status_code == 200, history.text
    history_item = next(item for item in history.json() if item['id'] == booking_id)
    _assert_booking_link_fields(history_item, **expected)

    history_paginated = await async_client.get(
        f'/api/v1/equipment/{equipment_two.id}/bookings/paginated?page=1&size=100'
    )
    assert history_paginated.status_code == 200, history_paginated.text
    paginated_item = next(
        item for item in history_paginated.json()['items'] if item['id'] == booking_id
    )
    _assert_booking_link_fields(paginated_item, **expected)

    shipment_paginated = await async_client.get(
        f'/api/v1/projects/{project_id}/shipments/{shipment_id}/bookings/paginated'
        '?page=1&size=100'
    )
    assert shipment_paginated.status_code == 200, shipment_paginated.text
    shipment_paginated_item = next(
        item for item in shipment_paginated.json()['items'] if item['id'] == booking_id
    )
    _assert_booking_link_fields(shipment_paginated_item, **expected)


@pytest.mark.asyncio
async def test_contact_change_shows_latest_contact_in_equipment_history(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """History shows the latest shipment contact, including completed rows."""
    contact_a = await _make_client(db_session, 'Story8 Contact A')
    contact_b = await _make_client(db_session, 'Story8 Contact B')
    project = await _create_project_api(
        async_client, test_client.id, f'Story8 Contact Project {uuid4().hex[:6]}'
    )
    project_id = project['id']
    project_name = project['name']
    equipment = await _make_equipment(db_session, test_category)
    equipment_id = equipment.id
    start = _base(0)
    end = start + timedelta(days=2)
    shipment_name = 'Story8 Контактная отгрузка'
    shipment = await _create_shipment_api(
        async_client,
        project_id,
        [
            {
                'equipment_id': equipment.id,
                'start_date': start.isoformat(),
                'end_date': end.isoformat(),
            }
        ],
        name=shipment_name,
        contact_client_id=contact_a.id,
    )
    shipment_id = shipment['id']
    booking_id = shipment['bookings'][0]['id']

    stored_shipment = await db_session.get(Shipment, shipment_id)
    stored_project = await db_session.get(Project, project_id)
    assert stored_shipment is not None and stored_project is not None
    completed_equipment = await _make_equipment(db_session, test_category)
    completed_equipment_id = completed_equipment.id
    completed_booking = await _make_booking(
        db_session,
        stored_project,
        stored_shipment,
        completed_equipment,
        test_client,
        status=BookingStatus.COMPLETED,
        deleted_at=datetime.now(timezone.utc),
        actual_return_date=datetime.now(timezone.utc),
    )
    completed_booking_id = completed_booking.id

    before = await async_client.get(f'/api/v1/bookings/{booking_id}')
    assert before.status_code == 200, before.text
    assert before.json()['contact_client_name'] == contact_a.name

    changed = await async_client.patch(
        f'/api/v1/projects/{project_id}/shipments/{shipment_id}',
        json={'contact_client_id': contact_b.id},
    )
    assert changed.status_code == 200, changed.text
    assert changed.json()['contact_client_name'] == contact_b.name
    # The endpoint used a set-based UPDATE with synchronize_session=False;
    # expire the shared test session so reads see the committed values.
    db_session.expire_all()

    history = await async_client.get(f'/api/v1/equipment/{equipment_id}/bookings')
    assert history.status_code == 200, history.text
    history_item = next(item for item in history.json() if item['id'] == booking_id)
    _assert_booking_link_fields(
        history_item,
        project_id=project_id,
        project_name=project_name,
        shipment_id=shipment_id,
        shipment_name=shipment_name,
        contact_id=contact_b.id,
        contact_name=contact_b.name,
    )

    completed_history = await async_client.get(
        f'/api/v1/equipment/{completed_equipment_id}/bookings'
    )
    assert completed_history.status_code == 200, completed_history.text
    completed_item = next(
        item for item in completed_history.json() if item['id'] == completed_booking_id
    )
    assert completed_item['contact_client_id'] == contact_b.id
    assert completed_item['contact_client_name'] == contact_b.name
    assert completed_item['shipment_name'] == shipment_name
    assert completed_item['project_name'] == project_name

    fetched_completed = await async_client.get(
        f'/api/v1/bookings/{completed_booking_id}'
    )
    assert fetched_completed.status_code == 200, fetched_completed.text
    assert fetched_completed.json()['contact_client_name'] == contact_b.name

    general_after = await async_client.get('/api/v1/bookings/?page=1&size=100')
    assert general_after.status_code == 200, general_after.text
    general_item = next(
        item for item in general_after.json()['items'] if item['id'] == booking_id
    )
    _assert_booking_link_fields(
        general_item,
        project_id=project_id,
        project_name=project_name,
        shipment_id=shipment_id,
        shipment_name=shipment_name,
        contact_id=contact_b.id,
        contact_name=contact_b.name,
    )

    client_after = await async_client.get(f'/api/v1/clients/{test_client.id}/bookings')
    assert client_after.status_code == 200, client_after.text
    client_item = next(item for item in client_after.json() if item['id'] == booking_id)
    _assert_booking_link_fields(
        client_item,
        project_id=project_id,
        project_name=project_name,
        shipment_id=shipment_id,
        shipment_name=shipment_name,
        contact_id=contact_b.id,
        contact_name=contact_b.name,
    )


@pytest.mark.asyncio
async def test_batch_booking_response_includes_link_and_contact_fields(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """Batch-created positions expose the same six response fields."""
    contact = await _make_client(db_session, 'Story8 Batch Contact')
    project = await _create_project_api(
        async_client, test_client.id, f'Story8 Batch Project {uuid4().hex[:6]}'
    )
    project_id = project['id']
    project_name = project['name']
    start = _base(0)
    end = start + timedelta(days=2)
    shipment_name = 'Story8 Батч-отгрузка'
    initial_equipment = await _make_equipment(db_session, test_category)
    shipment = await _create_shipment_api(
        async_client,
        project_id,
        [
            {
                'equipment_id': initial_equipment.id,
                'start_date': start.isoformat(),
                'end_date': end.isoformat(),
            }
        ],
        name=shipment_name,
        contact_client_id=contact.id,
    )
    shipment_id = shipment['id']
    equipment = await _make_equipment(db_session, test_category)

    response = await async_client.post(
        f'/api/v1/bookings/batch?project_id={project_id}&shipment_id={shipment_id}',
        json=[
            {
                'equipment_id': equipment.id,
                'start_date': start.isoformat(),
                'end_date': end.isoformat(),
                'quantity': 1,
            }
        ],
    )
    assert response.status_code == 201, response.text
    payload = response.json()
    assert payload['created_count'] == 1
    _assert_booking_link_fields(
        payload['created_bookings'][0],
        project_id=project_id,
        project_name=project_name,
        shipment_id=shipment_id,
        shipment_name=shipment_name,
        contact_id=contact.id,
        contact_name=contact.name,
    )


@pytest.mark.asyncio
async def test_equipment_history_keeps_completed_and_hides_removed_and_deleted(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """Completed rows stay in history; removed and deleted parents are hidden."""
    main_client = test_client
    contact = await _make_client(db_session, 'Story8 History Contact')
    project = await _make_project(db_session, main_client, name='Story8 Видимость')
    equipment = await _make_equipment(db_session, test_category)

    completed_shipment = await _make_shipment(
        db_session,
        project,
        main_client,
        number=1,
        name='Story8 Завершённая',
        status=ShipmentStatus.COMPLETED,
        contact_client_id=contact.id,
    )
    completed_booking = await _make_booking(
        db_session,
        project,
        completed_shipment,
        equipment,
        main_client,
        status=BookingStatus.COMPLETED,
        deleted_at=datetime.now(timezone.utc),
        actual_return_date=datetime.now(timezone.utc),
    )

    removed_shipment = await _make_shipment(
        db_session,
        project,
        main_client,
        number=2,
        name='Story8 Удалённая позиция',
        status=ShipmentStatus.ACTIVE,
        contact_client_id=contact.id,
    )
    removed_booking = await _make_booking(
        db_session,
        project,
        removed_shipment,
        equipment,
        main_client,
        status=BookingStatus.ACTIVE,
        removed_at=datetime.now(timezone.utc),
        deleted_at=datetime.now(timezone.utc),
    )

    deleted_shipment = await _make_shipment(
        db_session,
        project,
        main_client,
        number=3,
        name='Story8 Удалённая отгрузка',
        status=ShipmentStatus.ACTIVE,
        contact_client_id=contact.id,
        deleted_at=datetime.now(timezone.utc),
    )
    deleted_shipment_booking = await _make_booking(
        db_session,
        project,
        deleted_shipment,
        equipment,
        main_client,
        status=BookingStatus.ACTIVE,
    )

    deleted_project = await _make_project(
        db_session,
        main_client,
        name='Story8 Удалённый проект',
        deleted_at=datetime.now(timezone.utc),
    )
    deleted_project_shipment = await _make_shipment(
        db_session,
        deleted_project,
        main_client,
        number=1,
        name='Story8 Отгрузка удалённого проекта',
        status=ShipmentStatus.ACTIVE,
        contact_client_id=contact.id,
    )
    deleted_project_booking = await _make_booking(
        db_session,
        deleted_project,
        deleted_project_shipment,
        equipment,
        main_client,
        status=BookingStatus.ACTIVE,
    )

    history = await async_client.get(f'/api/v1/equipment/{equipment.id}/bookings')
    assert history.status_code == 200, history.text
    history_ids = {item['id'] for item in history.json()}
    assert completed_booking.id in history_ids
    assert removed_booking.id not in history_ids
    assert deleted_shipment_booking.id not in history_ids
    assert deleted_project_booking.id not in history_ids

    completed_item = next(
        item for item in history.json() if item['id'] == completed_booking.id
    )
    _assert_booking_link_fields(
        completed_item,
        project_id=project.id,
        project_name=project.name,
        shipment_id=completed_shipment.id,
        shipment_name=completed_shipment.name,
        contact_id=contact.id,
        contact_name=contact.name,
    )

    history_paginated = await async_client.get(
        f'/api/v1/equipment/{equipment.id}/bookings/paginated?page=1&size=100'
    )
    assert history_paginated.status_code == 200, history_paginated.text
    paginated_ids = {item['id'] for item in history_paginated.json()['items']}
    assert paginated_ids == {completed_booking.id}

    general = await async_client.get('/api/v1/bookings/?page=1&size=100')
    assert general.status_code == 200, general.text
    general_ids = {item['id'] for item in general.json()['items']}
    assert completed_booking.id not in general_ids
    assert removed_booking.id not in general_ids
    assert deleted_shipment_booking.id not in general_ids
    assert deleted_project_booking.id not in general_ids

    completed_detail = await async_client.get(
        f'/api/v1/bookings/{completed_booking.id}'
    )
    assert completed_detail.status_code == 200, completed_detail.text
    assert completed_detail.json()['shipment_name'] == completed_shipment.name
    assert completed_detail.json()['contact_client_name'] == contact.name
