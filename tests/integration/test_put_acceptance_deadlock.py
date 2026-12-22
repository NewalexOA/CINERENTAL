"""Regression tests for the acceptance / mixed PUT lock-order deadlock.

Project acceptance locks equipment rows first and writes bookings second.
The mixed ``PUT /api/v1/bookings/{id}`` used to write the booking first and
lock equipment second, so running the two together deadlocked on the
equipment and booking rows. These tests pin the PUT lock order: equipment
row first, booking row second, matching acceptance.
"""

from __future__ import annotations

import asyncio
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from typing import AsyncGenerator, Callable
from uuid import uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import select, text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from backend.core.database import get_db
from backend.main import app
from backend.models import (
    Booking,
    BookingStatus,
    Category,
    Client,
    Equipment,
    EquipmentStatus,
    PaymentStatus,
    Project,
    ProjectStatus,
    Shipment,
    ShipmentStatus,
)

ACCEPTANCE_DATE = datetime(2026, 11, 20, 0, 0, tzinfo=timezone.utc)

# PostgreSQL SQLSTATE raised by a failed ``FOR UPDATE NOWAIT`` lock attempt.
LOCK_NOT_AVAILABLE = '55P03'

EQUIPMENT_LOCK_WAITERS = text(
    'SELECT count(*) FROM pg_locks '
    "WHERE NOT granted AND locktype = 'transactionid' "
    'AND transactionid = :locker_xid'
)


async def create_accepted_project(
    db_session: AsyncSession,
    client: Client,
) -> tuple[Project, Equipment, Booking]:
    """Create an ACTIVE project with one RENTED equipment and ACTIVE booking."""
    category = Category(
        name=f'Deadlock category {uuid4().hex[:8]}',
        description='Deadlock regression category',
    )
    db_session.add(category)
    await db_session.commit()
    await db_session.refresh(category)

    equipment = Equipment(
        name=f'Deadlock equipment {uuid4().hex[:8]}',
        category_id=category.id,
        serial_number=f'DED-{uuid4().hex[:8]}',
        barcode=f'DED{uuid4().hex[:8]}',
        replacement_cost=1000,
        status=EquipmentStatus.RENTED,
    )
    start_date = datetime.now(timezone.utc) + timedelta(days=1)
    project = Project(
        name=f'Deadlock project {uuid4().hex[:8]}',
        client_id=client.id,
        start_date=start_date,
        end_date=start_date + timedelta(days=7),
        status=ProjectStatus.ACTIVE,
    )
    db_session.add_all([equipment, project])
    await db_session.commit()
    await db_session.refresh(equipment)
    await db_session.refresh(project)

    shipment = Shipment(
        project_id=project.id,
        number=1,
        name='Отгрузка №1',
        contact_client_id=client.id,
        start_date=project.start_date,
        end_date=project.end_date,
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
        end_date=start_date + timedelta(days=3),
        booking_status=BookingStatus.ACTIVE,
        payment_status=PaymentStatus.PENDING,
        total_amount=Decimal('0.00'),
        deposit_amount=Decimal('0.00'),
    )
    db_session.add(booking)
    await db_session.commit()
    await db_session.refresh(booking)
    return project, equipment, booking


async def wait_for_equipment_lock_waiter(
    session: AsyncSession, locker_xid: int, timeout: float = 10.0
) -> None:
    """Wait until a backend blocks on the locker transaction's row lock."""
    deadline = asyncio.get_running_loop().time() + timeout
    while True:
        waiters = await session.scalar(
            EQUIPMENT_LOCK_WAITERS, {'locker_xid': locker_xid}
        )
        if waiters:
            return
        if asyncio.get_running_loop().time() >= deadline:
            raise AssertionError('no backend ever waited for the equipment row lock')
        await asyncio.sleep(0.02)


def requests_override(
    sessions: async_sessionmaker[AsyncSession],
    barrier: asyncio.Barrier | None = None,
) -> Callable[[], AsyncGenerator[AsyncSession, None]]:
    """Yield one independent session per request, optionally behind a barrier."""

    async def override() -> AsyncGenerator[AsyncSession, None]:
        async with sessions() as session:
            if barrier is not None:
                await barrier.wait()
            yield session

    return override


def put_payload(booking: Booking) -> dict[str, str]:
    """Payload of the mixed PUT: a new end date."""
    return {
        'end_date': (booking.end_date + timedelta(days=1)).isoformat(),
    }


def acceptance_payload(booking: Booking) -> dict[str, object]:
    """Payload accepting the booking through project acceptance."""
    return {
        'acceptance_date': ACCEPTANCE_DATE.isoformat(),
        'accepted_booking_ids': [booking.id],
        'reverted_booking_ids': [],
    }


