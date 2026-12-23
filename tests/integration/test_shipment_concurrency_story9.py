"""Story 9 — concurrency, locking and transaction edge cases.

All write scenarios lock rows in AD-7 order: project -> shipments ->
bookings -> equipment (ascending IDs). These tests run independent sessions
in parallel and verify that no deadlock or invariant loss happens.
"""

from __future__ import annotations

import ast
import asyncio
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, AsyncGenerator, Callable, Iterator, cast
from unittest.mock import patch
from uuid import uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import select, text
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
    Project,
    Shipment,
)
from backend.repositories.booking import BookingRepository
from backend.services.project.operations.acceptance_operations import (
    AcceptanceOperations,
)
from backend.services.shipment import ShipmentService


def _base(hours: int = 0) -> datetime:
    return (datetime.now(timezone.utc) + timedelta(days=10)).replace(
        hour=10, minute=0, second=0, microsecond=0
    ) + timedelta(hours=hours)


def _requests_override(
    sessions: async_sessionmaker[AsyncSession],
    barrier: asyncio.Barrier | None = None,
) -> Callable[[], AsyncGenerator[AsyncSession, None]]:
    async def override() -> AsyncGenerator[AsyncSession, None]:
        async with sessions() as session:
            if barrier is not None:
                await barrier.wait()
            yield session

    return override


@contextmanager
def _override_db(
    sessions: async_sessionmaker[AsyncSession],
    barrier: asyncio.Barrier | None = None,
) -> Iterator[None]:
    """Temporarily route API requests to independent sessions."""
    previous = app.dependency_overrides.get(get_db)
    app.dependency_overrides[get_db] = _requests_override(sessions, barrier)
    try:
        yield
    finally:
        if previous is not None:
            app.dependency_overrides[get_db] = previous
        else:
            app.dependency_overrides.pop(get_db, None)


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


def _id(value: Any) -> int:
    return value if isinstance(value, int) else int(value.id)


async def _make_equipment(
    db_session: AsyncSession,
    category: Category | int,
    *,
    serial_number: str | None = None,
) -> Equipment:
    equipment = Equipment(
        name=f'Story9 equipment {uuid4().hex[:8]}',
        category_id=_id(category),
        barcode=f'BC-{uuid4().hex[:12]}',
        serial_number=serial_number or f'SN-{uuid4().hex[:10]}',
        replacement_cost=1000,
        status=EquipmentStatus.AVAILABLE,
    )
    db_session.add(equipment)
    await db_session.commit()
    await db_session.refresh(equipment)
    return equipment


async def _create_project(
    async_client: AsyncClient,
    client: Client | int,
    *,
    name: str | None = None,
    start: datetime | None = None,
    end: datetime | None = None,
) -> dict[str, Any]:
    payload: dict[str, Any] = {
        'name': name or f'Story9 project {uuid4().hex[:8]}',
        'client_id': _id(client),
    }
    if start is not None and end is not None:
        payload['start_date'] = start.isoformat()
        payload['end_date'] = end.isoformat()
    response = await async_client.post('/api/v1/projects/', json=payload)
    assert response.status_code == 201, response.text
    return cast(dict[str, Any], response.json())


async def _create_shipment(
    async_client: AsyncClient,
    project_id: int,
    equipment_id: int,
    start: datetime,
    end: datetime,
    *,
    name: str | None = None,
    contact_client_id: int | None = None,
    shipment_start: datetime | None = None,
    shipment_end: datetime | None = None,
) -> dict[str, Any]:
    payload: dict[str, Any] = {
        'name': name or f'Отгрузка {uuid4().hex[:6]}',
        'bookings': [
            {
                'equipment_id': equipment_id,
                'start_date': start.isoformat(),
                'end_date': end.isoformat(),
            }
        ],
    }
    if contact_client_id is not None:
        payload['contact_client_id'] = contact_client_id
    if shipment_start is not None and shipment_end is not None:
        payload['start_date'] = shipment_start.isoformat()
        payload['end_date'] = shipment_end.isoformat()
    response = await async_client.post(
        f'/api/v1/projects/{project_id}/shipments', json=payload
    )
    assert response.status_code == 201, response.text
    return cast(dict[str, Any], response.json())


def _booking_payload(
    client: Client | int,
    project_id: int,
    shipment_id: int,
    equipment_id: int,
    start: datetime,
    end: datetime,
    *,
    quantity: int = 1,
) -> dict[str, Any]:
    return {
        'client_id': _id(client),
        'equipment_id': equipment_id,
        'project_id': project_id,
        'shipment_id': shipment_id,
        'start_date': start.isoformat(),
        'end_date': end.isoformat(),
        'total_amount': 0,
        'quantity': quantity,
    }


async def _fresh_session(
    engine: AsyncEngine,
) -> AsyncSession:
    sessions = async_sessionmaker(engine, expire_on_commit=False, autoflush=False)
    return sessions()


# ---------------------------------------------------------------------------
# 1. Static locking rule: .with_for_update() only inside locking.py
# ---------------------------------------------------------------------------


def _with_for_update_calls(source: str) -> list[int]:
    """Return line numbers of real ``x.with_for_update(...)`` calls."""
    tree = ast.parse(source)
    return sorted(
        node.lineno
        for node in ast.walk(tree)
        if isinstance(node, ast.Call)
        and isinstance(node.func, ast.Attribute)
        and node.func.attr == 'with_for_update'
    )


