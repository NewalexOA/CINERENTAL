"""Story 9 — end-to-end acceptance scenarios from acceptance-scenarios.md."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any, cast
from uuid import uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from backend.models import (
    Booking,
    Category,
    Client,
    Equipment,
    EquipmentStatus,
    Project,
    Shipment,
)


def _dt(day: int, hour: int = 10) -> datetime:
    """Future UTC datetime relative to the current clock.

    Day 1 is the base day; subsequent days are offsets from it, so the
    scenarios never turn into past dates as the calendar advances.
    """
    base = (datetime.now(timezone.utc) + timedelta(days=30)).replace(
        hour=10, minute=0, second=0, microsecond=0
    )
    return base + timedelta(days=day - 1, hours=hour - 10)


def _parse(value: str) -> datetime:
    return datetime.fromisoformat(value.replace('Z', '+00:00'))


async def _make_client(
    db_session: AsyncSession,
    name: str,
) -> Client:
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


async def _make_equipment(
    db_session: AsyncSession,
    category: Category,
    name: str,
) -> Equipment:
    equipment = Equipment(
        name=name,
        category_id=category.id,
        barcode=f'BC-{uuid4().hex[:12]}',
        serial_number=f'SN-{uuid4().hex[:10]}',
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
    *,
    start: datetime | None = None,
    end: datetime | None = None,
) -> dict[str, Any]:
    payload: dict[str, Any] = {'name': name, 'client_id': client_id}
    if start is not None and end is not None:
        payload['start_date'] = start.isoformat()
        payload['end_date'] = end.isoformat()
    response = await async_client.post('/api/v1/projects/', json=payload)
    assert response.status_code == 201, response.text
    return cast(dict[str, Any], response.json())


async def _create_shipment(
    async_client: AsyncClient,
    project_id: int,
    name: str,
    bookings: list[dict[str, Any]],
    *,
    contact_client_id: int | None = None,
    start: datetime | None = None,
    end: datetime | None = None,
) -> dict[str, Any]:
    payload: dict[str, Any] = {'name': name, 'bookings': bookings}
    if contact_client_id is not None:
        payload['contact_client_id'] = contact_client_id
    if start is not None and end is not None:
        payload['start_date'] = start.isoformat()
        payload['end_date'] = end.isoformat()
    response = await async_client.post(
        f'/api/v1/projects/{project_id}/shipments', json=payload
    )
    assert response.status_code == 201, response.text
    return cast(dict[str, Any], response.json())


def _position(
    equipment_id: int,
    start: datetime,
    end: datetime,
    *,
    quantity: int = 1,
) -> dict[str, Any]:
    return {
        'equipment_id': equipment_id,
        'start_date': start.isoformat(),
        'end_date': end.isoformat(),
        'quantity': quantity,
    }


def _booking_payload(
    client_id: int,
    project_id: int,
    shipment_id: int,
    equipment_id: int,
    start: datetime,
    end: datetime,
    *,
    quantity: int = 1,
) -> dict[str, Any]:
    return {
        'client_id': client_id,
        'equipment_id': equipment_id,
        'project_id': project_id,
        'shipment_id': shipment_id,
        'start_date': start.isoformat(),
        'end_date': end.isoformat(),
        'total_amount': 0,
        'quantity': quantity,
    }


async def _shipment_detail(
    async_client: AsyncClient, project_id: int, shipment_id: int
) -> dict[str, Any]:
    response = await async_client.get(
        f'/api/v1/projects/{project_id}/shipments/{shipment_id}'
    )
    assert response.status_code == 200, response.text
    return cast(dict[str, Any], response.json())


async def _project_detail(async_client: AsyncClient, project_id: int) -> dict[str, Any]:
    response = await async_client.get(f'/api/v1/projects/{project_id}')
    assert response.status_code == 200, response.text
    return cast(dict[str, Any], response.json())


# ---------------------------------------------------------------------------
# Main example scenario (acceptance-scenarios.md first section)
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_main_acceptance_scenario_two_shipments_dobor_acceptance_contact(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_category: Category,
) -> None:
    """Two shipments, changed client, dobor, acceptance, contact and history."""
    ivan = await _make_client(db_session, 'Story9 Иван')
    anna = await _make_client(db_session, 'Story9 Анна')
    oleg = await _make_client(db_session, 'Story9 Олег')
    elena = await _make_client(db_session, 'Story9 Елена')

    camera1 = await _make_equipment(db_session, test_category, 'Камера 1')
    camera2 = await _make_equipment(db_session, test_category, 'Камера 2')
    tripod2 = await _make_equipment(db_session, test_category, 'Штатив 2')
    lens1 = await _make_equipment(db_session, test_category, 'Объектив добор')
    camera3 = await _make_equipment(db_session, test_category, 'Камера 3')
    tripod3 = await _make_equipment(db_session, test_category, 'Штатив 3')
    lens3 = await _make_equipment(db_session, test_category, 'Объектив 3')

    project_name = f'Съёмка ролика {uuid4().hex[:6]}'
    project = await _create_project(
        async_client,
        ivan.id,
        project_name,
        start=_dt(1),
        end=_dt(12),
    )
    project_id = project['id']

    # 2. Both shipments are created as DRAFT with the default contact Ivan.
    cam1 = await _create_shipment(
        async_client,
        project_id,
        'Камера 1',
        [_position(camera1.id, _dt(1), _dt(5))],
        start=_dt(1),
        end=_dt(5),
    )
    cam2 = await _create_shipment(
        async_client,
        project_id,
        'Камера 2',
        [
            _position(camera2.id, _dt(1), _dt(5)),
            _position(tripod2.id, _dt(1), _dt(5)),
        ],
        start=_dt(1),
        end=_dt(5),
    )
    assert cam1['status'] == 'DRAFT'
    assert cam2['status'] == 'DRAFT'
    assert cam1['contact_client_id'] == ivan.id
    assert cam2['contact_client_id'] == ivan.id
    for shipment in (cam1, cam2):
        activated = await async_client.patch(
            f"/api/v1/projects/{project_id}/shipments/{shipment['id']}",
            json={'status': 'ACTIVE'},
        )
        assert activated.status_code == 200, activated.text
        assert activated.json()['status'] == 'ACTIVE'

    # 3. Change one position period in Cam2; the other position is untouched.
    cam2_camera_booking = next(
        item for item in cam2['bookings'] if item['equipment_id'] == camera2.id
    )
    period_change = await async_client.put(
        f"/api/v1/bookings/{cam2_camera_booking['id']}",
        json={
            'start_date': _dt(1).isoformat(),
            'end_date': _dt(8).isoformat(),
        },
    )
    assert period_change.status_code == 200, period_change.text
    cam2_detail = await _shipment_detail(async_client, project_id, cam2['id'])
    positions = {item['equipment_id']: item for item in cam2_detail['bookings']}
    assert _parse(positions[camera2.id]['end_date']) == _dt(8)
    assert _parse(positions[tripod2.id]['end_date']) == _dt(5)

    # 4. Main client changes to Anna; existing shipments keep Ivan.
    client_change = await async_client.patch(
        f'/api/v1/projects/{project_id}', json={'client_id': anna.id}
    )
    assert client_change.status_code == 200, client_change.text
    project_after = await _project_detail(async_client, project_id)
    assert project_after['client_id'] == anna.id
    for shipment_id in (cam1['id'], cam2['id']):
        detail = await _shipment_detail(async_client, project_id, shipment_id)
        assert detail['contact_client_id'] == ivan.id
        assert all(item['contact_client_id'] == ivan.id for item in detail['bookings'])

    # 5. Dobor lens into Cam2; new shipment Cam3 defaults to Anna, then Oleg.
    add_lens = await async_client.post(
        '/api/v1/bookings/',
        json=_booking_payload(
            anna.id,
            project_id,
            cam2['id'],
            lens1.id,
            _dt(3),
            _dt(8),
        ),
    )
    assert add_lens.status_code == 201, add_lens.text
    assert add_lens.json()['contact_client_id'] == ivan.id

    cam3 = await _create_shipment(
        async_client,
        project_id,
        'Камера 3',
        [
            _position(camera3.id, _dt(3), _dt(10)),
            _position(tripod3.id, _dt(3), _dt(10)),
        ],
        start=_dt(3),
        end=_dt(10),
    )
    assert cam3['contact_client_id'] == anna.id
    assert all(item['contact_client_id'] == anna.id for item in cam3['bookings'])
    oleg_change = await async_client.patch(
        f"/api/v1/projects/{project_id}/shipments/{cam3['id']}",
        json={'contact_client_id': oleg.id},
    )
    assert oleg_change.status_code == 200, oleg_change.text
    assert oleg_change.json()['contact_client_id'] == oleg.id

    # 6. Summary period is 1–10 January, planned period stays 1–12 January.
    project_summary = await _project_detail(async_client, project_id)
    assert _parse(project_summary['summary_start_date']) == _dt(1)
    assert _parse(project_summary['summary_end_date']) == _dt(10)
    assert _parse(project_summary['start_date']) == _dt(1)
    assert _parse(project_summary['end_date']) == _dt(12)

    # Returning a Cam1 position does not mark positions of other shipments.
    cam1_detail = await _shipment_detail(async_client, project_id, cam1['id'])
    cam1_booking_id = cam1_detail['bookings'][0]['id']
    cam1_accept = await async_client.post(
        f"/api/v1/projects/{project_id}/shipments/{cam1['id']}/acceptance",
        json={
            'acceptance_date': _dt(5).isoformat(),
            'accepted_booking_ids': [cam1_booking_id],
            'reverted_booking_ids': [],
        },
    )
    assert cam1_accept.status_code == 200, cam1_accept.text
    for other_shipment_id in (cam2['id'], cam3['id']):
        other = await _shipment_detail(async_client, project_id, other_shipment_id)
        assert all(item.get('actual_return_date') is None for item in other['bookings'])

    # 7. Cam3 contact is Oleg; project main client remains Anna; Cam1 keeps Ivan.
    cam3_detail = await _shipment_detail(async_client, project_id, cam3['id'])
    assert all(item['contact_client_id'] == oleg.id for item in cam3_detail['bookings'])
    assert (await _project_detail(async_client, project_id))['client_id'] == anna.id
    cam1_detail = await _shipment_detail(async_client, project_id, cam1['id'])
    assert all(item['contact_client_id'] == ivan.id for item in cam1_detail['bookings'])

    # 8. Activate Cam3, accept the camera while the tripod is still open,
    # change contact to Elena and add lens. The lens stays open, so the final
    # acceptance of the camera and tripod does not auto-complete the shipment.
    activate_cam3 = await async_client.patch(
        f"/api/v1/projects/{project_id}/shipments/{cam3['id']}",
        json={'status': 'ACTIVE'},
    )
    assert activate_cam3.status_code == 200, activate_cam3.text
    camera3_booking_id = next(
        item['id']
        for item in cam3_detail['bookings']
        if item['equipment_id'] == camera3.id
    )
    tripod3_booking_id = next(
        item['id']
        for item in cam3_detail['bookings']
        if item['equipment_id'] == tripod3.id
    )
    accept_camera = await async_client.post(
        f"/api/v1/projects/{project_id}/shipments/{cam3['id']}/acceptance",
        json={
            'acceptance_date': _dt(5).isoformat(),
            'accepted_booking_ids': [camera3_booking_id],
            'reverted_booking_ids': [],
        },
    )
    assert accept_camera.status_code == 200, accept_camera.text
    assert accept_camera.json()['status'] == 'ACTIVE'

    elena_change = await async_client.patch(
        f"/api/v1/projects/{project_id}/shipments/{cam3['id']}",
        json={'contact_client_id': elena.id},
    )
    assert elena_change.status_code == 200, elena_change.text
    assert all(
        item['contact_client_id'] == elena.id
        for item in elena_change.json()['bookings']
    )
    add_lens3 = await async_client.post(
        '/api/v1/bookings/',
        json=_booking_payload(
            anna.id,
            project_id,
            cam3['id'],
            lens3.id,
            _dt(3),
            _dt(8),
        ),
    )
    assert add_lens3.status_code == 201, add_lens3.text
    assert add_lens3.json()['contact_client_id'] == elena.id

    accept_tripod = await async_client.post(
        f"/api/v1/projects/{project_id}/shipments/{cam3['id']}/acceptance",
        json={
            'acceptance_date': _dt(5).isoformat(),
            'accepted_booking_ids': [camera3_booking_id, tripod3_booking_id],
            'reverted_booking_ids': [],
        },
    )
    assert accept_tripod.status_code == 200, accept_tripod.text
    assert accept_tripod.json()['status'] == 'ACTIVE'

    cam3_final = await _shipment_detail(async_client, project_id, cam3['id'])
    assert cam3_final['status'] == 'ACTIVE'
    assert {item['equipment_id'] for item in cam3_final['bookings']} == {
        camera3.id,
        tripod3.id,
        lens3.id,
    }
    assert all(item['contact_client_id'] == elena.id for item in cam3_final['bookings'])
    for shipment_id in (cam1['id'], cam2['id']):
        detail = await _shipment_detail(async_client, project_id, shipment_id)
        assert all(item['contact_client_id'] == ivan.id for item in detail['bookings'])
    assert (await _project_detail(async_client, project_id))['client_id'] == anna.id

    # 9. Equipment history shows Elena for the Cam3 booking and no Oleg.
    history = await async_client.get(f'/api/v1/equipment/{camera3.id}/bookings')
    assert history.status_code == 200, history.text
    entries = history.json()
    assert len(entries) == 1
    assert entries[0]['shipment_id'] == cam3['id']
    assert entries[0]['contact_client_name'] == 'Story9 Елена'
    assert entries[0]['booking_status'] == 'COMPLETED'
    assert 'Story9 Олег' not in history.text
    final_cam3 = await _shipment_detail(async_client, project_id, cam3['id'])
    camera3_position = next(
        item for item in final_cam3['bookings'] if item['equipment_id'] == camera3.id
    )
    assert camera3_position['actual_return_date'] is not None
    assert camera3_position['booking_status'] == 'COMPLETED'


# ---------------------------------------------------------------------------
# Extension after partial acceptance
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_extension_after_partial_acceptance_keeps_foreign_dates(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_category: Category,
) -> None:
    """Extending the shipment moves only matching unreturned positions."""
    client = await _make_client(db_session, 'Story9 Клиент продления')
    camera = await _make_equipment(db_session, test_category, 'Камера продление')
    tripod = await _make_equipment(db_session, test_category, 'Штатив возврат')
    lens = await _make_equipment(db_session, test_category, 'Объектив свой')

    project = await _create_project(
        async_client, client.id, f'Продление {uuid4().hex[:6]}'
    )
    shipment = await _create_shipment(
        async_client,
        project['id'],
        'Отгрузка №1',
        [
            _position(camera.id, _dt(1), _dt(5)),
            _position(tripod.id, _dt(1), _dt(5)),
            _position(lens.id, _dt(1), _dt(8)),
        ],
        start=_dt(1),
        end=_dt(5),
    )
    shipment_id = shipment['id']
    activated = await async_client.patch(
        f"/api/v1/projects/{project['id']}/shipments/{shipment_id}",
        json={'status': 'ACTIVE'},
    )
    assert activated.status_code == 200, activated.text

    tripod_booking = next(
        item for item in shipment['bookings'] if item['equipment_id'] == tripod.id
    )
    accepted = await async_client.post(
        f"/api/v1/projects/{project['id']}/shipments/{shipment_id}/acceptance",
        json={
            'acceptance_date': _dt(4).isoformat(),
            'accepted_booking_ids': [tripod_booking['id']],
            'reverted_booking_ids': [],
        },
    )
    assert accepted.status_code == 200, accepted.text

    extended = await async_client.patch(
        f"/api/v1/projects/{project['id']}/shipments/{shipment_id}",
        json={
            'start_date': _dt(1).isoformat(),
            'end_date': _dt(7).isoformat(),
        },
    )
    assert extended.status_code == 200, extended.text
    body = extended.json()
    assert body['date_conflicts'] == []
    assert _parse(body['start_date']) == _dt(1)
    assert _parse(body['end_date']) == _dt(7)

    positions = {item['equipment_id']: item for item in body['bookings']}
    assert _parse(positions[camera.id]['start_date']) == _dt(1)
    assert _parse(positions[camera.id]['end_date']) == _dt(7)
    assert _parse(positions[tripod.id]['start_date']) == _dt(1)
    assert _parse(positions[tripod.id]['end_date']) == _dt(5)
    assert _parse(positions[tripod.id]['actual_return_date']) == _dt(4)
    assert _parse(positions[lens.id]['start_date']) == _dt(1)
    assert _parse(positions[lens.id]['end_date']) == _dt(8)

    summary = await _project_detail(async_client, project['id'])
    assert _parse(summary['summary_start_date']) == _dt(1)
    assert _parse(summary['summary_end_date']) == _dt(8)


# ---------------------------------------------------------------------------
# Replacing the only position of a shipment
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_replacing_only_position_keeps_shipment_and_restores_period(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_category: Category,
) -> None:
    """Deleting the only position keeps shipment 1; adding another restores dates."""
    client = await _make_client(db_session, 'Story9 Клиент замены')
    first_camera = await _make_equipment(db_session, test_category, 'Камера А')
    second_camera = await _make_equipment(db_session, test_category, 'Камера Б')

    project_name = f'Замена {uuid4().hex[:6]}'
    project = await _create_project(async_client, client.id, project_name)
    shipment = await _create_shipment(
        async_client,
        project['id'],
        'Камера',
        [_position(first_camera.id, _dt(1), _dt(5))],
        start=_dt(1),
        end=_dt(5),
    )
    shipment_id = shipment['id']
    assert shipment['number'] == 1
    booking_id = shipment['bookings'][0]['id']

    removed = await async_client.delete(f'/api/v1/bookings/{booking_id}')
    assert removed.status_code == 204, removed.text

    after_delete = await _project_detail(async_client, project['id'])
    assert len(after_delete['shipments']) == 1
    kept = after_delete['shipments'][0]
    assert kept['id'] == shipment_id
    assert kept['number'] == 1
    assert kept['name'] == 'Камера'
    assert kept['contact_client_id'] == client.id
    assert _parse(kept['start_date']) == _dt(1)
    assert _parse(kept['end_date']) == _dt(5)
    assert after_delete['summary_start_date'] is None
    assert after_delete['summary_end_date'] is None

    listed = await async_client.get('/api/v1/projects/', params={'query': project_name})
    assert listed.status_code == 200, listed.text
    matched = [item for item in listed.json() if item['id'] == project['id']]
    assert len(matched) == 1
    assert matched[0]['summary_start_date'] is None
    assert matched[0]['summary_end_date'] is None

    added = await async_client.post(
        '/api/v1/bookings/',
        json=_booking_payload(
            client.id,
            project['id'],
            shipment_id,
            second_camera.id,
            _dt(1),
            _dt(5),
        ),
    )
    assert added.status_code == 201, added.text
    assert added.json()['contact_client_id'] == client.id
    assert _parse(added.json()['start_date']) == _dt(1)
    assert _parse(added.json()['end_date']) == _dt(5)

    detail = await _shipment_detail(async_client, project['id'], shipment_id)
    assert [item['equipment_id'] for item in detail['bookings']] == [second_camera.id]
    after_add = await _project_detail(async_client, project['id'])
    assert len(after_add['shipments']) == 1
    assert after_add['shipments'][0]['number'] == 1
    assert _parse(after_add['summary_start_date']) == _dt(1)
    assert _parse(after_add['summary_end_date']) == _dt(5)


# ---------------------------------------------------------------------------
# History after shipment and project deletion
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_history_after_shipment_and_project_deletion(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_category: Category,
    engine: AsyncEngine,
) -> None:
    """Deleted shipment/project disappear from reads but stay soft-deleted in DB."""
    ivan = await _make_client(db_session, 'Story9 Иван история')
    anna = await _make_client(db_session, 'Story9 Анна история')
    camera = await _make_equipment(db_session, test_category, 'Камера история')

    project_name = f'Реклама {uuid4().hex[:6]}'
    project = await _create_project(async_client, ivan.id, project_name)
    project_id = project['id']

    first = await _create_shipment(
        async_client,
        project_id,
        'Первая смена',
        [_position(camera.id, _dt(1), _dt(3))],
        contact_client_id=ivan.id,
        start=_dt(1),
        end=_dt(3),
    )
    completed = await async_client.patch(
        f"/api/v1/projects/{project_id}/shipments/{first['id']}",
        json={'status': 'COMPLETED'},
    )
    assert completed.status_code == 200, completed.text

    duplicate = await _create_shipment(
        async_client,
        project_id,
        'Повторный дубль',
        [_position(camera.id, _dt(4), _dt(6))],
        contact_client_id=anna.id,
        start=_dt(4),
        end=_dt(6),
    )

    history_before = await async_client.get(f'/api/v1/equipment/{camera.id}/bookings')
    assert history_before.status_code == 200, history_before.text
    entries = history_before.json()
    assert {item['shipment_name'] for item in entries} == {
        'Первая смена',
        'Повторный дубль',
    }
    assert all(item['project_id'] == project_id for item in entries)

    # Delete the mistakenly created shipment.
    deleted = await async_client.delete(
        f"/api/v1/projects/{project_id}/shipments/{duplicate['id']}"
    )
    assert deleted.status_code == 200, deleted.text

    history_after = await async_client.get(f'/api/v1/equipment/{camera.id}/bookings')
    assert history_after.status_code == 200, history_after.text
    remaining = history_after.json()
    assert len(remaining) == 1
    assert remaining[0]['shipment_id'] == first['id']
    assert remaining[0]['project_id'] == project_id
    assert remaining[0]['project_name'] == project_name
    assert remaining[0]['shipment_name'] == 'Первая смена'

    project_after_delete = await async_client.get(f'/api/v1/projects/{project_id}')
    assert project_after_delete.status_code == 200, project_after_delete.text
    assert all(
        item['id'] != duplicate['id']
        for item in project_after_delete.json()['shipments']
    )
    deleted_detail = await async_client.get(
        f"/api/v1/projects/{project_id}/shipments/{duplicate['id']}"
    )
    assert deleted_detail.status_code == 404, deleted_detail.text

    bookings_list = await async_client.get(
        '/api/v1/bookings/', params={'equipment_id': camera.id, 'page': 1, 'size': 100}
    )
    assert bookings_list.status_code == 200, bookings_list.text
    listed_ids = {item['id'] for item in bookings_list.json()['items']}
    assert duplicate['bookings'][0]['id'] not in listed_ids

    search = await async_client.get('/api/v1/projects/', params={'query': 'Повторный'})
    assert search.status_code == 200, search.text
    assert all(item['id'] != project_id for item in search.json())

    by_anna = await async_client.get('/api/v1/projects/', params={'client_id': anna.id})
    assert by_anna.status_code == 200, by_anna.text
    assert all(item['id'] != project_id for item in by_anna.json())

    by_ivan = await async_client.get('/api/v1/projects/', params={'client_id': ivan.id})
    assert by_ivan.status_code == 200, by_ivan.text
    assert any(item['id'] == project_id for item in by_ivan.json())

    # Deleting the project hides its bookings from history and lists, but keeps
    # project, shipments, bookings and links in the database.
    project_deleted = await async_client.delete(f'/api/v1/projects/{project_id}')
    assert project_deleted.status_code == 200, project_deleted.text

    history_empty = await async_client.get(f'/api/v1/equipment/{camera.id}/bookings')
    assert history_empty.status_code == 200, history_empty.text
    assert all(item['project_id'] != project_id for item in history_empty.json())

    bookings_after = await async_client.get(
        '/api/v1/bookings/', params={'equipment_id': camera.id, 'page': 1, 'size': 100}
    )
    assert bookings_after.status_code == 200, bookings_after.text
    assert all(
        item['project_id'] != project_id for item in bookings_after.json()['items']
    )

    factory = async_sessionmaker(engine, expire_on_commit=False, autoflush=False)
    async with factory() as check:
        project_row = await check.get(Project, project_id)
        assert project_row is not None
        assert project_row.deleted_at is not None
        shipment_rows = (
            (
                await check.execute(
                    select(Shipment).where(Shipment.project_id == project_id)
                )
            )
            .scalars()
            .all()
        )
        assert len(shipment_rows) == 2
        assert all(row.deleted_at is not None for row in shipment_rows)
        booking_rows = (
            (
                await check.execute(
                    select(Booking).where(Booking.project_id == project_id)
                )
            )
            .scalars()
            .all()
        )
        assert len(booking_rows) == 2
        assert {row.shipment_id for row in booking_rows} == {
            first['id'],
            duplicate['id'],
        }
        assert all(row.deleted_at is not None for row in booking_rows)


# ---------------------------------------------------------------------------
# Search/filter, independent statuses, print and legacy routes
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_search_filter_print_and_legacy_routes(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_category: Category,
) -> None:
    """Search/filter find the project once; print works; old routes are 404."""
    ivan = await _make_client(db_session, 'Story9 Иван поиск')
    alexey = await _make_client(db_session, 'Story9 Алексей поиск')
    first_eq = await _make_equipment(db_session, test_category, 'Камера поиск 1')
    second_eq = await _make_equipment(db_session, test_category, 'Камера поиск 2')

    project_name = f'Реклама Сбер {uuid4().hex[:6]}'
    project = await _create_project(async_client, ivan.id, project_name)
    project_id = project['id']

    first = await _create_shipment(
        async_client,
        project_id,
        'Отгрузка поиск 1',
        [_position(first_eq.id, _dt(1), _dt(3))],
        contact_client_id=ivan.id,
        start=_dt(1),
        end=_dt(3),
    )
    second = await _create_shipment(
        async_client,
        project_id,
        'Отгрузка поиск 2',
        [_position(second_eq.id, _dt(4), _dt(6))],
        contact_client_id=alexey.id,
        start=_dt(4),
        end=_dt(6),
    )
    activate = await async_client.patch(
        f"/api/v1/projects/{project_id}/shipments/{first['id']}",
        json={'status': 'ACTIVE'},
    )
    assert activate.status_code == 200, activate.text

    # Search by shipment name returns the project once.
    search = await async_client.get(
        '/api/v1/projects/', params={'query': 'Отгрузка поиск'}
    )
    assert search.status_code == 200, search.text
    found = [item for item in search.json() if item['id'] == project_id]
    assert len(found) == 1

    # Filters by main client and shipment contact find the project.
    for client_id in (ivan.id, alexey.id):
        filtered = await async_client.get(
            '/api/v1/projects/', params={'client_id': client_id}
        )
        assert filtered.status_code == 200, filtered.text
        assert sum(item['id'] == project_id for item in filtered.json()) == 1

    # Completing shipment 2 does not change the project status.
    complete_second = await async_client.patch(
        f"/api/v1/projects/{project_id}/shipments/{second['id']}",
        json={'status': 'COMPLETED'},
    )
    assert complete_second.status_code == 200, complete_second.text
    assert all(
        item['booking_status'] == 'COMPLETED'
        for item in complete_second.json()['bookings']
    )
    active_projects = await async_client.get(
        '/api/v1/projects/', params={'query': project_name}
    )
    assert active_projects.status_code == 200, active_projects.text
    assert any(item['id'] == project_id for item in active_projects.json())
    completed_projects = await async_client.get(
        '/api/v1/projects/',
        params={'query': project_name, 'project_status': 'COMPLETED'},
    )
    assert completed_projects.status_code == 200, completed_projects.text
    assert all(item['id'] != project_id for item in completed_projects.json())

    # Print of shipment 1 contains only its own equipment and contact.
    printed = await async_client.get(
        f"/api/v1/projects/{project_id}/shipments/{first['id']}/print"
    )
    assert printed.status_code == 200, printed.text
    assert project_name in printed.text
    assert 'Отгрузка поиск 1' in printed.text
    assert 'Камера поиск 1' in printed.text
    assert 'Story9 Иван поиск' in printed.text
    assert 'Отгрузка поиск 2' not in printed.text
    assert 'Камера поиск 2' not in printed.text
    assert 'Story9 Алексей поиск' not in printed.text

    # Legacy project-level routes answer 404.
    legacy_acceptance = await async_client.post(
        f'/api/v1/projects/{project_id}/acceptance',
        json={
            'acceptance_date': _dt(3).isoformat(),
            'accepted_booking_ids': [],
            'reverted_booking_ids': [],
        },
    )
    assert legacy_acceptance.status_code == 404
    assert (
        await async_client.get(f'/api/v1/projects/{project_id}/print')
    ).status_code == 404
    assert (await async_client.get(f'/projects/{project_id}/print')).status_code == 404
    assert (
        await async_client.post(f'/api/v1/projects/{project_id}/bookings/1')
    ).status_code == 404
    assert (
        await async_client.delete(f'/api/v1/projects/{project_id}/bookings/1')
    ).status_code == 404
