"""Integration tests for booking mutation transaction boundaries."""

from datetime import datetime, timedelta, timezone
from decimal import Decimal
from typing import Optional
from unittest.mock import AsyncMock, patch

import pytest
from fastapi import status
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from backend.models import (
    Booking,
    BookingStatus,
    Client,
    Equipment,
    EquipmentStatus,
    PaymentStatus,
    Project,
    Shipment,
)
from backend.repositories.booking import BookingRepository
from backend.services.booking import BookingService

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


def _create_booking_payload(
    test_client: Client,
    test_equipment: Equipment,
    test_project: Project,
    test_shipment: Shipment,
) -> dict:
    """Build a valid POST /api/v1/bookings/ payload."""
    start_date = datetime.now(timezone.utc) + timedelta(days=1)
    return {
        'client_id': test_client.id,
        'equipment_id': test_equipment.id,
        'project_id': test_project.id,
        'shipment_id': test_shipment.id,
        'start_date': start_date.isoformat(),
        'end_date': (start_date + timedelta(days=3)).isoformat(),
        'total_amount': 300.00,
    }


async def _create_pending_booking(
    db_session: AsyncSession,
    test_client: Client,
    test_equipment: Equipment,
    test_project: Project,
    test_shipment: Shipment,
    booking_status: BookingStatus = BookingStatus.PENDING,
    payment_status: PaymentStatus = PaymentStatus.PENDING,
) -> Booking:
    """Create a booking directly in the DB with explicit statuses."""
    start_date = datetime.now(timezone.utc) + timedelta(days=1)
    booking = Booking(
        client_id=test_client.id,
        equipment_id=test_equipment.id,
        project_id=test_project.id,
        shipment_id=test_shipment.id,
        contact_client_id=test_client.id,
        start_date=start_date,
        end_date=start_date + timedelta(days=2),
        booking_status=booking_status,
        payment_status=payment_status,
        quantity=1,
        total_amount=Decimal('300.00'),
        deposit_amount=Decimal('60.00'),
    )
    db_session.add(booking)
    await db_session.commit()
    await db_session.refresh(booking)
    return booking


async def _load_booking(
    engine: AsyncEngine,
    booking_id: int,
) -> Optional[Booking]:
    """Read booking state in a fresh PostgreSQL session."""
    session_factory = async_sessionmaker(engine)
    async with session_factory() as session:
        return await session.get(Booking, booking_id)


async def _load_equipment(
    engine: AsyncEngine,
    equipment_id: int,
) -> Optional[Equipment]:
    """Read equipment state in a fresh PostgreSQL session."""
    session_factory = async_sessionmaker(engine)
    async with session_factory() as session:
        return await session.get(Equipment, equipment_id)


async def _find_bookings(
    engine: AsyncEngine,
    client_id: int,
    equipment_id: int,
) -> list[Booking]:
    """Read all bookings for a client and equipment in a fresh session."""
    session_factory = async_sessionmaker(engine)
    async with session_factory() as session:
        result = await session.scalars(
            select(Booking).where(
                Booking.client_id == client_id,
                Booking.equipment_id == equipment_id,
            )
        )
        return list(result.all())


@pytest.mark.asyncio
async def test_create_booking_commits_once_and_persists(
    async_client: AsyncClient,
    db_session: AsyncSession,
    engine: AsyncEngine,
    test_client: Client,
    test_equipment: Equipment,
    test_project: Project,
    test_shipment: Shipment,
) -> None:
    """POST /bookings/ succeeds with one boundary commit and persists a row."""
    client_id = test_client.id
    equipment_id = test_equipment.id
    commit_spy = AsyncMock(wraps=db_session.commit)
    rollback_spy = AsyncMock(wraps=db_session.rollback)

    with (
        patch.object(db_session, 'commit', commit_spy),
        patch.object(db_session, 'rollback', rollback_spy),
    ):
        response = await async_client.post(
            '/api/v1/bookings/',
            json=_create_booking_payload(
                test_client, test_equipment, test_project, test_shipment
            ),
        )

    assert response.status_code == status.HTTP_201_CREATED
    body = response.json()
    assert body['client_id'] == client_id
    assert body['equipment_id'] == equipment_id
    assert body['booking_status'] == 'ACTIVE'
    assert body['payment_status'] == 'PENDING'
    assert commit_spy.await_count == 1
    assert rollback_spy.await_count == 0

    stored = await _load_booking(engine, body['id'])
    assert stored is not None
    assert stored.client_id == client_id
    assert stored.equipment_id == equipment_id
    assert stored.booking_status == BookingStatus.ACTIVE
    assert stored.payment_status == PaymentStatus.PENDING


