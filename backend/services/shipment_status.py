"""Shipment status lifecycle rules and background synchronization.

Statuses are derived from the shipment period and its live positions:
``BOOKED`` before the start, ``ACTIVE`` inside the period, ``OVERDUE`` after
the end, and ``COMPLETED`` once all live positions are returned.  A manually
cancelled shipment keeps ``CANCELLED``.
"""

from datetime import datetime, timezone
from typing import Callable, Iterable, List, Optional

from loguru import logger
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from backend.core.timezone_utils import ensure_timezone_aware
from backend.models import Booking, BookingStatus, Shipment, ShipmentStatus
from backend.repositories import BookingRepository
from backend.repositories.locking import (
    lock_live_bookings_for_shipments,
    lock_unfinished_shipments,
)

SYNC_BATCH_SIZE = 100
CLOSED_BOOKING_STATUSES = (
    BookingStatus.COMPLETED,
    BookingStatus.CANCELLED,
)


def live_positions(bookings: Iterable[Booking]) -> List[Booking]:
    """Return positions that still belong to the shipment (AD-14)."""
    return [
        booking
        for booking in bookings
        if getattr(booking, 'removed_from_shipment_at', None) is None
    ]


def is_position_closed(booking: Booking) -> bool:
    """A position is closed when returned or in a final booking status."""
    return (
        booking.actual_return_date is not None
        or booking.booking_status in CLOSED_BOOKING_STATUSES
    )


def status_for_period(
    start_date: datetime,
    end_date: datetime,
    now: Optional[datetime] = None,
) -> ShipmentStatus:
    """Return the time-based shipment status for a non-empty shipment."""
    current = (
        ensure_timezone_aware(now) if now is not None else datetime.now(timezone.utc)
    )
    start = ensure_timezone_aware(start_date)
    end = ensure_timezone_aware(end_date)
    if current < start:
        return ShipmentStatus.BOOKED
    if current >= end:
        return ShipmentStatus.OVERDUE
    return ShipmentStatus.ACTIVE


def compute_shipment_status(
    shipment: Shipment,
    bookings: Iterable[Booking],
    now: Optional[datetime] = None,
) -> ShipmentStatus:
    """Derive the shipment status from its period and live positions.

    Rules:
    - ``CANCELLED`` is sticky;
    - a shipment without live positions is ``BOOKED``;
    - all live positions closed and at least one returned -> ``COMPLETED``;
    - otherwise the status follows the period (BOOKED/ACTIVE/OVERDUE).
    """
    if shipment.status == ShipmentStatus.CANCELLED:
        return ShipmentStatus.CANCELLED

    live = live_positions(bookings)
    if not live:
        return ShipmentStatus.BOOKED

    has_returned = any(booking.actual_return_date is not None for booking in live)
    all_closed = all(is_position_closed(booking) for booking in live)
    if has_returned and all_closed:
        return ShipmentStatus.COMPLETED

    return status_for_period(shipment.start_date, shipment.end_date, now)


async def recalculate_shipment_status(
    session: AsyncSession,
    shipment: Shipment,
    *,
    now: Optional[datetime] = None,
) -> bool:
    """Recalculate one locked shipment status in the caller's transaction.

    The live positions are read fresh after the caller's position changes and
    the same completion cascade is applied when the shipment becomes
    COMPLETED.  ``CANCELLED`` is sticky.  Flush-only: the caller commits.
    Returns True when the status changed.
    """
    if shipment.status == ShipmentStatus.CANCELLED:
        return False

    result = await session.execute(
        select(Booking)
        .where(
            Booking.shipment_id == shipment.id,
            Booking.removed_from_shipment_at.is_(None),
        )
        .order_by(Booking.id.asc())
        .execution_options(populate_existing=True)
    )
    live_bookings = list(result.scalars().all())
    new_status = compute_shipment_status(shipment, live_bookings, now)
    if new_status == shipment.status:
        return False

    old_status = shipment.status
    shipment.status = new_status
    if (
        new_status == ShipmentStatus.COMPLETED
        and old_status != ShipmentStatus.COMPLETED
    ):
        await BookingRepository(session).apply_completion_cascade(shipment.id)
    await session.flush()
    return True


async def sync_shipment_statuses(
    session_factory: Callable[[], AsyncSession],
    now: Optional[datetime] = None,
) -> int:
    """Recalculate statuses of unfinished, non-deleted shipments.

    Candidates are processed in keyset batches, each in its own transaction:
    candidate shipment rows are locked in ascending id order with
    ``SKIP LOCKED`` (a shipment being modified by a concurrent writer is left
    for the next pass and never blocks the sync), then their live positions
    are locked in ascending id order.  A transition to COMPLETED applies the
    same completion cascade as manual/automatic completion.  A failure in one
    batch is rolled back and logged without discarding the other batches.
    Returns the number of changed shipments.
    """
    current = (
        ensure_timezone_aware(now) if now is not None else datetime.now(timezone.utc)
    )
    changed = 0
    last_id = 0
    while True:
        session = session_factory()
        shipments: List[Shipment] = []
        try:
            shipments = await lock_unfinished_shipments(
                session,
                after_id=last_id,
                limit=SYNC_BATCH_SIZE,
            )
            if not shipments:
                break
            last_id = shipments[-1].id

            shipment_ids = [shipment.id for shipment in shipments]
            live_bookings = await lock_live_bookings_for_shipments(
                session, shipment_ids
            )
            live_by_shipment: dict[int, List[Booking]] = {
                shipment_id: [] for shipment_id in shipment_ids
            }
            for booking in live_bookings:
                live_by_shipment[booking.shipment_id].append(booking)

            booking_repository = BookingRepository(session)
            batch_changed = 0
            for shipment in shipments:
                new_status = compute_shipment_status(
                    shipment, live_by_shipment[shipment.id], current
                )
                if new_status == shipment.status:
                    continue
                old_status = shipment.status
                shipment.status = new_status
                if (
                    new_status == ShipmentStatus.COMPLETED
                    and old_status != ShipmentStatus.COMPLETED
                ):
                    await booking_repository.apply_completion_cascade(shipment.id)
                batch_changed += 1

            await session.commit()
            changed += batch_changed
        except Exception:
            await session.rollback()
            logger.exception(
                'Failed to sync shipment statuses after shipment id {}', last_id
            )
            if not shipments:
                break
        finally:
            await session.close()
    return changed


async def sync_shipment_statuses_job(
    session_factory: Callable[[], AsyncSession],
) -> None:
    """Scheduler entrypoint for the periodic shipment status sync."""
    try:
        changed = await sync_shipment_statuses(session_factory)
        if changed:
            logger.info('Synced {} shipment status(es)', changed)
    except Exception:
        logger.exception('Failed to sync shipment statuses')
