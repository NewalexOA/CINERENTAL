"""Integration tests for releasing equipment on booking completion and deletion."""

import asyncio
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from uuid import uuid4

import pytest
from fastapi import status
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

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
from backend.services.booking import BookingService


async def _create_equipment(
    db_session: AsyncSession,
    category: Category,
    equipment_status: EquipmentStatus,
) -> Equipment:
    """Create equipment in the requested status."""
    equipment = Equipment(
        name=f'Release equipment {uuid4().hex[:8]}',
        category_id=category.id,
        serial_number=f'REL-{uuid4().hex[:8]}',
        barcode=f'REL{uuid4().hex[:8]}',
        replacement_cost=1000,
        status=equipment_status,
    )
    db_session.add(equipment)
    await db_session.commit()
    await db_session.refresh(equipment)
    return equipment


async def _create_booking(
    db_session: AsyncSession,
    client: Client,
    equipment: Equipment,
    booking_status: BookingStatus,
    start_date: datetime,
    end_date: datetime,
    quantity: int = 1,
) -> Booking:
    """Create a booking with explicit dates and status."""
    project = Project(
        name=f'Release project {uuid4().hex[:8]}',
        client_id=client.id,
        start_date=start_date,
        end_date=end_date,
    )
    db_session.add(project)
    await db_session.flush()
    shipment = Shipment(
        project_id=project.id,
        number=1,
        name='Отгрузка №1',
        contact_client_id=client.id,
        start_date=start_date,
        end_date=end_date,
        status=ShipmentStatus.DRAFT,
    )
    db_session.add(shipment)
    await db_session.flush()
    booking = Booking(
        client_id=client.id,
        contact_client_id=client.id,
        equipment_id=equipment.id,
        project_id=project.id,
        shipment_id=shipment.id,
        start_date=start_date,
        end_date=end_date,
        quantity=quantity,
        booking_status=booking_status,
        payment_status=PaymentStatus.PENDING,
        total_amount=Decimal('0.00'),
        deposit_amount=Decimal('0.00'),
    )
    db_session.add(booking)
    await db_session.commit()
    await db_session.refresh(booking)
    return booking


@pytest.mark.asyncio
async def test_concurrent_completions_release_equipment(
    engine: AsyncEngine,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """Two concurrent completions leave the shared equipment available."""
    equipment = await _create_equipment(
        db_session, test_category, EquipmentStatus.RENTED
    )
    now = datetime.now(timezone.utc)
    active = await _create_booking(
        db_session,
        test_client,
        equipment,
        BookingStatus.ACTIVE,
        now + timedelta(days=1),
        now + timedelta(days=3),
    )
    overdue = await _create_booking(
        db_session,
        test_client,
        equipment,
        BookingStatus.OVERDUE,
        now - timedelta(days=10),
        now - timedelta(days=5),
    )
    sessions = async_sessionmaker(engine, expire_on_commit=False, autoflush=False)
    ready = asyncio.Barrier(2)

    async def complete(booking_id: int) -> None:
        async with sessions() as session:
            await ready.wait()
            await BookingService(session).change_status(
                booking_id, BookingStatus.COMPLETED
            )

    await asyncio.wait_for(
        asyncio.gather(complete(active.id), complete(overdue.id)), timeout=10
    )

    for booking in (active, overdue):
        await db_session.refresh(booking)
        assert booking.booking_status == BookingStatus.COMPLETED
    await db_session.refresh(equipment)
    assert equipment.status == EquipmentStatus.AVAILABLE


@pytest.mark.asyncio
async def test_put_activation_conflicting_with_overdue_returns_400(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """PUT activation yields 400 while an overlapping OVERDUE booking exists."""
    equipment = await _create_equipment(
        db_session, test_category, EquipmentStatus.RENTED
    )
    now = datetime.now(timezone.utc)
    await _create_booking(
        db_session,
        test_client,
        equipment,
        BookingStatus.OVERDUE,
        now - timedelta(days=2),
        now + timedelta(days=2),
    )
    pending = await _create_booking(
        db_session,
        test_client,
        equipment,
        BookingStatus.PENDING,
        now + timedelta(days=1),
        now + timedelta(days=3),
    )

    response = await async_client.put(
        f'/api/v1/bookings/{pending.id}',
        json={'booking_status': BookingStatus.ACTIVE.value},
    )

    assert response.status_code == status.HTTP_400_BAD_REQUEST, response.text
    await db_session.refresh(pending)
    assert pending.booking_status == BookingStatus.PENDING


@pytest.mark.asyncio
async def test_rejected_put_keeps_stored_dates_and_quantity(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """A rejected PUT leaves dates, quantity and status as stored."""
    equipment = await _create_equipment(
        db_session, test_category, EquipmentStatus.RENTED
    )
    now = datetime.now(timezone.utc)
    await _create_booking(
        db_session,
        test_client,
        equipment,
        BookingStatus.OVERDUE,
        now - timedelta(days=2),
        now + timedelta(days=2),
    )
    original_start = now + timedelta(days=1)
    original_end = now + timedelta(days=3)
    pending = await _create_booking(
        db_session,
        test_client,
        equipment,
        BookingStatus.PENDING,
        original_start,
        original_end,
        quantity=1,
    )

    response = await async_client.put(
        f'/api/v1/bookings/{pending.id}',
        json={
            'end_date': (now + timedelta(days=5)).isoformat(),
            'quantity': 2,
            'booking_status': BookingStatus.ACTIVE.value,
        },
    )

    assert response.status_code == status.HTTP_400_BAD_REQUEST, response.text
    await db_session.refresh(pending)
    assert pending.booking_status == BookingStatus.PENDING
    assert pending.quantity == 1
    assert pending.start_date == original_start
    assert pending.end_date == original_end


@pytest.mark.asyncio
async def test_delete_overdue_booking_releases_equipment(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """Deleting the only OVERDUE booking returns the equipment to AVAILABLE."""
    equipment = await _create_equipment(
        db_session, test_category, EquipmentStatus.RENTED
    )
    now = datetime.now(timezone.utc)
    overdue = await _create_booking(
        db_session,
        test_client,
        equipment,
        BookingStatus.OVERDUE,
        now - timedelta(days=5),
        now - timedelta(days=1),
    )

    response = await async_client.delete(f'/api/v1/bookings/{overdue.id}')

    assert response.status_code == status.HTTP_204_NO_CONTENT, response.text
    await db_session.refresh(equipment)
    assert equipment.status == EquipmentStatus.AVAILABLE