@pytest.mark.asyncio
async def test_put_locks_equipment_before_booking_row(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    engine: AsyncEngine,
) -> None:
    """PUT must not lock the booking row while the equipment row is busy.

    While an independent session holds ``FOR UPDATE`` on the equipment row,
    the PUT request has to wait for that lock before writing the booking.
    A third session then probes the booking row with ``FOR UPDATE NOWAIT``:
    if the PUT wrote the booking first, the probe is rejected; if the PUT
    waits on the equipment row first, the probe succeeds.
    """
    _, equipment, booking = await create_accepted_project(db_session, test_client)

    sessions = async_sessionmaker(engine, expire_on_commit=False, autoflush=False)
    locker = sessions()
    await locker.execute(
        select(Equipment.id).where(Equipment.id == equipment.id).with_for_update()
    )
    locker_xid = await locker.scalar(text('SELECT txid_current()'))

    app.dependency_overrides[get_db] = requests_override(sessions)
    put_task = asyncio.create_task(
        async_client.put(
            f'/api/v1/bookings/{booking.id}',
            json=put_payload(booking),
        )
    )

    booking_locked_by_put = False
    try:
        await wait_for_equipment_lock_waiter(db_session, locker_xid)

        probe = sessions()
        try:
            try:
                await probe.execute(
                    text('SELECT id FROM bookings WHERE id = :id FOR UPDATE NOWAIT'),
                    {'id': booking.id},
                )
            except DBAPIError as exc:
                if getattr(exc.orig, 'sqlstate', None) != LOCK_NOT_AVAILABLE:
                    raise
                booking_locked_by_put = True
        finally:
            await probe.rollback()
            await probe.close()
    finally:
        await locker.rollback()
        await locker.close()

    response = await asyncio.wait_for(put_task, timeout=15)
    assert response.status_code == 200, response.text
    assert not booking_locked_by_put, (
        'PUT locked the booking row before acquiring the equipment row: '
        'that lock order deadlocks against project acceptance, which locks '
        'equipment first and writes bookings second'
    )


@pytest.mark.asyncio
async def test_parallel_put_does_not_lose_requested_value(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    engine: AsyncEngine,
) -> None:
    """A PUT waiting on the equipment lock must not lose its requested value.

    The booking starts with ``quantity = 1``. A PUT asks for ``quantity = 1``
    again and blocks on the equipment lock. While it waits, another session
    commits ``quantity = 2``. If the PUT loaded the booking before taking the
    lock, the stale ``1`` stays in the identity map, SQLAlchemy sees no
    change and writes nothing, so the response and the database show the
    other writer's ``2``. With the lock taken first, the PUT loads the booking
    after the wait and its own write of ``1`` wins.
    """
    _, equipment, booking = await create_accepted_project(db_session, test_client)
    assert booking.quantity == 1

    sessions = async_sessionmaker(engine, expire_on_commit=False, autoflush=False)
    locker = sessions()
    await locker.execute(
        select(Equipment.id).where(Equipment.id == equipment.id).with_for_update()
    )
    locker_xid = await locker.scalar(text('SELECT txid_current()'))

    app.dependency_overrides[get_db] = requests_override(sessions)
    put_task = asyncio.create_task(
        async_client.put(
            f'/api/v1/bookings/{booking.id}',
            json={'quantity': 1},
        )
    )

    try:
        await wait_for_equipment_lock_waiter(db_session, locker_xid)

        # The parallel writer wins the row while the PUT waits for the
        # equipment lock; its value must not survive the PUT.
        writer = sessions()
        try:
            await writer.execute(
                text('UPDATE bookings SET quantity = 2 WHERE id = :id'),
                {'id': booking.id},
            )
            await writer.commit()
        finally:
            await writer.close()
    finally:
        await locker.rollback()
        await locker.close()

    response = await asyncio.wait_for(put_task, timeout=15)
    assert response.status_code == 200, response.text
    assert response.json()['quantity'] == 1, response.text

    stored_quantity = await db_session.scalar(
        text('SELECT quantity FROM bookings WHERE id = :id'), {'id': booking.id}
    )
    assert stored_quantity == 1, (
        'the parallel PUT lost its requested quantity: the database kept the '
        "other writer's value"
    )


@pytest.mark.asyncio
async def test_parallel_acceptance_and_mixed_put_both_succeed(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    engine: AsyncEngine,
) -> None:
    """Acceptance and the mixed PUT run in parallel without a deadlock.

    Both requests start together behind a barrier and target the same
    booking: acceptance completes it and the PUT changes its end date.
    Each of the five rounds must return 200.
    """
    sessions = async_sessionmaker(engine, expire_on_commit=False, autoflush=False)
    barrier = asyncio.Barrier(2)
    app.dependency_overrides[get_db] = requests_override(sessions, barrier)

    for round_number in range(5):
        project, _, booking = await create_accepted_project(db_session, test_client)
        try:
            acceptance, update = await asyncio.wait_for(
                asyncio.gather(
                    async_client.post(
                        f'/api/v1/projects/{project.id}/acceptance',
                        json=acceptance_payload(booking),
                    ),
                    async_client.put(
                        f'/api/v1/bookings/{booking.id}',
                        json=put_payload(booking),
                    ),
                ),
                timeout=30,
            )
        except Exception as exc:  # noqa: BLE001 - report the failing round
            raise AssertionError(
                f'round {round_number + 1}: parallel requests failed: {exc}'
            ) from exc

        assert acceptance.status_code == 200, (
            f'round {round_number + 1}: acceptance {acceptance.status_code}: '
            f'{acceptance.text}'
        )
        assert (
            update.status_code == 200
        ), f'round {round_number + 1}: PUT {update.status_code}: {update.text}'
