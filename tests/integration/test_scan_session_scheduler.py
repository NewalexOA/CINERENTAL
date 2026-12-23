"""Integration tests for scan session cleanup scheduler."""

from datetime import datetime, timedelta, timezone
from typing import Any
from unittest.mock import AsyncMock, patch

import pytest
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from backend.core.scheduler import clean_expired_scan_sessions
from backend.models import ScanSession
from backend.repositories import ScanSessionRepository

pytestmark = pytest.mark.asyncio


class _TrackingSession:
    """AsyncSession proxy that records close() calls."""

    def __init__(self, session: AsyncSession) -> None:
        self._session = session
        self.closed = False

    def __getattr__(self, name: str) -> Any:
        return getattr(self._session, name)

    async def close(self) -> None:
        self.closed = True
        await self._session.close()


def _fresh_session_factory(
    engine: AsyncEngine,
) -> async_sessionmaker[AsyncSession]:
    return async_sessionmaker(
        engine, class_=AsyncSession, expire_on_commit=False, autoflush=False
    )


async def test_clean_expired_scan_sessions(
    engine: AsyncEngine,
    db_session: AsyncSession,
    test_user: Any,
) -> None:
    """Test scheduler function that cleans expired scan sessions."""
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

    real_session_factory = _fresh_session_factory(engine)
    created_sessions: list[_TrackingSession] = []

    def session_factory() -> Any:
        tracked = _TrackingSession(real_session_factory())
        created_sessions.append(tracked)
        return tracked

    # Run the scheduler function directly
    await clean_expired_scan_sessions(session_factory)

    assert len(created_sessions) == 1
    assert created_sessions[0].closed is True

    async with real_session_factory() as verify_session:
        verify_repository = ScanSessionRepository(verify_session)
        # Check that the expired session is deleted
        expired = await verify_repository.get(expired_session.id, include_deleted=True)
        assert expired is not None
        assert expired.deleted_at is not None

        # Check that the valid session is not deleted
        valid = await verify_repository.get(valid_session.id)
        assert valid is not None
        assert valid.deleted_at is None

    # Cleanup
    await db_session.delete(expired_session)
    await db_session.delete(valid_session)
    await db_session.commit()


async def test_clean_expired_sessions_with_specific_date(
    db_session: AsyncSession,
    scan_session_repository: ScanSessionRepository,
    test_user: Any,
) -> None:
    """Test cleaning expired sessions using a specific date."""
    # Create two sessions that expire at different times
    today = datetime.now()

    # Session that expires in 3 days
    session_1 = ScanSession(
        name='Session 1',
        user_id=test_user.id,
        items=[],
        expires_at=today + timedelta(days=3),
    )

    # Session that expires in 5 days
    session_2 = ScanSession(
        name='Session 2',
        user_id=test_user.id,
        items=[],
        expires_at=today + timedelta(days=5),
    )

    db_session.add(session_1)
    db_session.add(session_2)
    await db_session.commit()
    await db_session.refresh(session_1)
    await db_session.refresh(session_2)

    # Set future date to 4 days from now, which should only make session_1 expired
    future_date = today + timedelta(days=4)

    # Get expired sessions at the future date
    expired_sessions = await scan_session_repository.get_expired(future_date)
    assert len(expired_sessions) == 1
    assert expired_sessions[0].id == session_1.id

    # Clean sessions that are expired at the future date
    cleaned_count = await scan_session_repository.clean_expired(future_date)
    assert cleaned_count == 1

    # Check that session_1 is deleted and session_2 is not
    s1 = await scan_session_repository.get(session_1.id, include_deleted=True)
    assert s1 is not None
    assert s1.deleted_at is not None

    s2 = await scan_session_repository.get(session_2.id)
    assert s2 is not None
    assert s2.deleted_at is None

    # Cleanup
    await db_session.delete(session_1)
    await db_session.delete(session_2)
    await db_session.commit()