def test_with_for_update_only_in_locking_module() -> None:
    """Only backend/repositories/locking.py may call .with_for_update()."""
    backend_dir = Path(__file__).resolve().parents[2] / 'backend'
    offenders: list[str] = []
    locking_path = backend_dir / 'repositories' / 'locking.py'
    for path in sorted(backend_dir.rglob('*.py')):
        if path == locking_path:
            continue
        if _with_for_update_calls(path.read_text(encoding='utf-8')):
            offenders.append(str(path.relative_to(backend_dir)))
    assert offenders == []

    locking_source = locking_path.read_text(encoding='utf-8')
    assert _with_for_update_calls(locking_source)
    assert 'populate_existing=True' in locking_source
    assert "synchronize_session='fetch'" in (
        backend_dir / 'repositories' / 'booking.py'
    ).read_text(encoding='utf-8')


# ---------------------------------------------------------------------------
# 2. Serial equipment: two parallel POST /bookings -> one 201, one 409
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_parallel_serial_equipment_booking_one_success_one_conflict(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
    engine: AsyncEngine,
) -> None:
    """Parallel bookings of one serial unit give exactly one 201 and one 409."""
    target = await _make_equipment(db_session, test_category)
    filler_a = await _make_equipment(db_session, test_category)
    filler_b = await _make_equipment(db_session, test_category)
    start, end = _base(0), _base(48)

    project_a = await _create_project(async_client, test_client)
    shipment_a = await _create_shipment(
        async_client, project_a['id'], filler_a.id, start, end
    )
    project_b = await _create_project(async_client, test_client)
    shipment_b = await _create_shipment(
        async_client, project_b['id'], filler_b.id, start, end
    )

    sessions = async_sessionmaker(engine, expire_on_commit=False, autoflush=False)
    barrier = asyncio.Barrier(2)
    with _override_db(sessions, barrier):
        responses = await asyncio.wait_for(
            asyncio.gather(
                async_client.post(
                    '/api/v1/bookings/',
                    json=_booking_payload(
                        test_client,
                        project_a['id'],
                        shipment_a['id'],
                        target.id,
                        start,
                        end,
                    ),
                ),
                async_client.post(
                    '/api/v1/bookings/',
                    json=_booking_payload(
                        test_client,
                        project_b['id'],
                        shipment_b['id'],
                        target.id,
                        start,
                        end,
                    ),
                ),
            ),
            timeout=30,
        )

    statuses = sorted(response.status_code for response in responses)
    assert statuses == [201, 409], [r.text for r in responses]

    async with sessions() as check:
        active = (
            (
                await check.execute(
                    select(Booking.id)
                    .join(Shipment, Booking.shipment_id == Shipment.id)
                    .join(Project, Booking.project_id == Project.id)
                    .where(
                        Booking.equipment_id == target.id,
                        Booking.booking_status.in_(
                            [
                                BookingStatus.CONFIRMED,
                                BookingStatus.ACTIVE,
                                BookingStatus.OVERDUE,
                            ]
                        ),
                        Booking.deleted_at.is_(None),
                        Booking.removed_from_shipment_at.is_(None),
                        Shipment.deleted_at.is_(None),
                        Project.deleted_at.is_(None),
                    )
                )
            )
            .scalars()
            .all()
        )
        assert len(active) == 1


