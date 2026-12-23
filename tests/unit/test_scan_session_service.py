"""Unit tests for scan session service."""

import os
import time
from datetime import datetime, timedelta, timezone
from typing import Any
from unittest.mock import patch

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from backend.models import ScanSession
from backend.repositories import ScanSessionRepository
from backend.services import ScanSessionService

pytestmark = pytest.mark.asyncio


def _fixed_datetime_class(fixed: datetime, calls: list[Any]) -> type[datetime]:
    """Build a datetime subclass whose now() returns a fixed instant."""

    class FixedDateTime(datetime):
        @classmethod
        def now(cls, tz: Any = None) -> Any:
            calls.append(tz)
            if tz is None:
                return fixed.replace(tzinfo=None)
            return fixed.astimezone(tz)

    return FixedDateTime


async def test_create_session(
    scan_session_service: ScanSessionService,
    test_user: Any,
) -> None:
    """Test creating a new scan session."""
    # Create data for test
    user_id = test_user.id
    name = 'Test Session'
    items = [{'equipment_id': 1, 'barcode': 'TEST123', 'name': 'Test Equipment'}]

    session = await scan_session_service.create_session(
        name=name,
        user_id=user_id,
        items=items,
    )

    assert session is not None
    assert session.name == name
    assert session.user_id == user_id
    assert session.items == items
    assert session.expires_at > datetime.now(timezone.utc)


async def test_get_session(
    scan_session_service: ScanSessionService,
    test_scan_session: ScanSession,
) -> None:
    """Test getting a scan session by ID."""
    session = await scan_session_service.get_session(test_scan_session.id)

    assert session is not None
    assert session.id == test_scan_session.id
    assert session.name == test_scan_session.name
    assert session.user_id == test_scan_session.user_id


async def test_get_nonexistent_session(
    scan_session_service: ScanSessionService,
) -> None:
    """Test getting a non-existent scan session."""
    session = await scan_session_service.get_session(999)

    assert session is None


async def test_get_user_sessions(
    scan_session_service: ScanSessionService,
    test_scan_session: ScanSession,
) -> None:
    """Test getting all scan sessions for a user."""
    # In MVP, there are no users, check the work with an arbitrary user_id
    user_id = 999  # Use an arbitrary user_id

    sessions = await scan_session_service.get_user_sessions(user_id)

    # Expect the session created by the fixture (likely user_id=None)
    # because the service should return sessions with user_id=None as well.
    assert len(sessions) == 1
    assert sessions[0].id == test_scan_session.id

    assert isinstance(sessions, list)


async def test_update_session(
    scan_session_service: ScanSessionService,
    test_scan_session: ScanSession,
) -> None:
    """Test updating a scan session."""
    new_name = 'Updated Test Session'
    new_items = [
        {'equipment_id': 2, 'barcode': 'TEST456', 'name': 'Another Test Equipment'},
    ]

    updated_session = await scan_session_service.update_session(
        session_id=test_scan_session.id,
        name=new_name,
        items=new_items,
    )

    assert updated_session is not None
    assert updated_session.id == test_scan_session.id
    assert updated_session.name == new_name
    assert updated_session.items == new_items


async def test_update_nonexistent_session(
    scan_session_service: ScanSessionService,
) -> None:
    """Test updating a non-existent scan session."""
    updated_session = await scan_session_service.update_session(
        session_id=999,
        name='Updated Test Session',
    )

    assert updated_session is None


async def test_delete_session(
    scan_session_service: ScanSessionService,
    scan_session_repository: Any,
    test_scan_session: ScanSession,
) -> None:
    """Test deleting a scan session."""
    result = await scan_session_service.delete_session(test_scan_session.id)

    assert result is True

    session = await scan_session_repository.get(
        test_scan_session.id, include_deleted=True
    )
    assert session is not None
    assert session.deleted_at is not None


async def test_delete_nonexistent_session(
    scan_session_service: ScanSessionService,
) -> None:
    """Test deleting a non-existent scan session."""
    result = await scan_session_service.delete_session(999)

    assert result is False


async def test_clean_expired_sessions(
    scan_session_service: ScanSessionService,
    scan_session_repository: Any,
    db_session: Any,
    test_user: Any,
) -> None:
    """Test cleaning expired scan sessions."""
    # Create an expired session
    expired_session = ScanSession.create_with_expiration(
        name='Expired Session',
        user_id=test_user.id,
        items=[],
        days=-1,  # Make it expire yesterday
    )

    db_session.add(expired_session)
    await db_session.commit()
    await db_session.refresh(expired_session)

    # Create a valid session
    valid_session = ScanSession.create_with_expiration(
        name='Valid Session',
        user_id=test_user.id,
        items=[],
        days=7,
    )

    db_session.add(valid_session)
    await db_session.commit()
    await db_session.refresh(valid_session)

    # Clean expired sessions
    cleaned_count = await scan_session_service.clean_expired_sessions()

    # At least one session should be cleaned (the expired one)
    assert cleaned_count >= 1

    # Check that the expired session is deleted (используем include_deleted=True)
    expired = await scan_session_repository.get(
        expired_session.id, include_deleted=True
    )
    assert expired is not None
    assert expired.deleted_at is not None

    # Check that the valid session is not deleted
    valid = await scan_session_repository.get(valid_session.id)
    assert valid is not None
    assert valid.deleted_at is None

    # Cleanup
    await db_session.delete(expired_session)
    await db_session.delete(valid_session)
    await db_session.commit()


