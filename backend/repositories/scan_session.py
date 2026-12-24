"""Scan session repository module.

This module provides repository for scan sessions.
"""

from datetime import datetime, timezone
from typing import List, Optional

from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from backend.models import ScanSession
from backend.repositories.base import BaseRepository


def _normalize_now(now: Optional[datetime]) -> datetime:
    """Normalize datetime to timezone-aware UTC.

    Args:
        now: Current datetime or None to use the current UTC time

    Returns:
        Timezone-aware UTC datetime
    """
    if now is None:
        return datetime.now(timezone.utc)
    if now.tzinfo is None:
        return now.replace(tzinfo=timezone.utc)
    return now.astimezone(timezone.utc)


class ScanSessionRepository(BaseRepository[ScanSession]):
    """Repository for scan sessions."""

    def __init__(self, session: AsyncSession) -> None:
        """Initialize repository.

        Args:
            session: Database session
        """
        super().__init__(session, ScanSession)

    async def get_all_active(self) -> List[ScanSession]:
        """Get all active non-deleted scan sessions.

        Returns:
            List of scan sessions
        """
        now = datetime.now(timezone.utc)
        query = (
            select(self.model)
            .where(
                self.model.deleted_at.is_(None),
                self.model.expires_at > now,
            )
            .order_by(self.model.created_at.desc())
        )

        result = await self.session.execute(query)
        return list(result.scalars().all())

    async def get_by_user(self, user_id: int) -> List[ScanSession]:
        """Get all active scan sessions for a user OR sessions with no user_id.

        Args:
            user_id: User ID

        Returns:
            List of scan sessions
        """
        now = datetime.now(timezone.utc)
        query = (
            select(self.model)
            .where(
                or_(self.model.user_id == user_id, self.model.user_id.is_(None)),
                self.model.deleted_at.is_(None),
                self.model.expires_at > now,
            )
            .order_by(self.model.created_at.desc())
        )

        result = await self.session.execute(query)
        return list(result.scalars().all())

    async def get_expired(self, now: Optional[datetime] = None) -> List[ScanSession]:
        """Get all expired scan sessions.

        Args:
            now: Current datetime (defaults to current time, normalized to UTC)

        Returns:
            List of expired scan sessions
        """
        normalized_now = _normalize_now(now)

        query = select(self.model).where(
            self.model.expires_at <= normalized_now,
            self.model.deleted_at.is_(None),
        )

        result = await self.session.execute(query)
        return list(result.scalars().all())

    async def clean_expired(self, now: Optional[datetime] = None) -> int:
        """Soft-delete all expired scan sessions in a single transaction.

        Sets `deleted_at` on each expired session and commits once.

        Args:
            now: Current datetime (defaults to current time, normalized to UTC)

        Returns:
            Number of soft-deleted sessions
        """
        try:
            expired_sessions = await self.get_expired(now)
            deleted_count = 0
            for expired_session in expired_sessions:
                deleted = await self.soft_delete(expired_session.id, commit=False)
                if deleted is not None:
                    deleted_count += 1
            await self.session.commit()
        except Exception:
            await self.session.rollback()
            raise

        return deleted_count