# ---------------------------------------------------------------------------
# 3. Add position vs delete shipment (both orders and repeats)
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_add_position_and_delete_shipment_leave_no_live_bookings(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
    engine: AsyncEngine,
) -> None:
    """Add/delete race never leaves live bookings of a deleted shipment."""
    filler = await _make_equipment(db_session, test_category)
    start, end = _base(0), _base(24)

    # Order 1: position is added, then the shipment is deleted.
    project = await _create_project(async_client, test_client)
    shipment = await _create_shipment(
        async_client, project['id'], filler.id, start, end
    )
    added_equipment = await _make_equipment(db_session, test_category)
    added = await async_client.post(
        '/api/v1/bookings/',
        json=_booking_payload(
            test_client,
            project['id'],
            shipment['id'],
            added_equipment.id,
            start,
            end,
        ),
    )
    assert added.status_code == 201, added.text
    added_id = added.json()['id']
    deleted = await async_client.delete(
        f"/api/v1/projects/{project['id']}/shipments/{shipment['id']}"
    )
    assert deleted.status_code == 200, deleted.text
    async with await _fresh_session(engine) as check:
        row = await check.get(Booking, added_id)
        assert row is not None
        assert row.deleted_at is not None
        assert row.removed_from_shipment_at is None

    # Order 2: the shipment is deleted before the add request arrives.
    project_2 = await _create_project(async_client, test_client)
    shipment_2 = await _create_shipment(
        async_client, project_2['id'], filler.id, start, end
    )
    deleted_2 = await async_client.delete(
        f"/api/v1/projects/{project_2['id']}/shipments/{shipment_2['id']}"
    )
    assert deleted_2.status_code == 200, deleted_2.text
    late_equipment = await _make_equipment(db_session, test_category)
    late_add = await async_client.post(
        '/api/v1/bookings/',
        json=_booking_payload(
            test_client,
            project_2['id'],
            shipment_2['id'],
            late_equipment.id,
            start,
            end,
        ),
    )
    assert late_add.status_code == 404, late_add.text

    # Concurrent rounds: either add-then-delete or delete-then-404.
    sessions = async_sessionmaker(engine, expire_on_commit=False, autoflush=False)
    for _ in range(4):
        race_filler = await _make_equipment(db_session, test_category)
        race_project = await _create_project(async_client, test_client)
        race_shipment = await _create_shipment(
            async_client, race_project['id'], race_filler.id, start, end
        )
        race_equipment = await _make_equipment(db_session, test_category)

        barrier = asyncio.Barrier(2)
        with _override_db(sessions, barrier):
            add_response, delete_response = await asyncio.wait_for(
                asyncio.gather(
                    async_client.post(
                        '/api/v1/bookings/',
                        json=_booking_payload(
                            test_client,
                            race_project['id'],
                            race_shipment['id'],
                            race_equipment.id,
                            start,
                            end,
                        ),
                    ),
                    async_client.delete(
                        f"/api/v1/projects/{race_project['id']}/shipments/"
                        f"{race_shipment['id']}"
                    ),
                ),
                timeout=30,
            )
        assert delete_response.status_code == 200, delete_response.text
        assert add_response.status_code in (201, 404), add_response.text

        async with sessions() as check:
            live = (
                (
                    await check.execute(
                        select(Booking.id).where(
                            Booking.shipment_id == race_shipment['id'],
                            Booking.deleted_at.is_(None),
                            Booking.removed_from_shipment_at.is_(None),
                        )
                    )
                )
                .scalars()
                .all()
            )
            assert live == [], f'live bookings remain on deleted shipment: {live}'
            if add_response.status_code == 201:
                added_booking = await check.get(Booking, add_response.json()['id'])
                assert added_booking is not None
                assert added_booking.deleted_at is not None

        # Repeated deletion is an idempotent 200.
        repeat = await async_client.delete(
            f"/api/v1/projects/{race_project['id']}/shipments/" f"{race_shipment['id']}"
        )
        assert repeat.status_code == 200, repeat.text


# ---------------------------------------------------------------------------
# 4. Add position vs contact change (both orders)
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_add_position_and_contact_change_both_orders(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
    engine: AsyncEngine,
) -> None:
    """New contact is stored on every live position, including the added one."""
    contact_a = await _make_client(db_session, 'Story9 Contact New')
    filler = await _make_equipment(db_session, test_category)
    start, end = _base(0), _base(24)

    # Sequential order A: add first, then change contact.
    project = await _create_project(async_client, test_client)
    shipment = await _create_shipment(
        async_client, project['id'], filler.id, start, end
    )
    equipment_a = await _make_equipment(db_session, test_category)
    add_a = await async_client.post(
        '/api/v1/bookings/',
        json=_booking_payload(
            test_client,
            project['id'],
            shipment['id'],
            equipment_a.id,
            start,
            end,
        ),
    )
    assert add_a.status_code == 201, add_a.text
    patch_a = await async_client.patch(
        f"/api/v1/projects/{project['id']}/shipments/{shipment['id']}",
        json={'contact_client_id': contact_a.id},
    )
    assert patch_a.status_code == 200, patch_a.text
    detail_a = patch_a.json()
    assert detail_a['contact_client_id'] == contact_a.id
    assert all(
        item['contact_client_id'] == contact_a.id for item in detail_a['bookings']
    )

    # Sequential order B: change contact first, then add.
    equipment_b = await _make_equipment(db_session, test_category)
    patch_b = await async_client.patch(
        f"/api/v1/projects/{project['id']}/shipments/{shipment['id']}",
        json={'contact_client_id': contact_a.id},
    )
    assert patch_b.status_code == 200, patch_b.text
    add_b = await async_client.post(
        '/api/v1/bookings/',
        json=_booking_payload(
            test_client,
            project['id'],
            shipment['id'],
            equipment_b.id,
            start,
            end,
        ),
    )
    assert add_b.status_code == 201, add_b.text
    assert add_b.json()['contact_client_id'] == contact_a.id

    # Concurrent rounds.
    sessions = async_sessionmaker(engine, expire_on_commit=False, autoflush=False)
    for _ in range(3):
        round_contact = await _make_client(
            db_session, f'Story9 Contact {uuid4().hex[:6]}'
        )
        round_filler = await _make_equipment(db_session, test_category)
        round_project = await _create_project(async_client, test_client)
        round_shipment = await _create_shipment(
            async_client, round_project['id'], round_filler.id, start, end
        )
        round_equipment = await _make_equipment(db_session, test_category)

        barrier = asyncio.Barrier(2)
        with _override_db(sessions, barrier):
            add_response, patch_response = await asyncio.wait_for(
                asyncio.gather(
                    async_client.post(
                        '/api/v1/bookings/',
                        json=_booking_payload(
                            test_client,
                            round_project['id'],
                            round_shipment['id'],
                            round_equipment.id,
                            start,
                            end,
                        ),
                    ),
                    async_client.patch(
                        f"/api/v1/projects/{round_project['id']}/shipments/"
                        f"{round_shipment['id']}",
                        json={'contact_client_id': round_contact.id},
                    ),
                ),
                timeout=30,
            )
        assert add_response.status_code == 201, add_response.text
        assert patch_response.status_code == 200, patch_response.text

        async with sessions() as check:
            shipment_row = await check.get(Shipment, round_shipment['id'])
            assert shipment_row is not None
            assert shipment_row.contact_client_id == round_contact.id
            rows = (
                (
                    await check.execute(
                        select(Booking).where(
                            Booking.shipment_id == round_shipment['id'],
                            Booking.removed_from_shipment_at.is_(None),
                        )
                    )
                )
                .scalars()
                .all()
            )
            assert len(rows) == 2
            assert {row.contact_client_id for row in rows} == {round_contact.id}