@pytest.mark.asyncio
async def test_create_booking_relation_load_error_rolls_back_created_booking(
    async_client: AsyncClient,
    db_session: AsyncSession,
    engine: AsyncEngine,
    test_client: Client,
    test_equipment: Equipment,
    test_project: Project,
    test_shipment: Shipment,
) -> None:
    """POST /bookings/ rolls back when relation loading fails after create."""
    client_id = test_client.id
    equipment_id = test_equipment.id
    commit_spy = AsyncMock(wraps=db_session.commit)
    rollback_spy = AsyncMock(wraps=db_session.rollback)

    with (
        patch.object(db_session, 'commit', commit_spy),
        patch.object(db_session, 'rollback', rollback_spy),
        patch.object(
            BookingService,
            'get_booking_with_relations',
            AsyncMock(side_effect=RuntimeError('relation load failed')),
        ),
    ):
        response = await async_client.post(
            '/api/v1/bookings/',
            json=_create_booking_payload(
                test_client, test_equipment, test_project, test_shipment
            ),
        )

    assert response.status_code == status.HTTP_500_INTERNAL_SERVER_ERROR
    persisted = await _find_bookings(engine, client_id, equipment_id)
    assert persisted == []
    assert commit_spy.await_count == 0
    assert rollback_spy.await_count == 1


@pytest.mark.asyncio
async def test_create_booking_response_error_rolls_back_created_booking(
    async_client: AsyncClient,
    db_session: AsyncSession,
    engine: AsyncEngine,
    test_client: Client,
    test_equipment: Equipment,
    test_project: Project,
    test_shipment: Shipment,
) -> None:
    """POST /bookings/ rolls back when endpoint response building fails."""
    client_id = test_client.id
    equipment_id = test_equipment.id
    commit_spy = AsyncMock(wraps=db_session.commit)
    rollback_spy = AsyncMock(wraps=db_session.rollback)
    payload = _create_booking_payload(
        test_client, test_equipment, test_project, test_shipment
    )

    with (
        patch.object(db_session, 'commit', commit_spy),
        patch.object(db_session, 'rollback', rollback_spy),
        patch(
            'backend.api.v1.endpoints.bookings._booking_to_response',
            AsyncMock(side_effect=RuntimeError('response build failed')),
        ),
    ):
        response = await async_client.post(
            '/api/v1/bookings/',
            json=payload,
        )

    assert response.status_code == status.HTTP_500_INTERNAL_SERVER_ERROR
    persisted = await _find_bookings(engine, client_id, equipment_id)
    assert persisted == []
    assert commit_spy.await_count == 0
    assert rollback_spy.await_count == 1


@pytest.mark.asyncio
async def test_create_booking_unavailable_equipment_returns_409_without_writes(
    async_client: AsyncClient,
    db_session: AsyncSession,
    engine: AsyncEngine,
    test_client: Client,
    test_equipment: Equipment,
    test_project: Project,
    test_shipment: Shipment,
) -> None:
    """POST /bookings/ unavailable equipment returns 409 without writes."""
    blocking = await _create_pending_booking(
        db_session,
        test_client,
        test_equipment,
        test_project,
        test_shipment,
        booking_status=BookingStatus.CONFIRMED,
    )
    blocking_id = blocking.id
    client_id = test_client.id
    equipment_id = test_equipment.id
    payload = _create_booking_payload(
        test_client, test_equipment, test_project, test_shipment
    )
    commit_spy = AsyncMock(wraps=db_session.commit)
    rollback_spy = AsyncMock(wraps=db_session.rollback)

    with (
        patch.object(db_session, 'commit', commit_spy),
        patch.object(db_session, 'rollback', rollback_spy),
    ):
        response = await async_client.post('/api/v1/bookings/', json=payload)

    assert response.status_code == status.HTTP_409_CONFLICT
    assert commit_spy.await_count == 0
    assert rollback_spy.await_count == 0
    persisted = await _find_bookings(engine, client_id, equipment_id)
    assert [booking.id for booking in persisted] == [blocking_id]


