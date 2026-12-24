"""Story 7 — deletion of shipments, projects and positions; visibility rules."""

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
    Document,
    DocumentStatus,
    DocumentType,
    Equipment,
    EquipmentStatus,
    PaymentStatus,
    Project,
    Shipment,
    ShipmentStatus,
)
from backend.repositories.equipment import EquipmentRepository
from backend.services.shipment import ShipmentService


def _base(hours: int = 0) -> datetime:
    return (datetime.now(timezone.utc) + timedelta(days=2)).replace(
        microsecond=0
    ) + timedelta(hours=hours)


async def _make_equipment(
    db_session: AsyncSession,
    category: Category,
    *,
    serial_number: str | None = None,
    status: EquipmentStatus = EquipmentStatus.AVAILABLE,
) -> Equipment:
    equipment = Equipment(
        name=f'Story7 equipment {uuid4().hex[:8]}',
        category_id=category.id,
        barcode=f'BC-{uuid4().hex[:12]}',
        serial_number=serial_number or f'SN-{uuid4().hex[:10]}',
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
    name: str | None = None,
    *,
    start: datetime | None = None,
    end: datetime | None = None,
    deleted_at: datetime | None = None,
) -> Project:
    project = Project(
        name=name or f'Story7 project {uuid4().hex[:8]}',
        client_id=client.id,
        start_date=start,
        end_date=end,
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
    start: datetime | None = None,
    end: datetime | None = None,
    deleted_at: datetime | None = None,
) -> Shipment:
    start = start or _base(0)
    end = end or start + timedelta(days=2)
    shipment = Shipment(
        project_id=project.id,
        number=number,
        name=name or f'Отгрузка №{number}',
        contact_client_id=contact_client_id or client.id,
        start_date=start,
        end_date=end,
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
    start: datetime | None = None,
    end: datetime | None = None,
    deleted_at: datetime | None = None,
    removed_at: datetime | None = None,
    actual_return_date: datetime | None = None,
) -> Booking:
    start = start or shipment.start_date
    end = end or shipment.end_date
    booking = Booking(
        client_id=client.id,
        contact_client_id=shipment.contact_client_id,
        equipment_id=equipment.id,
        project_id=project.id,
        shipment_id=shipment.id,
        start_date=start,
        end_date=end,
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


async def _make_document(
    db_session: AsyncSession, client: Client, booking: Booking
) -> Document:
    document = Document(
        client_id=client.id,
        booking_id=booking.id,
        type=DocumentType.CONTRACT,
        status=DocumentStatus.DRAFT,
        title='Договор',
        file_path='/tmp/contract.pdf',
        file_name='contract.pdf',
        file_size=1024,
        mime_type='application/pdf',
    )
    db_session.add(document)
    await db_session.commit()
    await db_session.refresh(document)
    return document


async def _reload(db_session: AsyncSession, instance: Any) -> Any:
    await db_session.refresh(instance)
    return instance


# ---------------------------------------------------------------------------
# Position deletion
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
@pytest.mark.parametrize(
    'booking_status', [BookingStatus.ACTIVE, BookingStatus.OVERDUE]
)
async def test_delete_position_is_soft_same_timestamp_and_releases_equipment(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
    booking_status: BookingStatus,
) -> None:
    """DELETE /bookings/{id} soft-deletes with equal markers and releases."""
    project = await _make_project(db_session, test_client)
    shipment = await _make_shipment(
        db_session, project, test_client, status=ShipmentStatus.ACTIVE
    )
    equipment = await _make_equipment(
        db_session, test_category, status=EquipmentStatus.RENTED
    )
    booking = await _make_booking(
        db_session,
        project,
        shipment,
        equipment,
        test_client,
        status=booking_status,
    )
    document = await _make_document(db_session, test_client, booking)

    response = await async_client.delete(f'/api/v1/bookings/{booking.id}')
    assert response.status_code == 204, response.text

    await _reload(db_session, booking)
    await _reload(db_session, equipment)
    await _reload(db_session, shipment)
    assert booking.deleted_at is not None
    assert booking.removed_from_shipment_at is not None
    assert booking.deleted_at == booking.removed_from_shipment_at
    assert equipment.status == EquipmentStatus.AVAILABLE
    assert shipment.deleted_at is None
    assert shipment.name == 'Отгрузка №1'
    stored_document = await db_session.scalar(
        select(Document).where(Document.id == document.id)
    )
    assert stored_document is not None
    assert stored_document.booking_id == booking.id

    first_deleted_at = booking.deleted_at
    second = await async_client.delete(f'/api/v1/bookings/{booking.id}')
    assert second.status_code == 204, second.text
    await _reload(db_session, booking)
    assert booking.deleted_at == first_deleted_at
    assert booking.removed_from_shipment_at == first_deleted_at


@pytest.mark.asyncio
async def test_delete_position_is_400_in_closed_shipment(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """Deletion in COMPLETED/CANCELLED shipment is rejected without changes."""
    project = await _make_project(db_session, test_client)
    for number, status in enumerate(
        (ShipmentStatus.COMPLETED, ShipmentStatus.CANCELLED), start=1
    ):
        await _reload(db_session, project)
        await _reload(db_session, test_client)
        await _reload(db_session, test_category)
        shipment = await _make_shipment(
            db_session, project, test_client, number=number, status=status
        )
        equipment = await _make_equipment(
            db_session, test_category, status=EquipmentStatus.RENTED
        )
        booking = await _make_booking(
            db_session,
            project,
            shipment,
            equipment,
            test_client,
            status=BookingStatus.ACTIVE,
        )
        response = await async_client.delete(f'/api/v1/bookings/{booking.id}')
        assert response.status_code == 400, response.text
        assert 'shipment_status_forbidden' in response.text
        await _reload(db_session, booking)
        await _reload(db_session, equipment)
        assert booking.deleted_at is None
        assert booking.removed_from_shipment_at is None
        assert equipment.status == EquipmentStatus.RENTED


@pytest.mark.asyncio
async def test_delete_position_missing_or_under_deleted_parent_is_404(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """Missing positions and positions of a deleted shipment are 404."""
    project = await _make_project(db_session, test_client)
    shipment = await _make_shipment(
        db_session,
        project,
        test_client,
        deleted_at=datetime.now(timezone.utc),
    )
    equipment = await _make_equipment(db_session, test_category)
    booking = await _make_booking(db_session, project, shipment, equipment, test_client)
    response = await async_client.delete(f'/api/v1/bookings/{booking.id}')
    assert response.status_code == 404, response.text
    await _reload(db_session, booking)
    assert booking.deleted_at is None
    assert booking.removed_from_shipment_at is None

    missing = await async_client.delete('/api/v1/bookings/999999')
    assert missing.status_code == 404


# ---------------------------------------------------------------------------
# Shipment deletion
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_delete_shipment_marks_only_its_live_positions(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """DELETE /shipments/{id} soft-deletes shipment + its live bookings only."""
    project = await _make_project(db_session, test_client)
    shipment_one = await _make_shipment(
        db_session, project, test_client, number=1, status=ShipmentStatus.ACTIVE
    )
    shipment_two = await _make_shipment(
        db_session, project, test_client, number=2, status=ShipmentStatus.ACTIVE
    )
    live_equipment = await _make_equipment(
        db_session, test_category, status=EquipmentStatus.RENTED
    )
    old_equipment = await _make_equipment(db_session, test_category)
    removed_equipment = await _make_equipment(db_session, test_category)
    other_equipment = await _make_equipment(
        db_session, test_category, status=EquipmentStatus.RENTED
    )

    live_booking = await _make_booking(
        db_session, project, shipment_one, live_equipment, test_client
    )
    live_document = await _make_document(db_session, test_client, live_booking)
    old_time = datetime(2026, 1, 10, 12, 0, tzinfo=timezone.utc)
    previously_deleted = await _make_booking(
        db_session,
        project,
        shipment_one,
        old_equipment,
        test_client,
        status=BookingStatus.COMPLETED,
        deleted_at=old_time,
    )
    removed_time = datetime(2026, 1, 11, 12, 0, tzinfo=timezone.utc)
    removed_booking = await _make_booking(
        db_session,
        project,
        shipment_one,
        removed_equipment,
        test_client,
        status=BookingStatus.COMPLETED,
        deleted_at=removed_time,
        removed_at=removed_time,
    )
    other_booking = await _make_booking(
        db_session, project, shipment_two, other_equipment, test_client
    )

    response = await async_client.delete(
        f'/api/v1/projects/{project.id}/shipments/{shipment_one.id}'
    )
    assert response.status_code == 200, response.text

    await _reload(db_session, shipment_one)
    await _reload(db_session, shipment_two)
    await _reload(db_session, live_booking)
    await _reload(db_session, previously_deleted)
    await _reload(db_session, removed_booking)
    await _reload(db_session, other_booking)
    await _reload(db_session, project)
    await _reload(db_session, live_equipment)

    assert shipment_one.deleted_at is not None
    assert shipment_two.deleted_at is None
    assert project.deleted_at is None
    assert live_booking.deleted_at is not None
    assert live_booking.removed_from_shipment_at is None
    assert previously_deleted.deleted_at == old_time
    assert removed_booking.deleted_at == removed_time
    assert removed_booking.removed_from_shipment_at == removed_time
    assert other_booking.deleted_at is None
    assert other_booking.removed_from_shipment_at is None
    # Shipment deletion does not release equipment (AD-2).
    assert live_equipment.status == EquipmentStatus.RENTED
    assert (
        await db_session.scalar(select(Document).where(Document.id == live_document.id))
        is not None
    )

    shipment_list = await async_client.get(f'/api/v1/projects/{project.id}/shipments')
    assert shipment_list.status_code == 200, shipment_list.text
    assert [item['id'] for item in shipment_list.json()] == [shipment_two.id]
    assert shipment_one.id not in {item['id'] for item in shipment_list.json()}

    first_shipment_deleted_at = shipment_one.deleted_at
    first_booking_deleted_at = live_booking.deleted_at
    repeated = await async_client.delete(
        f'/api/v1/projects/{project.id}/shipments/{shipment_one.id}'
    )
    assert repeated.status_code == 200, repeated.text
    await _reload(db_session, shipment_one)
    await _reload(db_session, live_booking)
    assert shipment_one.deleted_at == first_shipment_deleted_at
    assert live_booking.deleted_at == first_booking_deleted_at


@pytest.mark.asyncio
async def test_delete_shipment_missing_or_foreign_is_404(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
) -> None:
    """Foreign and missing shipments answer 404."""
    project = await _make_project(db_session, test_client)
    other_project = await _make_project(db_session, test_client)
    shipment = await _make_shipment(db_session, project, test_client, number=1)

    project_id = project.id
    other_project_id = other_project.id
    shipment_id = shipment.id
    foreign = await async_client.delete(
        f'/api/v1/projects/{other_project_id}/shipments/{shipment_id}'
    )
    assert foreign.status_code == 404, foreign.text

    missing = await async_client.delete(
        f'/api/v1/projects/{project_id}/shipments/999999'
    )
    assert missing.status_code == 404, missing.text

    await _reload(db_session, shipment)
    assert shipment.deleted_at is None


# ---------------------------------------------------------------------------
# Project deletion
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_delete_project_soft_deletes_live_children_atomically(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """DELETE /projects/{id} marks project, live shipments and live bookings."""
    project = await _make_project(db_session, test_client)
    active_shipment = await _make_shipment(
        db_session, project, test_client, number=1, status=ShipmentStatus.ACTIVE
    )
    cancelled_shipment = await _make_shipment(
        db_session, project, test_client, number=2, status=ShipmentStatus.CANCELLED
    )
    old_shipment_time = datetime(2026, 2, 1, 9, 0, tzinfo=timezone.utc)
    deleted_shipment = await _make_shipment(
        db_session,
        project,
        test_client,
        number=3,
        status=ShipmentStatus.COMPLETED,
        deleted_at=old_shipment_time,
    )
    equipment_one = await _make_equipment(
        db_session, test_category, status=EquipmentStatus.RENTED
    )
    equipment_two = await _make_equipment(
        db_session, test_category, status=EquipmentStatus.RENTED
    )
    equipment_three = await _make_equipment(db_session, test_category)
    old_booking_time = datetime(2026, 2, 2, 9, 0, tzinfo=timezone.utc)

    live_booking = await _make_booking(
        db_session, project, active_shipment, equipment_one, test_client
    )
    document = await _make_document(db_session, test_client, live_booking)
    cancelled_booking = await _make_booking(
        db_session,
        project,
        cancelled_shipment,
        equipment_two,
        test_client,
        status=BookingStatus.CANCELLED,
    )
    old_deleted_booking = await _make_booking(
        db_session,
        project,
        active_shipment,
        equipment_three,
        test_client,
        status=BookingStatus.COMPLETED,
        deleted_at=old_booking_time,
    )
    deleted_shipment_booking = await _make_booking(
        db_session,
        project,
        deleted_shipment,
        equipment_three,
        test_client,
        status=BookingStatus.COMPLETED,
        deleted_at=old_booking_time,
    )

    response = await async_client.delete(f'/api/v1/projects/{project.id}')
    assert response.status_code == 200, response.text
    assert response.json() is True

    await _reload(db_session, project)
    await _reload(db_session, active_shipment)
    await _reload(db_session, cancelled_shipment)
    await _reload(db_session, deleted_shipment)
    await _reload(db_session, live_booking)
    await _reload(db_session, cancelled_booking)
    await _reload(db_session, old_deleted_booking)
    await _reload(db_session, deleted_shipment_booking)
    await _reload(db_session, equipment_one)
    await _reload(db_session, equipment_two)

    assert project.deleted_at is not None
    assert active_shipment.deleted_at is not None
    assert cancelled_shipment.deleted_at is not None
    assert deleted_shipment.deleted_at == old_shipment_time
    assert live_booking.deleted_at is not None
    assert live_booking.removed_from_shipment_at is None
    assert cancelled_booking.deleted_at is not None
    assert cancelled_booking.removed_from_shipment_at is None
    assert old_deleted_booking.deleted_at == old_booking_time
    assert deleted_shipment_booking.deleted_at == old_booking_time
    # Equipment is not released and documents are preserved.
    assert equipment_one.status == EquipmentStatus.RENTED
    assert equipment_two.status == EquipmentStatus.RENTED
    assert (
        await db_session.scalar(select(Document).where(Document.id == document.id))
        is not None
    )

    # Visibility: project and its shipments are gone from reads.
    assert (await async_client.get(f'/api/v1/projects/{project.id}')).status_code == 404
    assert (
        await async_client.get(f'/api/v1/projects/{project.id}/shipments')
    ).status_code == 404
    # Repeated deletion is idempotent and keeps timestamps.
    first_project_deleted_at = project.deleted_at
    first_live_booking_deleted_at = live_booking.deleted_at
    repeated = await async_client.delete(f'/api/v1/projects/{project.id}')
    assert repeated.status_code == 200, repeated.text
    assert repeated.json() is True
    await _reload(db_session, project)
    await _reload(db_session, live_booking)
    assert project.deleted_at == first_project_deleted_at
    assert live_booking.deleted_at == first_live_booking_deleted_at

    missing = await async_client.delete('/api/v1/projects/999999')
    assert missing.status_code == 404


# ---------------------------------------------------------------------------
# Numbering, last position
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_deleted_shipment_number_is_not_reused(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """After deleting shipment #2 the next shipment gets number 4."""
    project = await _make_project(db_session, test_client)
    for number in (1, 2, 3):
        await _make_shipment(db_session, project, test_client, number=number)
    second = await db_session.scalar(
        select(Shipment).where(Shipment.project_id == project.id, Shipment.number == 2)
    )
    assert second is not None
    deleted = await async_client.delete(
        f'/api/v1/projects/{project.id}/shipments/{second.id}'
    )
    assert deleted.status_code == 200, deleted.text

    equipment = await _make_equipment(db_session, test_category)
    start = _base(0)
    response = await async_client.post(
        f'/api/v1/projects/{project.id}/shipments',
        json={
            'bookings': [
                {
                    'equipment_id': equipment.id,
                    'start_date': start.isoformat(),
                    'end_date': (start + timedelta(days=2)).isoformat(),
                }
            ]
        },
    )
    assert response.status_code == 201, response.text
    created = response.json()
    assert created['number'] == 4
    assert created['name'] == 'Отгрузка №4'


@pytest.mark.asyncio
async def test_delete_last_position_keeps_shipment_attributes(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """Deleting the only position keeps shipment attributes and hides summary."""
    project_response = await async_client.post(
        '/api/v1/projects/',
        json={
            'name': f'Story7 last position {uuid4().hex[:6]}',
            'client_id': test_client.id,
        },
    )
    assert project_response.status_code == 201, project_response.text
    project_id = project_response.json()['id']

    equipment = await _make_equipment(db_session, test_category)
    start = _base(24)
    end = _base(96)
    created_response = await async_client.post(
        f'/api/v1/projects/{project_id}/shipments',
        json={
            'name': 'Камера',
            'start_date': start.isoformat(),
            'end_date': end.isoformat(),
            'bookings': [
                {
                    'equipment_id': equipment.id,
                    'start_date': start.isoformat(),
                    'end_date': end.isoformat(),
                }
            ],
        },
    )
    assert created_response.status_code == 201, created_response.text
    created = created_response.json()
    shipment_id = created['id']
    booking_id = created['bookings'][0]['id']

    deleted = await async_client.delete(f'/api/v1/bookings/{booking_id}')
    assert deleted.status_code == 204, deleted.text

    detail = await async_client.get(
        f'/api/v1/projects/{project_id}/shipments/{shipment_id}'
    )
    assert detail.status_code == 200, detail.text
    shipment_data = detail.json()
    assert shipment_data['number'] == 1
    assert shipment_data['name'] == 'Камера'
    assert shipment_data['contact_client_id'] == test_client.id
    assert shipment_data['bookings'] == []
    assert shipment_data['start_date'] is not None
    assert shipment_data['end_date'] is not None

    project_data = (await async_client.get(f'/api/v1/projects/{project_id}')).json()
    assert project_data['summary_start_date'] is None
    assert project_data['summary_end_date'] is None
    assert [item['id'] for item in project_data['shipments']] == [shipment_id]

    # Equipment can be added back to the same shipment without changing number.
    new_equipment = await _make_equipment(db_session, test_category)
    added = await async_client.post(
        '/api/v1/bookings/',
        json={
            'project_id': project_id,
            'shipment_id': shipment_id,
            'equipment_id': new_equipment.id,
            'start_date': start.isoformat(),
            'end_date': end.isoformat(),
            'total_amount': 0,
        },
    )
    assert added.status_code == 201, added.text
    project_after = (await async_client.get(f'/api/v1/projects/{project_id}')).json()
    assert project_after['summary_start_date'] is not None
    assert project_after['summary_end_date'] is not None
    assert len(project_after['shipments']) == 1
    assert project_after['shipments'][0]['number'] == 1


# ---------------------------------------------------------------------------
# Visibility
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_visibility_hides_deleted_and_removed_across_reads(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """Deleted/removed records are hidden in lists, history and search."""
    main_client = test_client
    duplicate_contact = await _make_client(db_session, 'Анна Дубль')
    project = await _make_project(db_session, main_client, name='Реклама Story7')
    equipment = await _make_equipment(db_session, test_category)

    completed_shipment = await _make_shipment(
        db_session,
        project,
        main_client,
        number=1,
        name='Первая смена',
        status=ShipmentStatus.COMPLETED,
    )
    completed_booking = await _make_booking(
        db_session,
        project,
        completed_shipment,
        equipment,
        main_client,
        status=BookingStatus.COMPLETED,
        actual_return_date=completed_shipment.start_date + timedelta(days=1),
        deleted_at=datetime.now(timezone.utc),
    )
    duplicate_shipment = await _make_shipment(
        db_session,
        project,
        main_client,
        number=2,
        name='Повторный дубль',
        status=ShipmentStatus.ACTIVE,
        contact_client_id=duplicate_contact.id,
    )
    duplicate_booking = await _make_booking(
        db_session,
        project,
        duplicate_shipment,
        equipment,
        main_client,
        status=BookingStatus.ACTIVE,
    )
    deleted = await async_client.delete(
        f'/api/v1/projects/{project.id}/shipments/{duplicate_shipment.id}'
    )
    assert deleted.status_code == 200, deleted.text

    active_shipment = await _make_shipment(
        db_session,
        project,
        main_client,
        number=3,
        name='Живая отгрузка',
        status=ShipmentStatus.ACTIVE,
    )
    live_booking = await _make_booking(
        db_session,
        project,
        active_shipment,
        equipment,
        main_client,
        status=BookingStatus.ACTIVE,
    )
    removed_booking = await _make_booking(
        db_session,
        project,
        active_shipment,
        equipment,
        main_client,
        status=BookingStatus.ACTIVE,
        removed_at=datetime.now(timezone.utc),
    )

    # Equipment history keeps completed positions, hides removed/deleted ones.
    history = await async_client.get(f'/api/v1/equipment/{equipment.id}/bookings')
    assert history.status_code == 200, history.text
    history_ids = {item['id'] for item in history.json()}
    assert completed_booking.id in history_ids
    assert live_booking.id in history_ids
    assert duplicate_booking.id not in history_ids
    assert removed_booking.id not in history_ids

    history_page = await async_client.get(
        f'/api/v1/equipment/{equipment.id}/bookings/paginated'
    )
    assert history_page.status_code == 200, history_page.text
    page_ids = {item['id'] for item in history_page.json()['items']}
    assert completed_booking.id in page_ids
    assert live_booking.id in page_ids
    assert duplicate_booking.id not in page_ids
    assert removed_booking.id not in page_ids

    # General bookings list hides bookings.deleted_at and removed positions.
    general = await async_client.get('/api/v1/bookings/')
    assert general.status_code == 200, general.text
    general_ids = {item['id'] for item in general.json()['items']}
    assert live_booking.id in general_ids
    assert completed_booking.id not in general_ids
    assert duplicate_booking.id not in general_ids
    assert removed_booking.id not in general_ids

    # Search/filter ignore the deleted shipment and its contact.
    by_deleted_name = await async_client.get(
        '/api/v1/projects/', params={'query': 'Повторный'}
    )
    assert by_deleted_name.status_code == 200, by_deleted_name.text
    assert project.id not in {item['id'] for item in by_deleted_name.json()}

    by_project_name = await async_client.get(
        '/api/v1/projects/', params={'query': 'Реклама Story7'}
    )
    assert project.id in {item['id'] for item in by_project_name.json()}

    by_deleted_contact = await async_client.get(
        '/api/v1/projects/', params={'client_id': duplicate_contact.id}
    )
    assert project.id not in {item['id'] for item in by_deleted_contact.json()}

    by_main_client = await async_client.get(
        '/api/v1/projects/', params={'client_id': main_client.id}
    )
    assert project.id in {item['id'] for item in by_main_client.json()}

    # Project card lists only live shipments and live positions.
    project_card = await async_client.get(f'/api/v1/projects/{project.id}')
    assert project_card.status_code == 200, project_card.text
    card = project_card.json()
    assert [item['id'] for item in card['shipments']] == [
        completed_shipment.id,
        active_shipment.id,
    ]
    assert [item['id'] for item in card['bookings']] == [live_booking.id]

    # Deleted shipment detail is 404; removed position detail is 404.
    deleted_detail = await async_client.get(
        f'/api/v1/projects/{project.id}/shipments/{duplicate_shipment.id}'
    )
    assert deleted_detail.status_code == 404
    removed_detail = await async_client.get(f'/api/v1/bookings/{removed_booking.id}')
    assert removed_detail.status_code == 404
    # Completed/cancelled positions of a live shipment remain readable (AD-14),
    # while positions of a deleted shipment are 404.
    completed_detail = await async_client.get(
        f'/api/v1/bookings/{completed_booking.id}'
    )
    assert completed_detail.status_code == 200, completed_detail.text
    duplicate_detail = await async_client.get(
        f'/api/v1/bookings/{duplicate_booking.id}'
    )
    assert duplicate_detail.status_code == 404


@pytest.mark.asyncio
async def test_deleted_project_is_hidden_from_all_reads_and_availability(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """Deleted project disappears from search/history and frees availability."""
    project_name = f'Удалённый проект {uuid4().hex[:6]}'
    project = await _make_project(db_session, test_client, name=project_name)
    shipment = await _make_shipment(
        db_session, project, test_client, number=1, status=ShipmentStatus.ACTIVE
    )
    equipment = await _make_equipment(db_session, test_category)
    booking = await _make_booking(
        db_session,
        project,
        shipment,
        equipment,
        test_client,
        status=BookingStatus.CONFIRMED,
    )
    start, end = shipment.start_date, shipment.end_date
    equipment_repo = EquipmentRepository(db_session)
    assert await equipment_repo.check_availability(equipment.id, start, end) is False

    deleted = await async_client.delete(f'/api/v1/projects/{project.id}')
    assert deleted.status_code == 200, deleted.text

    by_name = await async_client.get(
        '/api/v1/projects/', params={'query': project_name}
    )
    assert by_name.status_code == 200, by_name.text
    assert project.id not in {item['id'] for item in by_name.json()}

    history = await async_client.get(f'/api/v1/equipment/{equipment.id}/bookings')
    assert booking.id not in {item['id'] for item in history.json()}

    general = await async_client.get('/api/v1/bookings/')
    assert booking.id not in {item['id'] for item in general.json()['items']}

    assert (await async_client.get(f'/api/v1/projects/{project.id}')).status_code == 404
    assert (
        await async_client.get(f'/api/v1/projects/{project.id}/shipments')
    ).status_code == 404
    assert (await async_client.get(f'/api/v1/bookings/{booking.id}')).status_code == 404
    assert await equipment_repo.check_availability(equipment.id, start, end) is True


@pytest.mark.asyncio
async def test_removed_position_and_deleted_shipment_release_availability(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """Explicitly removed positions and deleted shipments do not block bookings."""
    project = await _make_project(db_session, test_client)
    equipment = await _make_equipment(
        db_session, test_category, serial_number=f'SN-AVAIL-{uuid4().hex[:8]}'
    )
    equipment_repo = EquipmentRepository(db_session)

    first_shipment = await _make_shipment(
        db_session, project, test_client, number=1, status=ShipmentStatus.ACTIVE
    )
    first_booking = await _make_booking(
        db_session,
        project,
        first_shipment,
        equipment,
        test_client,
        status=BookingStatus.CONFIRMED,
    )
    assert (
        await equipment_repo.check_availability(
            equipment.id, first_booking.start_date, first_booking.end_date
        )
        is False
    )
    deleted_position = await async_client.delete(f'/api/v1/bookings/{first_booking.id}')
    assert deleted_position.status_code == 204, deleted_position.text
    assert (
        await equipment_repo.check_availability(
            equipment.id, first_booking.start_date, first_booking.end_date
        )
        is True
    )

    second_shipment = await _make_shipment(
        db_session, project, test_client, number=2, status=ShipmentStatus.ACTIVE
    )
    second_booking = await _make_booking(
        db_session,
        project,
        second_shipment,
        equipment,
        test_client,
        status=BookingStatus.CONFIRMED,
    )
    assert (
        await equipment_repo.check_availability(
            equipment.id, second_booking.start_date, second_booking.end_date
        )
        is False
    )
    deleted_shipment = await async_client.delete(
        f'/api/v1/projects/{project.id}/shipments/{second_shipment.id}'
    )
    assert deleted_shipment.status_code == 200, deleted_shipment.text
    assert (
        await equipment_repo.check_availability(
            equipment.id, second_booking.start_date, second_booking.end_date
        )
        is True
    )


# ---------------------------------------------------------------------------
# Review follow-up coverage
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_delete_position_boundary_ids_and_deleted_project(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """Zero IDs are 400 and a position under a deleted project is 404."""
    zero = await async_client.delete('/api/v1/bookings/0')
    assert zero.status_code == 400, zero.text

    project = await _make_project(
        db_session,
        test_client,
        deleted_at=datetime.now(timezone.utc),
    )
    shipment = await _make_shipment(
        db_session, project, test_client, number=1, status=ShipmentStatus.ACTIVE
    )
    equipment = await _make_equipment(db_session, test_category)
    booking = await _make_booking(db_session, project, shipment, equipment, test_client)
    response = await async_client.delete(f'/api/v1/bookings/{booking.id}')
    assert response.status_code == 404, response.text
    await _reload(db_session, booking)
    assert booking.deleted_at is None
    assert booking.removed_from_shipment_at is None


@pytest.mark.asyncio
async def test_delete_position_in_draft_shipment_and_preserves_removed_marker(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """DRAFT positions delete cleanly without release; removed marker kept."""
    project = await _make_project(db_session, test_client)
    shipment = await _make_shipment(
        db_session, project, test_client, number=1, status=ShipmentStatus.BOOKED
    )
    equipment = await _make_equipment(
        db_session, test_category, status=EquipmentStatus.AVAILABLE
    )
    booking = await _make_booking(
        db_session,
        project,
        shipment,
        equipment,
        test_client,
        status=BookingStatus.PENDING,
    )
    response = await async_client.delete(f'/api/v1/bookings/{booking.id}')
    assert response.status_code == 204, response.text
    await _reload(db_session, booking)
    await _reload(db_session, equipment)
    assert booking.deleted_at is not None
    assert booking.removed_from_shipment_at == booking.deleted_at
    assert equipment.status == EquipmentStatus.AVAILABLE

    detail = await async_client.get(
        f'/api/v1/projects/{project.id}/shipments/{shipment.id}'
    )
    assert detail.status_code == 200, detail.text
    assert detail.json()['bookings'] == []

    # A position with a pre-existing explicit removal marker stays untouched
    # on repeated DELETE and keeps its marker.
    removed_time = datetime(2026, 3, 1, 12, 0, tzinfo=timezone.utc)
    removed_equipment = await _make_equipment(db_session, test_category)
    removed_booking = await _make_booking(
        db_session,
        project,
        shipment,
        removed_equipment,
        test_client,
        status=BookingStatus.PENDING,
        removed_at=removed_time,
    )
    repeated = await async_client.delete(f'/api/v1/bookings/{removed_booking.id}')
    assert repeated.status_code == 204, repeated.text
    await _reload(db_session, removed_booking)
    assert removed_booking.removed_from_shipment_at == removed_time
    assert removed_booking.deleted_at is None
    again = await async_client.delete(f'/api/v1/bookings/{removed_booking.id}')
    assert again.status_code == 204, again.text
    await _reload(db_session, removed_booking)
    assert removed_booking.removed_from_shipment_at == removed_time
    assert removed_booking.deleted_at is None


@pytest.mark.asyncio
async def test_delete_shipment_boundary_ids_and_deleted_project(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
) -> None:
    """Zero IDs are 400 and a shipment of a deleted project is 404."""
    project = await _make_project(db_session, test_client)
    shipment = await _make_shipment(db_session, project, test_client, number=1)

    zero_project = await async_client.delete(
        f'/api/v1/projects/0/shipments/{shipment.id}'
    )
    assert zero_project.status_code == 400, zero_project.text
    zero_shipment = await async_client.delete(
        f'/api/v1/projects/{project.id}/shipments/0'
    )
    assert zero_shipment.status_code == 400, zero_shipment.text

    deleted_project = await _make_project(
        db_session,
        test_client,
        deleted_at=datetime.now(timezone.utc),
    )
    live_shipment = await _make_shipment(
        db_session, deleted_project, test_client, number=1
    )
    response = await async_client.delete(
        f'/api/v1/projects/{deleted_project.id}/shipments/{live_shipment.id}'
    )
    assert response.status_code == 404, response.text
    await _reload(db_session, live_shipment)
    assert live_shipment.deleted_at is None


@pytest.mark.asyncio
async def test_equipment_availability_and_list_queries_after_deletions(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """Removed positions and deleted shipments/projects free equipment lists."""
    equipment = await _make_equipment(
        db_session, test_category, status=EquipmentStatus.AVAILABLE
    )
    repo = EquipmentRepository(db_session)
    project = await _make_project(db_session, test_client)
    start = _base(10)
    end = start + timedelta(days=2)
    start_shifted = start + timedelta(hours=1)
    end_shifted = end + timedelta(hours=1)

    async def assert_available(expected: bool, s: datetime, e: datetime) -> None:
        assert await repo.check_availability(equipment.id, s, e) is expected
        available_ids = {item.id for item in await repo.get_available(s, e)}
        equipment_list_ids = {
            item.id
            for item in await repo.get_equipment_list(available_from=s, available_to=e)
        }
        list_ids = {
            item.id for item in await repo.get_list(available_from=s, available_to=e)
        }
        page_ids = {
            item.id
            for item in (
                await db_session.execute(
                    repo.get_paginatable_query(available_from=s, available_to=e)
                )
            )
            .unique()
            .scalars()
            .all()
        }
        count_ids = {
            item.id
            for item in (
                await db_session.execute(
                    repo.get_count_query(available_from=s, available_to=e)
                )
            )
            .scalars()
            .all()
        }
        if expected:
            assert equipment.id in available_ids
            assert equipment.id in equipment_list_ids
            assert equipment.id in list_ids
            assert equipment.id in page_ids
            assert equipment.id in count_ids
        else:
            assert equipment.id not in available_ids
            assert equipment.id not in equipment_list_ids
            assert equipment.id not in list_ids
            assert equipment.id not in page_ids
            assert equipment.id not in count_ids

    shipment = await _make_shipment(
        db_session,
        project,
        test_client,
        number=1,
        status=ShipmentStatus.ACTIVE,
        start=start,
        end=end,
    )
    first = await _make_booking(
        db_session,
        project,
        shipment,
        equipment,
        test_client,
        status=BookingStatus.CONFIRMED,
        start=start,
        end=end,
    )
    await assert_available(False, start_shifted, end_shifted)
    deleted_position = await async_client.delete(f'/api/v1/bookings/{first.id}')
    assert deleted_position.status_code == 204, deleted_position.text
    await assert_available(True, start_shifted, end_shifted)

    second_shipment = await _make_shipment(
        db_session,
        project,
        test_client,
        number=2,
        status=ShipmentStatus.ACTIVE,
        start=start,
        end=end,
    )
    await _make_booking(
        db_session,
        project,
        second_shipment,
        equipment,
        test_client,
        status=BookingStatus.CONFIRMED,
        start=start,
        end=end,
    )
    await assert_available(False, start_shifted, end_shifted)
    deleted_shipment = await async_client.delete(
        f'/api/v1/projects/{project.id}/shipments/{second_shipment.id}'
    )
    assert deleted_shipment.status_code == 200, deleted_shipment.text
    await assert_available(True, start_shifted, end_shifted)

    other_project = await _make_project(db_session, test_client)
    other_shipment = await _make_shipment(
        db_session,
        other_project,
        test_client,
        number=1,
        status=ShipmentStatus.ACTIVE,
        start=start,
        end=end,
    )
    await _make_booking(
        db_session,
        other_project,
        other_shipment,
        equipment,
        test_client,
        status=BookingStatus.CONFIRMED,
        start=start,
        end=end,
    )
    await assert_available(False, start_shifted, end_shifted)
    deleted_project = await async_client.delete(f'/api/v1/projects/{other_project.id}')
    assert deleted_project.status_code == 200, deleted_project.text
    await assert_available(True, start_shifted, end_shifted)


@pytest.mark.asyncio
async def test_client_bookings_count_counts_only_visible_bookings(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_category: Category,
) -> None:
    """GET /clients/ counts only bookings visible per AD-14."""
    client = await _make_client(db_session, f'Visible count {uuid4().hex[:6]}')
    equipment = await _make_equipment(db_session, test_category)
    project = await _make_project(db_session, client)
    shipment = await _make_shipment(db_session, project, client, number=1)
    await _make_booking(db_session, project, shipment, equipment, client)

    deleted_booking_time = datetime.now(timezone.utc)
    await _make_booking(
        db_session,
        project,
        shipment,
        equipment,
        client,
        deleted_at=deleted_booking_time,
    )
    await _make_booking(
        db_session,
        project,
        shipment,
        equipment,
        client,
        removed_at=deleted_booking_time,
    )
    deleted_shipment = await _make_shipment(
        db_session,
        project,
        client,
        number=2,
        deleted_at=deleted_booking_time,
    )
    await _make_booking(db_session, project, deleted_shipment, equipment, client)
    deleted_project = await _make_project(
        db_session, client, deleted_at=deleted_booking_time
    )
    deleted_project_shipment = await _make_shipment(
        db_session, deleted_project, client, number=1
    )
    await _make_booking(
        db_session, deleted_project, deleted_project_shipment, equipment, client
    )

    response = await async_client.get('/api/v1/clients/', params={'limit': 1000})
    assert response.status_code == 200, response.text
    found = [item for item in response.json() if item['id'] == client.id]
    assert len(found) == 1
    assert found[0]['bookings_count'] == 1


@pytest.mark.asyncio
async def test_delete_shipment_endpoint_hides_unexpected_error_details(
    async_client: AsyncClient,
    test_project: Project,
    test_shipment: Shipment,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Unexpected errors answer a generic 500 without leaking exception text."""

    async def failing_delete(self: Any, project_id: int, shipment_id: int) -> bool:
        raise RuntimeError('secret internal failure')

    monkeypatch.setattr(ShipmentService, 'delete_shipment', failing_delete)
    response = await async_client.delete(
        f'/api/v1/projects/{test_project.id}/shipments/{test_shipment.id}'
    )
    assert response.status_code == 500, response.text
    assert response.json()['detail'] == 'Error deleting shipment'
    assert 'secret internal failure' not in response.text