# ---------------------------------------------------------------------------
# 5. Period extension of two shipments of one serial unit serializes
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_parallel_period_updates_conflict_on_shared_equipment(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
    engine: AsyncEngine,
) -> None:
    """Two overlapping period changes serialize: one passes, one conflicts."""
    shared = await _make_equipment(db_session, test_category)
    old_a_start, old_a_end = _base(0), _base(48)
    old_b_start, old_b_end = _base(72), _base(120)
    new_start, new_end = _base(240), _base(288)

    project_a = await _create_project(async_client, test_client)
    shipment_a = await _create_shipment(
        async_client,
        project_a['id'],
        shared.id,
        old_a_start,
        old_a_end,
        shipment_start=old_a_start,
        shipment_end=old_a_end,
    )
    project_b = await _create_project(async_client, test_client)
    shipment_b = await _create_shipment(
        async_client,
        project_b['id'],
        shared.id,
        old_b_start,
        old_b_end,
        shipment_start=old_b_start,
        shipment_end=old_b_end,
    )

    sessions = async_sessionmaker(engine, expire_on_commit=False, autoflush=False)
    barrier = asyncio.Barrier(2)
    payload = {
        'start_date': new_start.isoformat(),
        'end_date': new_end.isoformat(),
    }
    with _override_db(sessions, barrier):
        response_a, response_b = await asyncio.wait_for(
            asyncio.gather(
                async_client.patch(
                    f"/api/v1/projects/{project_a['id']}/shipments/"
                    f"{shipment_a['id']}",
                    json=payload,
                ),
                async_client.patch(
                    f"/api/v1/projects/{project_b['id']}/shipments/"
                    f"{shipment_b['id']}",
                    json=payload,
                ),
            ),
            timeout=30,
        )

    assert response_a.status_code == 200, response_a.text
    assert response_b.status_code == 200, response_b.text
    conflicts = [
        response_a.json()['date_conflicts'],
        response_b.json()['date_conflicts'],
    ]
    assert sorted(len(items) for items in conflicts) == [0, 1]
    conflicting = conflicts[0] or conflicts[1]
    assert conflicting[0]['reason'] == 'equipment_unavailable'
    assert conflicting[0]['equipment_id'] == shared.id

    async with sessions() as check:
        rows = (
            (
                await check.execute(
                    select(Booking).where(Booking.equipment_id == shared.id)
                )
            )
            .scalars()
            .all()
        )
        assert len(rows) == 2
        moved = [
            row
            for row in rows
            if row.start_date == new_start and row.end_date == new_end
        ]
        assert len(moved) == 1
        unchanged = [row for row in rows if row not in moved][0]
        assert (unchanged.start_date, unchanged.end_date) in {
            (old_a_start, old_a_end),
            (old_b_start, old_b_end),
        }
        # No overlap between the moved and the unchanged live booking.
        assert not (
            moved[0].start_date < unchanged.end_date
            and moved[0].end_date > unchanged.start_date
        )


# ---------------------------------------------------------------------------
# 6. One-date PUT conflict returns 409 and does not change the booking
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_one_date_update_conflict_returns_409(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
    engine: AsyncEngine,
) -> None:
    """Moving either single date into another active booking is rejected 409."""
    shared = await _make_equipment(db_session, test_category)

    project_a = await _create_project(async_client, test_client)
    shipment_a = await _create_shipment(
        async_client,
        project_a['id'],
        shared.id,
        _base(144),
        _base(192),
        shipment_start=_base(144),
        shipment_end=_base(192),
    )
    booking_a_id = shipment_a['bookings'][0]['id']
    project_b = await _create_project(async_client, test_client)
    shipment_b = await _create_shipment(
        async_client,
        project_b['id'],
        shared.id,
        _base(240),
        _base(288),
        shipment_start=_base(240),
        shipment_end=_base(288),
    )
    booking_b_id = shipment_b['bookings'][0]['id']
    project_c = await _create_project(async_client, test_client)
    shipment_c = await _create_shipment(
        async_client,
        project_c['id'],
        shared.id,
        _base(336),
        _base(384),
        shipment_start=_base(336),
        shipment_end=_base(384),
    )
    booking_c_id = shipment_c['bookings'][0]['id']

    conflict_end = await async_client.put(
        f'/api/v1/bookings/{booking_b_id}',
        json={'end_date': _base(360).isoformat()},
    )
    assert conflict_end.status_code == 409, conflict_end.text

    conflict_start = await async_client.put(
        f'/api/v1/bookings/{booking_b_id}',
        json={'start_date': _base(160).isoformat()},
    )
    assert conflict_start.status_code == 409, conflict_start.text

    async with await _fresh_session(engine) as check:
        row = await check.get(Booking, booking_b_id)
        before = await check.get(Booking, booking_a_id)
        after = await check.get(Booking, booking_c_id)
        assert row is not None and before is not None and after is not None
        assert row.start_date == _base(240)
        assert row.end_date == _base(288)
        assert before.start_date == _base(144)
        assert before.end_date == _base(192)
        assert after.start_date == _base(336)
        assert after.end_date == _base(384)

    # A single date move into a free period succeeds.
    free_move = await async_client.put(
        f'/api/v1/bookings/{booking_b_id}',
        json={'end_date': _base(320).isoformat()},
    )
    assert free_move.status_code == 200, free_move.text
    assert datetime.fromisoformat(
        free_move.json()['end_date'].replace('Z', '+00:00')
    ) == _base(320)