@pytest.mark.asyncio
async def test_patch_booking_commits_once_and_persists_quantity(
    async_client: AsyncClient,
    db_session: AsyncSession,
    engine: AsyncEngine,
    test_client: Client,
    test_equipment: Equipment,
    test_project: Project,
    test_shipment: Shipment,
) -> None:
    """PATCH /bookings/{id} succeeds with one boundary commit."""
    booking = await _create_pending_booking(
        db_session, test_client, test_equipment, test_project, test_shipment
    )
    booking_id = booking.id
    commit_spy = AsyncMock(wraps=db_session.commit)
    rollback_spy = AsyncMock(wraps=db_session.rollback)

    with (
        patch.object(db_session, 'commit', commit_spy),
        patch.object(db_session, 'rollback', rollback_spy),
    ):
        response = await async_client.patch(
            f'/api/v1/bookings/{booking_id}',
            json={'quantity': 2},
        )

    assert response.status_code == status.HTTP_200_OK
    body = response.json()
    assert set(body.keys()) == BOOKING_RESPONSE_FIELDS
    assert body['id'] == booking_id
    assert body['quantity'] == 2
    assert commit_spy.await_count == 1
    assert rollback_spy.await_count == 0

    stored = await _load_booking(engine, booking_id)
    assert stored is not None
    assert stored.quantity == 2


@pytest.mark.asyncio
async def test_patch_booking_validation_error_rolls_back(
    async_client: AsyncClient,
    db_session: AsyncSession,
    engine: AsyncEngine,
    test_client: Client,
    test_equipment: Equipment,
    test_project: Project,
    test_shipment: Shipment,
) -> None:
    """PATCH /bookings/{id} with quantity=0 returns 400 without committing."""
    booking = await _create_pending_booking(
        db_session, test_client, test_equipment, test_project, test_shipment
    )
    booking_id = booking.id
    commit_spy = AsyncMock(wraps=db_session.commit)
    rollback_spy = AsyncMock(wraps=db_session.rollback)

    with (
        patch.object(db_session, 'commit', commit_spy),
        patch.object(db_session, 'rollback', rollback_spy),
    ):
        response = await async_client.patch(
            f'/api/v1/bookings/{booking_id}',
            json={'quantity': 0},
        )

    assert response.status_code == status.HTTP_400_BAD_REQUEST
    assert commit_spy.await_count == 0
    assert rollback_spy.await_count == 1

    stored = await _load_booking(engine, booking_id)
    assert stored is not None
    assert stored.quantity == 1


@pytest.mark.asyncio
async def test_patch_booking_payment_commits_once_and_persists_status(
    async_client: AsyncClient,
    db_session: AsyncSession,
    engine: AsyncEngine,
    test_client: Client,
    test_equipment: Equipment,
    test_project: Project,
    test_shipment: Shipment,
) -> None:
    """PATCH /bookings/{id}/payment succeeds with one boundary commit."""
    booking = await _create_pending_booking(
        db_session, test_client, test_equipment, test_project, test_shipment
    )
    booking_id = booking.id
    commit_spy = AsyncMock(wraps=db_session.commit)
    rollback_spy = AsyncMock(wraps=db_session.rollback)

    with (
        patch.object(db_session, 'commit', commit_spy),
        patch.object(db_session, 'rollback', rollback_spy),
    ):
        response = await async_client.patch(
            f'/api/v1/bookings/{booking_id}/payment',
            json={'payment_status': 'PAID'},
        )

    assert response.status_code == status.HTTP_200_OK
    body = response.json()
    assert body['id'] == booking_id
    assert body['payment_status'] == 'PAID'
    assert commit_spy.await_count == 1
    assert rollback_spy.await_count == 0

    stored = await _load_booking(engine, booking_id)
    assert stored is not None
    assert stored.payment_status == PaymentStatus.PAID


