"""Shipment repository module.

This module provides repository functionality for the Shipment model.
"""

from typing import List, Optional

from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import joinedload

from backend.models import Shipment, ShipmentStatus
from backend.repositories.base import BaseRepository
from backend.repositories.locking import (
    lock_shipment_of_project,
    lock_shipments_for_project,
)


class ShipmentRepository(BaseRepository[Shipment]):
    """Repository for managing shipments."""

    model = Shipment

    def __init__(self, session: AsyncSession) -> None:
        """Initialize repository.

        Args:
            session: SQLAlchemy async session
        """
        super().__init__(session, self.model)

    async def create(self, shipment: Shipment, commit: bool = False) -> Shipment:
        """Create a shipment and flush it without committing by default.

        Project creation owns the transaction, so the default is flush-only.
        """
        try:
            self.session.add(shipment)
            await self.session.flush()
            await self.session.refresh(shipment)
            if commit:
                await self.session.commit()
            return shipment
        except Exception:
            if commit:
                await self.session.rollback()
            raise

    async def get_by_id(
        self, shipment_id: int, include_deleted: bool = False
    ) -> Optional[Shipment]:
        """Get shipment by ID."""
        conditions = [Shipment.id == shipment_id]
        if not include_deleted:
            conditions.append(Shipment.deleted_at.is_(None))
        query = (
            select(Shipment)
            .where(*conditions)
            .options(joinedload(Shipment.contact_client))
        )
        result = await self.session.execute(query)
        return result.unique().scalar_one_or_none()

    async def get_by_project_and_id(
        self,
        project_id: int,
        shipment_id: int,
        include_deleted: bool = False,
    ) -> Optional[Shipment]:
        """Get a shipment by ID that belongs to the given project."""
        conditions = [
            Shipment.id == shipment_id,
            Shipment.project_id == project_id,
        ]
        if not include_deleted:
            conditions.append(Shipment.deleted_at.is_(None))
        query = (
            select(Shipment)
            .where(*conditions)
            .options(joinedload(Shipment.contact_client))
        )
        result = await self.session.execute(query)
        return result.unique().scalar_one_or_none()

    async def get_by_project_and_id_for_update(
        self,
        project_id: int,
        shipment_id: int,
    ) -> Optional[Shipment]:
        """Lock and return a non-deleted shipment of the project."""
        shipment = await lock_shipment_of_project(self.session, project_id, shipment_id)
        if shipment is None:
            return None
        await self.session.refresh(shipment, ['contact_client'])
        return shipment

    async def get_next_number(self, project_id: int) -> int:
        """Return the next shipment number including soft-deleted rows."""
        query = select(func.coalesce(func.max(Shipment.number), 0)).where(
            Shipment.project_id == project_id
        )
        result = await self.session.execute(query)
        return int(result.scalar_one() or 0) + 1

    async def get_by_project(
        self,
        project_id: int,
        include_deleted: bool = False,
    ) -> List[Shipment]:
        """Get project shipments ordered by their fixed number."""
        query = (
            select(Shipment)
            .where(Shipment.project_id == project_id)
            .options(joinedload(Shipment.contact_client))
            .order_by(Shipment.number.asc())
        )
        if not include_deleted:
            query = query.where(Shipment.deleted_at.is_(None))
        result = await self.session.execute(query)
        return list(result.unique().scalars().all())

    async def lock_by_project(self, project_id: int) -> List[Shipment]:
        """Lock all shipments of a project, including deleted, ordered by ID."""
        return await lock_shipments_for_project(self.session, project_id)

    async def soft_delete_shipment(self, shipment_id: int) -> int:
        """Set ``deleted_at`` on a live shipment. Flush-only."""
        stmt = (
            update(Shipment)
            .where(
                Shipment.id == shipment_id,
                Shipment.deleted_at.is_(None),
            )
            .values(deleted_at=func.now())
            .execution_options(synchronize_session=False)
        )
        result = await self.session.execute(stmt)
        await self.session.flush()
        return int(getattr(result, 'rowcount', 0) or 0)

    async def soft_delete_by_project(self, project_id: int) -> int:
        """Set ``deleted_at`` on live shipments of a project. Flush-only.

        Only rows with ``deleted_at IS NULL`` are touched so the original
        timestamps of already deleted shipments are preserved.
        """
        stmt = (
            update(Shipment)
            .where(
                Shipment.project_id == project_id,
                Shipment.deleted_at.is_(None),
            )
            .values(deleted_at=func.now())
            .execution_options(synchronize_session=False)
        )
        result = await self.session.execute(stmt)
        await self.session.flush()
        return int(getattr(result, 'rowcount', 0) or 0)

    async def has_unfinished_for_project(self, project_id: int) -> bool:
        """Return True when the project has a live unfinished shipment.

        Unfinished means ``BOOKED``, ``ACTIVE`` or ``OVERDUE``. Deleted
        shipments and shipments in ``COMPLETED`` or ``CANCELLED`` do not
        block project completion.
        """
        query = (
            select(Shipment.id)
            .where(
                Shipment.project_id == project_id,
                Shipment.deleted_at.is_(None),
                Shipment.status.in_(
                    [
                        ShipmentStatus.BOOKED,
                        ShipmentStatus.ACTIVE,
                        ShipmentStatus.OVERDUE,
                    ]
                ),
            )
            .limit(1)
        )
        result = await self.session.execute(query)
        return result.scalar_one_or_none() is not None

    async def get_first_by_project(self, project_id: int) -> Optional[Shipment]:
        """Get the project's active shipment with number 1, if any."""
        query = (
            select(Shipment)
            .where(
                Shipment.project_id == project_id,
                Shipment.number == 1,
                Shipment.deleted_at.is_(None),
            )
            .options(joinedload(Shipment.contact_client))
        )
        result = await self.session.execute(query)
        return result.unique().scalar_one_or_none()