# ---------------------------------------------------------------------------
# 7. Quantity increase (merge) is rejected on closed/accepted positions
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_quantity_increase_rejected_for_accepted_completed_cancelled_overdue(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
    engine: AsyncEngine,
) -> None:
    """Increasing quantity on accepted/completed/cancelled/overdue is 400."""
    start, end = _base(0), _base(24)
    client_id = test_client.id
    category_id = test_category.id
    cases = [
        (BookingStatus.COMPLETED, _base(12), 'accepted'),
        (BookingStatus.COMPLETED, None, 'completed'),
        (BookingStatus.CANCELLED, None, 'cancelled'),
        (BookingStatus.OVERDUE, None, 'overdue'),
    ]

    for booking_status, actual_return_date, label in cases:
        equipment = await _make_equipment(db_session, category_id)
        project = await _create_project(async_client, client_id)
        shipment = await _create_shipment(
            async_client, project['id'], equipment.id, start, end
        )
        booking_id = shipment['bookings'][0]['id']
        async with await _fresh_session(engine) as check:
            await check.execute(
                text(
                    'UPDATE bookings SET booking_status = :status, '
                    'actual_return_date = :returned WHERE id = :id'
                ),
                {
                    'status': booking_status.value,
                    'returned': actual_return_date,
                    'id': booking_id,
                },
            )
            await check.commit()

        response = await async_client.put(
            f'/api/v1/bookings/{booking_id}', json={'quantity': 2}
        )
        assert response.status_code == 400, f'{label}: {response.text}'
        async with await _fresh_session(engine) as check:
            row = await check.get(Booking, booking_id)
            assert row is not None
            assert row.quantity == 1
            assert row.booking_status == booking_status


# ---------------------------------------------------------------------------
# 8. Rollback of a failed scenario leaves no partial rows
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_create_shipment_and_project_roll_back_on_middle_failure(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
    engine: AsyncEngine,
) -> None:
    """A second unavailable position rolls back the whole shipment/project."""
    start, end = _base(0), _base(24)
    client_id = test_client.id
    category_id = test_category.id
    available = await _make_equipment(db_session, category_id)
    occupied = await _make_equipment(db_session, category_id)
    available_id = available.id
    occupied_id = occupied.id

    holder_project = await _create_project(async_client, client_id)
    await _create_shipment(async_client, holder_project['id'], occupied_id, start, end)

    project = await _create_project(async_client, client_id)
    failed_shipment = await async_client.post(
        f"/api/v1/projects/{project['id']}/shipments",
        json={
            'name': 'Story9 rollback shipment',
            'bookings': [
                {
                    'equipment_id': available_id,
                    'start_date': start.isoformat(),
                    'end_date': end.isoformat(),
                },
                {
                    'equipment_id': occupied_id,
                    'start_date': start.isoformat(),
                    'end_date': end.isoformat(),
                },
            ],
        },
    )
    assert failed_shipment.status_code == 409, failed_shipment.text

    project_name = f'Story9 rollback project {uuid4().hex[:8]}'
    failed_project = await async_client.post(
        '/api/v1/projects/',
        json={
            'name': project_name,
            'client_id': client_id,
            'bookings': [
                {
                    'equipment_id': available_id,
                    'start_date': start.isoformat(),
                    'end_date': end.isoformat(),
                },
                {
                    'equipment_id': occupied_id,
                    'start_date': start.isoformat(),
                    'end_date': end.isoformat(),
                },
            ],
        },
    )
    assert failed_project.status_code == 409, failed_project.text

    # Failed single add (dobor) leaves no booking row either.
    add_project = await _create_project(async_client, client_id)
    free_equipment = await _make_equipment(db_session, category_id)
    add_shipment = await _create_shipment(
        async_client, add_project['id'], free_equipment.id, start, end
    )
    add_failure = await async_client.post(
        '/api/v1/bookings/',
        json=_booking_payload(
            client_id,
            add_project['id'],
            add_shipment['id'],
            occupied_id,
            start,
            end,
        ),
    )
    assert add_failure.status_code == 409, add_failure.text

    async with await _fresh_session(engine) as check:
        project_shipments = (
            (
                await check.execute(
                    select(Shipment.id).where(Shipment.project_id == project['id'])
                )
            )
            .scalars()
            .all()
        )
        assert project_shipments == []
        available_bookings = (
            (
                await check.execute(
                    select(Booking.id).where(Booking.equipment_id == available_id)
                )
            )
            .scalars()
            .all()
        )
        assert available_bookings == []
        occupied_bookings = (
            (
                await check.execute(
                    select(Booking.id).where(Booking.equipment_id == occupied_id)
                )
            )
            .scalars()
            .all()
        )
        assert len(occupied_bookings) == 1
        projects = (
            (
                await check.execute(
                    select(Project.id).where(Project.name == project_name)
                )
            )
            .scalars()
            .all()
        )
        assert projects == []