@pytest.mark.asyncio
async def test_patch_booking_status_commits_once_and_updates_equipment(
    async_client: AsyncClient,
    db_session: AsyncSession,
    engine: AsyncEngine,
    test_client: Client,
    test_equipment: Equipment,
    test_project: Project,
    test_shipment: Shipment,
) -> None:
    """PATCH /bookings/{id}/status succeeds with one boundary commit."""
    booking = await _create_pending_booking(
        db_session, test_client, test_equipment, test_project, test_shipment
    )
    booking_id = booking.id
    equipment_id = test_equipment.id
    commit_spy = AsyncMock(wraps=db_session.commit)
    rollback_spy = AsyncMock(wraps=db_session.rollback)

    with (
        patch.object(db_session, 'commit', commit_spy),
        patch.object(db_session, 'rollback', rollback_spy),
    ):
        response = await async_client.patch(
            f'/api/v1/bookings/{booking_id}/status',
            json={'booking_status': 'ACTIVE'},
        )

    assert response.status_code == status.HTTP_200_OK
    body = response.json()
    assert body['id'] == booking_id
    assert body['booking_status'] == 'ACTIVE'
    assert commit_spy.await_count == 1
    assert rollback_spy.await_count == 0

    stored = await _load_booking(engine, booking_id)
    equipment = await _load_equipment(engine, equipment_id)
    assert stored is not None
    assert equipment is not None
    assert stored.booking_status == BookingStatus.ACTIVE
    assert equipment.status == EquipmentStatus.RENTED


@pytest.mark.asyncio
async def test_patch_booking_status_failure_rolls_back_booking_and_equipment(
    async_client: AsyncClient,
    db_session: AsyncSession,
    engine: AsyncEngine,
    test_client: Client,
    test_equipment: Equipment,
    test_project: Project,
    test_shipment: Shipment,
) -> None:
    """PATCH /bookings/{id}/status rolls back equipment on booking update error."""
    booking = await _create_pending_booking(
        db_session, test_client, test_equipment, test_project, test_shipment
    )
    booking_id = booking.id
    equipment_id = test_equipment.id
    commit_spy = AsyncMock(wraps=db_session.commit)
    rollback_spy = AsyncMock(wraps=db_session.rollback)

    with (
        patch.object(db_session, 'commit', commit_spy),
        patch.object(db_session, 'rollback', rollback_spy),
        patch.object(
            BookingRepository,
            'update',
            AsyncMock(side_effect=RuntimeError('injected booking update failure')),
        ),
    ):
        response = await async_client.patch(
            f'/api/v1/bookings/{booking_id}/status',
            json={'booking_status': 'ACTIVE'},
        )

    assert response.status_code == status.HTTP_500_INTERNAL_SERVER_ERROR
    stored = await _load_booking(engine, booking_id)
    equipment = await _load_equipment(engine, equipment_id)
    assert stored is not None
    assert equipment is not None
    assert equipment.status == EquipmentStatus.AVAILABLE
    assert stored.booking_status == BookingStatus.PENDING
    assert commit_spy.await_count == 0
    assert rollback_spy.await_count == 1


