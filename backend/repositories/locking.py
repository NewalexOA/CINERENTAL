"""Shared row-locking helpers for write scenarios (AD-7).

Every write scenario locks rows in the same order:

``projects`` (by id) -> ``shipments`` (affected ids ascending) ->
``bookings`` (existing ids ascending) -> ``equipment`` (ids ascending).

All helpers load locked rows with ``populate_existing`` so the identity map
holds the values observed after the locks were acquired. Callers must use the
returned rows (or re-query after the locks) and re-check all invariants that
depend on the locked rows.
"""

from typing import Dict, Iterable, List, Optional

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from backend.models import Booking, Equipment, Project, Shipment


async def lock_project_row(session: AsyncSession, project_id: int) -> Optional[Project]:
    """Lock and return a project row, including soft-deleted rows."""
    result = await session.execute(
        select(Project)
        .where(Project.id == project_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    return result.scalars().first()


async def lock_shipment_row(
    session: AsyncSession, shipment_id: int
) -> Optional[Shipment]:
    """Lock and return a shipment row, including soft-deleted rows."""
    result = await session.execute(
        select(Shipment)
        .where(Shipment.id == shipment_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    return result.scalars().first()


async def lock_booking_rows(
    session: AsyncSession, booking_ids: Iterable[int]
) -> Dict[int, Booking]:
    """Lock and return existing bookings ordered by ascending id."""
    ids = sorted(set(booking_ids))
    if not ids:
        return {}
    result = await session.execute(
        select(Booking)
        .where(Booking.id.in_(ids))
        .order_by(Booking.id.asc())
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    bookings = list(result.scalars().all())
    return {booking.id: booking for booking in bookings}


async def lock_equipment_rows(
    session: AsyncSession, equipment_ids: Iterable[int]
) -> List[Equipment]:
    """Lock equipment rows ordered by ascending id and return fresh entities.

    The loaded equipment rows use ``populate_existing`` so the identity map
    holds the values observed after the locks were acquired; callers must read
    the returned rows (or query again) instead of trusting instances loaded
    before the lock.
    """
    ids = sorted(set(equipment_ids))
    if not ids:
        return []
    result = await session.execute(
        select(Equipment)
        .where(Equipment.id.in_(ids))
        .order_by(Equipment.id.asc())
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    return list(result.scalars().all())