@pytest.mark.asyncio
async def test_acceptance_mid_failure_rolls_back_all_changes(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
    engine: AsyncEngine,
) -> None:
    """Runtime failure between accepted positions rolls back every mark."""
    start, end = _base(0), _base(24)
    client_id = test_client.id
    category_id = test_category.id
    first_eq = await _make_equipment(db_session, category_id)
    second_eq = await _make_equipment(db_session, category_id)
    first_eq_id = first_eq.id
    second_eq_id = second_eq.id

    project = await _create_project(async_client, client_id)
    shipment = await _create_shipment(
        async_client, project['id'], first_eq_id, start, end
    )
    added = await async_client.post(
        '/api/v1/bookings/',
        json=_booking_payload(
            client_id,
            project['id'],
            shipment['id'],
            second_eq_id,
            start,
            end,
        ),
    )
    assert added.status_code == 201, added.text
    booking_ids = [shipment['bookings'][0]['id'], added.json()['id']]
    activated = await async_client.patch(
        f"/api/v1/projects/{project['id']}/shipments/{shipment['id']}",
        json={'status': 'ACTIVE'},
    )
    assert activated.status_code == 200, activated.text

    original = AcceptanceOperations._set_equipment_status
    calls = {'count': 0}

    async def flaky(
        self: AcceptanceOperations, equipment_id: int, new_status: Any
    ) -> None:
        calls['count'] += 1
        if calls['count'] == 2:
            raise RuntimeError('boom on second accepted position')
        await original(self, equipment_id, new_status)

    sessions = async_sessionmaker(engine, expire_on_commit=False, autoflush=False)
    # Make equipment RENTED so the acceptance status write is observable and
    # its rollback can be verified.
    async with sessions() as setup:
        for equipment_id in (first_eq_id, second_eq_id):
            equipment_row = await setup.get(Equipment, equipment_id)
            assert equipment_row is not None
            equipment_row.status = EquipmentStatus.RENTED
        await setup.commit()

    async with sessions() as session:
        service = ShipmentService(session)
        with patch.object(AcceptanceOperations, '_set_equipment_status', new=flaky):
            with pytest.raises(RuntimeError, match='boom on second'):
                await service.apply_acceptance(
                    project_id=project['id'],
                    shipment_id=shipment['id'],
                    acceptance_date=start,
                    accepted_booking_ids=booking_ids,
                    reverted_booking_ids=[],
                )

    async with sessions() as check:
        for booking_id in booking_ids:
            row = await check.get(Booking, booking_id)
            assert row is not None
            assert row.booking_status == BookingStatus.ACTIVE
            assert row.actual_return_date is None
        for equipment_id in (first_eq_id, second_eq_id):
            equipment_row = await check.get(Equipment, equipment_id)
            assert equipment_row is not None
            assert equipment_row.status == EquipmentStatus.RENTED


@pytest.mark.asyncio
async def test_batch_reversed_equipment_order_does_not_deadlock(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
    engine: AsyncEngine,
) -> None:
    """Two batches with reversed equipment ids serialize without deadlock."""
    start, end = _base(0), _base(24)
    low = await _make_equipment(db_session, test_category)
    high = await _make_equipment(db_session, test_category)
    filler_a = await _make_equipment(db_session, test_category)
    filler_b = await _make_equipment(db_session, test_category)
    project_a = await _create_project(async_client, test_client)
    shipment_a = await _create_shipment(
        async_client, project_a['id'], filler_a.id, start, end
    )
    project_b = await _create_project(async_client, test_client)
    shipment_b = await _create_shipment(
        async_client, project_b['id'], filler_b.id, start, end
    )
    sessions = async_sessionmaker(engine, expire_on_commit=False, autoflush=False)
    barrier = asyncio.Barrier(2)

    def batch_item(equipment_id: int) -> dict[str, Any]:
        return {
            'equipment_id': equipment_id,
            'start_date': start.isoformat(),
            'end_date': end.isoformat(),
            'quantity': 1,
        }

    with _override_db(sessions, barrier):
        response_a, response_b = await asyncio.wait_for(
            asyncio.gather(
                async_client.post(
                    f"/api/v1/bookings/batch?project_id={project_a['id']}"
                    f"&shipment_id={shipment_a['id']}",
                    json=[batch_item(low.id), batch_item(high.id)],
                ),
                async_client.post(
                    f"/api/v1/bookings/batch?project_id={project_b['id']}"
                    f"&shipment_id={shipment_b['id']}",
                    json=[batch_item(high.id), batch_item(low.id)],
                ),
            ),
            timeout=30,
        )

    assert sorted([response_a.status_code, response_b.status_code]) == [201, 400]
    created = response_a if response_a.status_code == 201 else response_b
    assert created.json()['created_count'] == 2, created.text
    async with sessions() as check:
        rows = (
            (
                await check.execute(
                    select(Booking).where(Booking.equipment_id.in_([low.id, high.id]))
                )
            )
            .scalars()
            .all()
        )
        assert len(rows) == 2
        assert {row.booking_status for row in rows} == {BookingStatus.ACTIVE}