@pytest.mark.asyncio
async def test_patch_booking_status_invalid_transition_returns_400_and_rolls_back(
    async_client: AsyncClient,
    db_session: AsyncSession,
    engine: AsyncEngine,
    test_client: Client,
    test_equipment: Equipment,
    test_project: Project,
    test_shipment: Shipment,
) -> None:
    """PATCH /bookings/{id}/status invalid transition returns 400 with rollback."""
    booking = await _create_pending_booking(
        db_session, test_client, test_equipment, test_project, test_shipment
    )
    booking_id = booking.id
    equipment_id = test_equipment.id
    test_equipment.status = EquipmentStatus.MAINTENANCE
    await db_session.commit()
    commit_spy = AsyncMock(wraps=db_session.commit)
    rollback_spy = AsyncMock(wraps=db_session.rollback)

    with (
        patch.object(db_session, 'commit', commit_spy),
        patch.object(db_session, 'rollback', rollback_spy),
    ):
        response = await async_client.patch(
            f'/api/v1/bookings/{booking_id}/status',
            json={'booking_status': 'ACTIVE'},
        )

    assert response.status_code == status.HTTP_400_BAD_REQUEST
    assert commit_spy.await_count == 0
    assert rollback_spy.await_count == 1
    stored = await _load_booking(engine, booking_id)
    equipment = await _load_equipment(engine, equipment_id)
    assert stored is not None
    assert equipment is not None
    assert stored.booking_status == BookingStatus.PENDING
    assert equipment.status == EquipmentStatus.MAINTENANCE


@pytest.mark.asyncio
async def test_patch_booking_status_missing_booking_returns_404_and_rolls_back(
    async_client: AsyncClient,
    db_session: AsyncSession,
    engine: AsyncEngine,
) -> None:
    """PATCH /bookings/{id}/status missing booking returns 404 with rollback."""
    missing_id = 999999
    commit_spy = AsyncMock(wraps=db_session.commit)
    rollback_spy = AsyncMock(wraps=db_session.rollback)

    with (
        patch.object(db_session, 'commit', commit_spy),
        patch.object(db_session, 'rollback', rollback_spy),
    ):
        response = await async_client.patch(
            f'/api/v1/bookings/{missing_id}/status',
            json={'booking_status': 'ACTIVE'},
        )

    assert response.status_code == status.HTTP_404_NOT_FOUND
    assert commit_spy.await_count == 0
    assert rollback_spy.await_count == 1
    assert await _load_booking(engine, missing_id) is None


@pytest.mark.asyncio
async def test_patch_booking_payment_invalid_transition_returns_400_and_rolls_back(
    async_client: AsyncClient,
    db_session: AsyncSession,
    engine: AsyncEngine,
    test_client: Client,
    test_equipment: Equipment,
    test_project: Project,
    test_shipment: Shipment,
) -> None:
    """PATCH /bookings/{id}/payment invalid transition returns 400 with rollback."""
    booking = await _create_pending_booking(
        db_session,
        test_client,
        test_equipment,
        test_project,
        test_shipment,
        payment_status=PaymentStatus.REFUNDED,
    )
    booking_id = booking.id
    commit_spy = AsyncMock(wraps=db_session.commit)
    rollback_spy = AsyncMock(wraps=db_session.rollback)

    with (
        patch.object(db_session, 'commit', commit_spy),
        patch.object(db_session, 'rollback', rollback_spy),
    ):
        response = await async_client.patch(
            f'/api/v1/bookings/{booking_id}/payment',
            json={'payment_status': 'PAID'},
        )

    assert response.status_code == status.HTTP_400_BAD_REQUEST
    assert commit_spy.await_count == 0
    assert rollback_spy.await_count == 1
    stored = await _load_booking(engine, booking_id)
    assert stored is not None
    assert stored.payment_status == PaymentStatus.REFUNDED


@pytest.mark.asyncio
async def test_patch_booking_payment_missing_booking_returns_404_and_rolls_back(
    async_client: AsyncClient,
    db_session: AsyncSession,
    engine: AsyncEngine,
) -> None:
    """PATCH /bookings/{id}/payment missing booking returns 404 with rollback."""
    missing_id = 999999
    commit_spy = AsyncMock(wraps=db_session.commit)
    rollback_spy = AsyncMock(wraps=db_session.rollback)

    with (
        patch.object(db_session, 'commit', commit_spy),
        patch.object(db_session, 'rollback', rollback_spy),
    ):
        response = await async_client.patch(
            f'/api/v1/bookings/{missing_id}/payment',
            json={'payment_status': 'PAID'},
        )

    assert response.status_code == status.HTTP_404_NOT_FOUND
    assert commit_spy.await_count == 0
    assert rollback_spy.await_count == 1
    assert await _load_booking(engine, missing_id) is None
