"""Shipment repository module.

This module provides repository functionality for the Shipment model.
"""

from typing import List, Optional

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import joinedload

from backend.models import Shipment
from backend.repositories.base import BaseRepository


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
        result = await self.session.execute(select(Shipment).where(*conditions))
        return result.scalar_one_or_none()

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