@pytest.mark.asyncio
async def test_parallel_shipment_creation_with_reversed_equipment_serializes(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
    engine: AsyncEngine,
) -> None:
    """Creating two shipments with reversed equipment order has one winner."""
    start, end = _base(0), _base(24)
    low = await _make_equipment(db_session, test_category)
    high = await _make_equipment(db_session, test_category)
    project_a = await _create_project(async_client, test_client)
    project_b = await _create_project(async_client, test_client)

    def payload(ids: list[int]) -> dict[str, Any]:
        return {
            'name': f'Отгрузка {uuid4().hex[:6]}',
            'bookings': [
                {
                    'equipment_id': equipment_id,
                    'start_date': start.isoformat(),
                    'end_date': end.isoformat(),
                }
                for equipment_id in ids
            ],
        }

    sessions = async_sessionmaker(engine, expire_on_commit=False, autoflush=False)
    barrier = asyncio.Barrier(2)
    with _override_db(sessions, barrier):
        response_a, response_b = await asyncio.wait_for(
            asyncio.gather(
                async_client.post(
                    f"/api/v1/projects/{project_a['id']}/shipments",
                    json=payload([low.id, high.id]),
                ),
                async_client.post(
                    f"/api/v1/projects/{project_b['id']}/shipments",
                    json=payload([high.id, low.id]),
                ),
            ),
            timeout=30,
        )

    assert sorted([response_a.status_code, response_b.status_code]) == [201, 409]
    async with sessions() as check:
        all_bookings = (
            (
                await check.execute(
                    select(Booking).where(Booking.equipment_id.in_([low.id, high.id]))
                )
            )
            .scalars()
            .all()
        )
        assert len(all_bookings) == 2
        assert len({row.shipment_id for row in all_bookings}) == 1


@pytest.mark.asyncio
async def test_parallel_project_creation_with_reversed_equipment_serializes(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
    engine: AsyncEngine,
) -> None:
    """Creating two projects with reversed equipment order has one winner."""
    start, end = _base(0), _base(24)
    low = await _make_equipment(db_session, test_category)
    high = await _make_equipment(db_session, test_category)

    def payload(ids: list[int]) -> dict[str, Any]:
        return {
            'name': f'Проект {uuid4().hex[:6]}',
            'client_id': test_client.id,
            'bookings': [
                {
                    'equipment_id': equipment_id,
                    'start_date': start.isoformat(),
                    'end_date': end.isoformat(),
                }
                for equipment_id in ids
            ],
        }

    sessions = async_sessionmaker(engine, expire_on_commit=False, autoflush=False)
    barrier = asyncio.Barrier(2)
    with _override_db(sessions, barrier):
        response_a, response_b = await asyncio.wait_for(
            asyncio.gather(
                async_client.post('/api/v1/projects/', json=payload([low.id, high.id])),
                async_client.post('/api/v1/projects/', json=payload([high.id, low.id])),
            ),
            timeout=30,
        )

    assert sorted([response_a.status_code, response_b.status_code]) == [201, 409]
    async with sessions() as check:
        all_bookings = (
            (
                await check.execute(
                    select(Booking).where(Booking.equipment_id.in_([low.id, high.id]))
                )
            )
            .scalars()
            .all()
        )
        assert len(all_bookings) == 2
        assert len({row.project_id for row in all_bookings}) == 1


@pytest.mark.asyncio
async def test_creating_booking_over_overdue_returns_409(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
    engine: AsyncEngine,
) -> None:
    """AD-14 availability includes live OVERDUE bookings (409, no new row)."""
    start, end = _base(0), _base(24)
    occupied = await _make_equipment(db_session, test_category)
    project = await _create_project(async_client, test_client)
    shipment = await _create_shipment(
        async_client, project['id'], occupied.id, start, end
    )
    occupied_booking_id = shipment['bookings'][0]['id']
    async with await _fresh_session(engine) as setup:
        await setup.execute(
            text('UPDATE bookings SET booking_status = :status WHERE id = :id'),
            {'status': BookingStatus.OVERDUE.value, 'id': occupied_booking_id},
        )
        await setup.commit()

    second_project = await _create_project(async_client, test_client)
    filler = await _make_equipment(db_session, test_category)
    second_shipment = await _create_shipment(
        async_client, second_project['id'], filler.id, start, end
    )
    response = await async_client.post(
        '/api/v1/bookings/',
        json=_booking_payload(
            test_client,
            second_project['id'],
            second_shipment['id'],
            occupied.id,
            start,
            end,
        ),
    )
    assert response.status_code == 409, response.text
    async with await _fresh_session(engine) as check:
        rows = (
            (
                await check.execute(
                    select(Booking.id).where(Booking.equipment_id == occupied.id)
                )
            )
            .scalars()
            .all()
        )
        assert rows == [occupied_booking_id]