async def test_create_with_expiration_returns_aware_utc() -> None:
    """create_with_expiration stores expires_at as timezone-aware UTC."""
    before = datetime.now(timezone.utc)
    session = ScanSession.create_with_expiration(name='Aware Session', days=7)
    after = datetime.now(timezone.utc)

    assert session.expires_at.tzinfo == timezone.utc
    assert session.expires_at.utcoffset() == timedelta(0)
    expected_min = before + timedelta(days=7) - timedelta(seconds=5)
    expected_max = after + timedelta(days=7) + timedelta(seconds=5)
    assert expected_min <= session.expires_at <= expected_max


async def test_active_session_lists_hide_expired_and_deleted(
    db_session: AsyncSession,
    scan_session_repository: ScanSessionRepository,
    test_user: Any,
) -> None:
    """get_all_active and get_by_user exclude expired, equal and deleted rows."""
    fixed = datetime(2026, 12, 22, 12, 0, 0, tzinfo=timezone.utc)
    active = ScanSession(
        name='Active Session',
        user_id=test_user.id,
        items=[],
        expires_at=fixed + timedelta(days=1),
    )
    expired = ScanSession(
        name='Expired Session',
        user_id=test_user.id,
        items=[],
        expires_at=fixed - timedelta(days=1),
    )
    boundary = ScanSession(
        name='Boundary Session',
        user_id=test_user.id,
        items=[],
        expires_at=fixed,
    )
    deleted = ScanSession(
        name='Deleted Session',
        user_id=test_user.id,
        items=[],
        expires_at=fixed + timedelta(days=1),
        deleted_at=fixed,
    )
    created = [active, expired, boundary, deleted]
    db_session.add_all(created)
    await db_session.commit()
    for item in created:
        await db_session.refresh(item)

    try:
        calls: list[Any] = []
        with patch(
            'backend.repositories.scan_session.datetime',
            _fixed_datetime_class(fixed, calls),
        ):
            all_active_ids = {
                item.id for item in await scan_session_repository.get_all_active()
            }
            user_session_ids = {
                item.id
                for item in await scan_session_repository.get_by_user(test_user.id)
            }

        assert active.id in all_active_ids
        assert expired.id not in all_active_ids
        assert boundary.id not in all_active_ids
        assert deleted.id not in all_active_ids

        assert active.id in user_session_ids
        assert expired.id not in user_session_ids
        assert boundary.id not in user_session_ids
        assert deleted.id not in user_session_ids
        assert calls == [timezone.utc, timezone.utc]
    finally:
        for item in created:
            await db_session.delete(item)
        await db_session.commit()


async def test_clean_expired_default_now_uses_aware_utc(
    db_session: AsyncSession,
    scan_session_repository: ScanSessionRepository,
    test_user: Any,
) -> None:
    """clean_expired() without now uses fixed aware UTC clock."""
    fixed = datetime(2026, 12, 22, 12, 0, 0, tzinfo=timezone.utc)
    expired = ScanSession(
        name='Expired Default Now',
        user_id=test_user.id,
        items=[],
        expires_at=fixed - timedelta(hours=1),
    )
    boundary = ScanSession(
        name='Boundary Default Now',
        user_id=test_user.id,
        items=[],
        expires_at=fixed,
    )
    active = ScanSession(
        name='Active Default Now',
        user_id=test_user.id,
        items=[],
        expires_at=fixed + timedelta(hours=1),
    )
    created = [expired, boundary, active]
    db_session.add_all(created)
    await db_session.commit()
    for item in created:
        await db_session.refresh(item)

    try:
        calls: list[Any] = []
        with patch(
            'backend.repositories.scan_session.datetime',
            _fixed_datetime_class(fixed, calls),
        ):
            cleaned = await scan_session_repository.clean_expired()

        assert cleaned == 2
        assert calls == [timezone.utc]
        assert expired.deleted_at is not None
        assert boundary.deleted_at is not None
        assert active.deleted_at is None
    finally:
        for item in created:
            await db_session.delete(item)
        await db_session.commit()


async def test_naive_now_is_treated_as_utc_under_non_utc_local_tz(
    db_session: AsyncSession,
    scan_session_repository: ScanSessionRepository,
    test_user: Any,
) -> None:
    """Naive now is interpreted as UTC even when local TZ is not UTC."""
    fixed = datetime(2026, 12, 22, 12, 0, 0, tzinfo=timezone.utc)
    naive_now = datetime(2026, 12, 22, 12, 0, 0)
    expired = ScanSession(
        name='Expired Naive UTC',
        user_id=test_user.id,
        items=[],
        expires_at=fixed - timedelta(hours=1),
    )
    active = ScanSession(
        name='Active Naive UTC',
        user_id=test_user.id,
        items=[],
        expires_at=fixed + timedelta(hours=1),
    )
    created = [expired, active]
    db_session.add_all(created)
    await db_session.commit()
    for item in created:
        await db_session.refresh(item)

    original_tz = os.environ.get('TZ')
    try:
        os.environ['TZ'] = 'Europe/Moscow'
        time.tzset()

        expired_ids = {
            item.id for item in await scan_session_repository.get_expired(naive_now)
        }
        assert expired_ids == {expired.id}

        cleaned = await scan_session_repository.clean_expired(naive_now)
        assert cleaned == 1
        assert expired.deleted_at is not None
        assert active.deleted_at is None
    finally:
        if original_tz is None:
            os.environ.pop('TZ', None)
        else:
            os.environ['TZ'] = original_tz
        time.tzset()
        for item in created:
            await db_session.delete(item)
        await db_session.commit()