async def test_get_expired_boundary_and_default_now(
    db_session: AsyncSession,
    scan_session_repository: ScanSessionRepository,
    test_user: Any,
) -> None:
    """get_expired includes expires_at <= now and defaults to aware UTC."""
    now = datetime(2026, 12, 22, 12, 0, 0, tzinfo=timezone.utc)
    expired_before = ScanSession(
        name='Expired Before',
        user_id=test_user.id,
        items=[],
        expires_at=now - timedelta(hours=1),
    )
    expired_equal = ScanSession(
        name='Expired Equal',
        user_id=test_user.id,
        items=[],
        expires_at=now,
    )
    active_after = ScanSession(
        name='Active After',
        user_id=test_user.id,
        items=[],
        expires_at=now + timedelta(hours=1),
    )
    deleted_expired = ScanSession(
        name='Deleted Expired',
        user_id=test_user.id,
        items=[],
        expires_at=now - timedelta(hours=2),
        deleted_at=now,
    )
    created = [expired_before, expired_equal, active_after, deleted_expired]
    db_session.add_all(created)
    await db_session.commit()
    for item in created:
        await db_session.refresh(item)

    try:
        expired_ids = {
            item.id for item in await scan_session_repository.get_expired(now)
        }
        assert expired_before.id in expired_ids
        assert expired_equal.id in expired_ids
        assert active_after.id not in expired_ids
        assert deleted_expired.id not in expired_ids

        captured_tz: list[Any] = []

        class _RecordingDateTime(datetime):
            @classmethod
            def now(cls, tz: Any = None) -> Any:
                captured_tz.append(tz)
                return datetime.now(tz)

        with patch('backend.repositories.scan_session.datetime', _RecordingDateTime):
            await scan_session_repository.get_expired()

        assert captured_tz == [timezone.utc]
    finally:
        for item in created:
            await db_session.delete(item)
        await db_session.commit()


async def test_get_expired_and_clean_normalize_now(
    engine: AsyncEngine,
    db_session: AsyncSession,
    scan_session_repository: ScanSessionRepository,
    test_user: Any,
) -> None:
    """Naive now is treated as UTC and aware now is converted to UTC."""
    fixed = datetime(2026, 12, 22, 12, 0, 0, tzinfo=timezone.utc)
    expired = ScanSession(
        name='Expired Normalization',
        user_id=test_user.id,
        items=[],
        expires_at=fixed - timedelta(hours=1),
    )
    active = ScanSession(
        name='Active Normalization',
        user_id=test_user.id,
        items=[],
        expires_at=fixed + timedelta(hours=1),
    )
    created = [expired, active]
    db_session.add_all(created)
    await db_session.commit()
    for item in created:
        await db_session.refresh(item)

    try:
        naive_now = fixed.replace(tzinfo=None)
        aware_other = fixed.astimezone(timezone(timedelta(hours=3)))

        expected_ids = {
            item.id for item in await scan_session_repository.get_expired(fixed)
        }
        assert expired.id in expected_ids
        assert active.id not in expected_ids

        naive_ids = {
            item.id for item in await scan_session_repository.get_expired(naive_now)
        }
        assert naive_ids == expected_ids

        aware_ids = {
            item.id for item in await scan_session_repository.get_expired(aware_other)
        }
        assert aware_ids == expected_ids

        cleaned = await scan_session_repository.clean_expired(naive_now)
        assert cleaned == 1

        async with _fresh_session_factory(engine)() as verify_session:
            verify_repository = ScanSessionRepository(verify_session)
            refreshed = await verify_repository.get(expired.id, include_deleted=True)
            assert refreshed is not None
            assert refreshed.deleted_at is not None
    finally:
        for item in created:
            await db_session.delete(item)
        await db_session.commit()


async def test_clean_expired_is_atomic_and_idempotent(
    engine: AsyncEngine,
    db_session: AsyncSession,
    scan_session_repository: ScanSessionRepository,
    test_user: Any,
) -> None:
    """clean_expired removes all expired rows in one transaction and repeats to 0."""
    now = datetime(2026, 12, 22, 12, 0, 0, tzinfo=timezone.utc)
    expired_equal = ScanSession(
        name='Expired Equal Clean',
        user_id=test_user.id,
        items=[],
        expires_at=now,
    )
    expired_past = ScanSession(
        name='Expired Past Clean',
        user_id=test_user.id,
        items=[],
        expires_at=now - timedelta(days=1),
    )
    active = ScanSession(
        name='Active Clean',
        user_id=test_user.id,
        items=[],
        expires_at=now + timedelta(days=1),
    )
    created = [expired_equal, expired_past, active]
    db_session.add_all(created)
    await db_session.commit()
    for item in created:
        await db_session.refresh(item)

    try:
        first_count = await scan_session_repository.clean_expired(now)
        assert first_count == 2

        async with _fresh_session_factory(engine)() as verify_session:
            verify_repository = ScanSessionRepository(verify_session)
            for expired_item in (expired_equal, expired_past):
                row = await verify_repository.get(expired_item.id, include_deleted=True)
                assert row is not None
                assert row.deleted_at is not None
            active_row = await verify_repository.get(active.id)
            assert active_row is not None
            assert active_row.deleted_at is None

        second_count = await scan_session_repository.clean_expired(now)
        assert second_count == 0

        async with _fresh_session_factory(engine)() as verify_session:
            verify_repository = ScanSessionRepository(verify_session)
            for expired_item in (expired_equal, expired_past):
                row = await verify_repository.get(expired_item.id, include_deleted=True)
                assert row is not None
                assert row.deleted_at is not None
    finally:
        for item in created:
            await db_session.delete(item)
        await db_session.commit()