@pytest.mark.asyncio
async def test_change_status_rolls_back_equipment_status_on_update_failure(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
    engine: AsyncEngine,
) -> None:
    """A booking update failure rolls back the equipment status change."""
    start, end = _base(0), _base(24)
    equipment = await _make_equipment(db_session, test_category)
    equipment_id = equipment.id
    project = await _create_project(async_client, test_client)
    shipment = await _create_shipment(
        async_client, project['id'], equipment_id, start, end
    )
    booking_id = shipment['bookings'][0]['id']
    activate_shipment = await async_client.patch(
        f"/api/v1/projects/{project['id']}/shipments/{shipment['id']}",
        json={'status': 'ACTIVE'},
    )
    assert activate_shipment.status_code == 200, activate_shipment.text
    activate_booking = await async_client.patch(
        f'/api/v1/bookings/{booking_id}/status',
        json={'booking_status': 'ACTIVE'},
    )
    assert activate_booking.status_code == 200, activate_booking.text

    async def failing_update(
        self: BookingRepository, instance: Booking, commit: bool = True
    ) -> Booking:
        raise RuntimeError('boom on booking update')

    with patch.object(BookingRepository, 'update', new=failing_update):
        failed = await async_client.patch(
            f'/api/v1/bookings/{booking_id}/status',
            json={'booking_status': 'COMPLETED'},
        )
    assert failed.status_code == 500, failed.text

    async with await _fresh_session(engine) as check:
        booking_row = await check.get(Booking, booking_id)
        equipment_row = await check.get(Equipment, equipment_id)
        assert booking_row is not None and equipment_row is not None
        assert booking_row.booking_status == BookingStatus.ACTIVE
        assert equipment_row.status == EquipmentStatus.RENTED


@pytest.mark.asyncio
async def test_period_change_partial_conflicts_in_one_shipment(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """A mixed period change moves free positions and reports conflicts only."""
    old_start, old_end = _base(0), _base(48)
    new_start, new_end = _base(240), _base(288)
    free_equipment = await _make_equipment(db_session, test_category)
    busy_equipment = await _make_equipment(db_session, test_category)
    project = await _create_project(async_client, test_client)
    shipment = await _create_shipment(
        async_client,
        project['id'],
        free_equipment.id,
        old_start,
        old_end,
        shipment_start=old_start,
        shipment_end=old_end,
    )
    added = await async_client.post(
        '/api/v1/bookings/',
        json=_booking_payload(
            test_client,
            project['id'],
            shipment['id'],
            busy_equipment.id,
            old_start,
            old_end,
        ),
    )
    assert added.status_code == 201, added.text
    busy_booking_id = added.json()['id']

    blocker_project = await _create_project(async_client, test_client)
    blocker = await _create_shipment(
        async_client,
        blocker_project['id'],
        busy_equipment.id,
        new_start,
        new_end,
        shipment_start=new_start,
        shipment_end=new_end,
    )
    assert blocker['status'] == 'DRAFT'

    changed = await async_client.patch(
        f"/api/v1/projects/{project['id']}/shipments/{shipment['id']}",
        json={'start_date': new_start.isoformat(), 'end_date': new_end.isoformat()},
    )
    assert changed.status_code == 200, changed.text
    body = changed.json()
    assert len(body['date_conflicts']) == 1
    assert body['date_conflicts'][0]['booking_id'] == busy_booking_id
    assert body['date_conflicts'][0]['reason'] == 'equipment_unavailable'
    positions = {item['equipment_id']: item for item in body['bookings']}
    assert (
        datetime.fromisoformat(
            positions[free_equipment.id]['start_date'].replace('Z', '+00:00')
        )
        == new_start
    )
    assert (
        datetime.fromisoformat(
            positions[busy_equipment.id]['start_date'].replace('Z', '+00:00')
        )
        == old_start
    )


@pytest.mark.asyncio
async def test_quantity_increase_open_position_allowed_then_acceptance_rejects(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    test_category: Category,
) -> None:
    """Merge quantity works before acceptance and is rejected after it."""
    start, end = _base(0), _base(24)
    equipment = await _make_equipment(db_session, test_category)
    project = await _create_project(async_client, test_client)
    shipment = await _create_shipment(
        async_client, project['id'], equipment.id, start, end
    )
    booking_id = shipment['bookings'][0]['id']
    activate_shipment = await async_client.patch(
        f"/api/v1/projects/{project['id']}/shipments/{shipment['id']}",
        json={'status': 'ACTIVE'},
    )
    assert activate_shipment.status_code == 200, activate_shipment.text

    merged = await async_client.put(
        f'/api/v1/bookings/{booking_id}', json={'quantity': 2}
    )
    assert merged.status_code == 200, merged.text
    assert merged.json()['quantity'] == 2

    accepted = await async_client.post(
        f"/api/v1/projects/{project['id']}/shipments/{shipment['id']}/acceptance",
        json={
            'acceptance_date': _base(12).isoformat(),
            'accepted_booking_ids': [booking_id],
            'reverted_booking_ids': [],
        },
    )
    assert accepted.status_code == 200, accepted.text

    rejected = await async_client.put(
        f'/api/v1/bookings/{booking_id}', json={'quantity': 3}
    )
    assert rejected.status_code == 400, rejected.text
