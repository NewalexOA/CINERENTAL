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

from backend.models import Booking, Equipment, Project, Shipment, ShipmentStatus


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


async def lock_shipment_of_project(
    session: AsyncSession,
    project_id: int,
    shipment_id: int,
    *,
    include_deleted: bool = False,
) -> Optional[Shipment]:
    """Lock one shipment only after verifying its project and deletion state."""
    conditions = [
        Shipment.id == shipment_id,
        Shipment.project_id == project_id,
    ]
    if not include_deleted:
        conditions.append(Shipment.deleted_at.is_(None))
    result = await session.execute(
        select(Shipment)
        .where(*conditions)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    return result.unique().scalar_one_or_none()


async def lock_shipments_for_project(
    session: AsyncSession, project_id: int
) -> List[Shipment]:
    """Lock all shipments of a project, including soft-deleted, ascending id."""
    result = await session.execute(
        select(Shipment)
        .where(Shipment.project_id == project_id)
        .order_by(Shipment.id.asc())
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    return list(result.scalars().all())


async def lock_bookings_for_project(
    session: AsyncSession, project_id: int
) -> List[Booking]:
    """Lock all bookings of a project, ascending id, fresh entities."""
    result = await session.execute(
        select(Booking)
        .where(Booking.project_id == project_id)
        .order_by(Booking.id.asc())
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    return list(result.scalars().all())


async def lock_unfinished_shipments(
    session: AsyncSession,
    *,
    after_id: int = 0,
    limit: Optional[int] = None,
) -> List[Shipment]:
    """Lock non-deleted shipments in BOOKED/ACTIVE/OVERDUE, ascending id.

    Used by the periodic shipment status sync so concurrent writers serialize
    on the same lock order (shipments ascending, then their live positions).
    Rows already locked by a concurrent transaction are skipped
    (``SKIP LOCKED``) and will be picked up by the next sync pass.  ``after_id``
    and ``limit`` implement keyset batching so the sync never holds locks on
    every unfinished shipment in one long transaction.
    """
    query = (
        select(Shipment)
        .where(
            Shipment.deleted_at.is_(None),
            Shipment.status.in_(
                (
                    ShipmentStatus.BOOKED,
                    ShipmentStatus.ACTIVE,
                    ShipmentStatus.OVERDUE,
                )
            ),
            Shipment.id > after_id,
        )
        .order_by(Shipment.id.asc())
        .with_for_update(skip_locked=True)
        .execution_options(populate_existing=True)
    )
    if limit is not None:
        query = query.limit(limit)
    result = await session.execute(query)
    return list(result.scalars().all())


async def lock_live_bookings_for_shipments(
    session: AsyncSession, shipment_ids: Iterable[int]
) -> List[Booking]:
    """Lock live positions of the given shipments, ascending booking id."""
    ids = sorted(set(shipment_ids))
    if not ids:
        return []
    result = await session.execute(
        select(Booking)
        .where(
            Booking.shipment_id.in_(ids),
            Booking.removed_from_shipment_at.is_(None),
        )
        .order_by(Booking.id.asc())
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    return list(result.scalars().all())


async def lock_bookings_for_shipment(
    session: AsyncSession, shipment_id: int
) -> List[Booking]:
    """Lock all bookings of a shipment, ascending id, fresh entities."""
    result = await session.execute(
        select(Booking)
        .where(Booking.shipment_id == shipment_id)
        .order_by(Booking.id.asc())
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    return list(result.scalars().all())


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