async def test_clean_expired_rolls_back_on_soft_delete_error(
    engine: AsyncEngine,
    db_session: AsyncSession,
    scan_session_repository: ScanSessionRepository,
    test_user: Any,
) -> None:
    """A failure on the second expired row rolls back the whole cleanup."""
    now = datetime(2026, 12, 22, 12, 0, 0, tzinfo=timezone.utc)
    first = ScanSession(
        name='Expired Rollback 1',
        user_id=test_user.id,
        items=[],
        expires_at=now - timedelta(days=2),
    )
    second = ScanSession(
        name='Expired Rollback 2',
        user_id=test_user.id,
        items=[],
        expires_at=now - timedelta(days=1),
    )
    created = [first, second]
    db_session.add_all(created)
    await db_session.commit()
    for item in created:
        await db_session.refresh(item)
    created_ids = [item.id for item in created]

    try:
        original_soft_delete = scan_session_repository.soft_delete
        calls = 0
        commit_flags: list[bool] = []

        async def failing_soft_delete(session_id: int, commit: bool = True) -> Any:
            nonlocal calls
            calls += 1
            commit_flags.append(commit)
            if calls == 2:
                raise RuntimeError('simulated soft_delete failure')
            return await original_soft_delete(session_id, commit=commit)

        with patch.object(
            scan_session_repository,
            'soft_delete',
            new=AsyncMock(side_effect=failing_soft_delete),
        ):
            with pytest.raises(RuntimeError, match='simulated soft_delete failure'):
                await scan_session_repository.clean_expired(now)

        assert calls == 2
        assert commit_flags == [False, False]
        usable_rows = await scan_session_repository.get_expired(now)
        assert set(created_ids) <= {row.id for row in usable_rows}
        refreshed = await scan_session_repository.get(
            created_ids[0], include_deleted=True
        )
        assert refreshed is not None
        assert refreshed.deleted_at is None

        async with _fresh_session_factory(engine)() as verify_session:
            verify_repository = ScanSessionRepository(verify_session)
            for session_id in created_ids:
                row = await verify_repository.get(session_id, include_deleted=True)
                assert row is not None
                assert row.deleted_at is None
    finally:
        async with _fresh_session_factory(engine)() as cleanup_session:
            for session_id in created_ids:
                row = await cleanup_session.get(ScanSession, session_id)
                if row is not None:
                    await cleanup_session.delete(row)
            await cleanup_session.commit()


async def test_clean_expired_rolls_back_on_commit_error(
    engine: AsyncEngine,
    db_session: AsyncSession,
    scan_session_repository: ScanSessionRepository,
    test_user: Any,
) -> None:
    """A failure of the final commit rolls back all soft-deletes."""
    now = datetime(2026, 12, 22, 12, 0, 0, tzinfo=timezone.utc)
    first = ScanSession(
        name='Expired Commit Failure 1',
        user_id=test_user.id,
        items=[],
        expires_at=now - timedelta(days=2),
    )
    second = ScanSession(
        name='Expired Commit Failure 2',
        user_id=test_user.id,
        items=[],
        expires_at=now - timedelta(days=1),
    )
    created = [first, second]
    db_session.add_all(created)
    await db_session.commit()
    for item in created:
        await db_session.refresh(item)
    created_ids = [item.id for item in created]

    try:
        original_rollback = scan_session_repository.session.rollback
        rollback_calls = 0

        async def tracking_rollback() -> None:
            nonlocal rollback_calls
            rollback_calls += 1
            await original_rollback()

        commit_spy = AsyncMock(side_effect=RuntimeError('simulated commit failure'))
        rollback_spy = AsyncMock(side_effect=tracking_rollback)
        with (
            patch.object(scan_session_repository.session, 'commit', new=commit_spy),
            patch.object(scan_session_repository.session, 'rollback', new=rollback_spy),
        ):
            with pytest.raises(RuntimeError, match='simulated commit failure'):
                await scan_session_repository.clean_expired(now)

        assert commit_spy.await_count == 1
        assert rollback_calls == 1
        usable_rows = await scan_session_repository.get_expired(now)
        assert set(created_ids) <= {row.id for row in usable_rows}

        async with _fresh_session_factory(engine)() as verify_session:
            verify_repository = ScanSessionRepository(verify_session)
            for session_id in created_ids:
                row = await verify_repository.get(session_id, include_deleted=True)
                assert row is not None
                assert row.deleted_at is None
    finally:
        async with _fresh_session_factory(engine)() as cleanup_session:
            for session_id in created_ids:
                row = await cleanup_session.get(ScanSession, session_id)
                if row is not None:
                    await cleanup_session.delete(row)
            await cleanup_session.commit()
