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

FINAL_SHIPMENT_STATUSES = (
    ShipmentStatus.COMPLETED,
    ShipmentStatus.CANCELLED,
)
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
    current = ensure_timezone_aware(now) if now is not None else datetime.now(
        timezone.utc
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

    has_returned = any(
        booking.actual_return_date is not None for booking in live
    )
    all_closed = all(is_position_closed(booking) for booking in live)
    if has_returned and all_closed:
        return ShipmentStatus.COMPLETED

    return status_for_period(shipment.start_date, shipment.end_date, now)


async def sync_shipment_statuses(
    session_factory: Callable[[], AsyncSession],
    now: Optional[datetime] = None,
) -> int:
    """Recalculate statuses of unfinished, non-deleted shipments.

    Locks candidate shipment rows and their live positions in ascending id
    order, applies the same completion cascade as manual/automatic completion
    when a shipment becomes COMPLETED, and commits once.  Returns the number
    of changed shipments.
    """
    current = ensure_timezone_aware(now) if now is not None else datetime.now(
        timezone.utc
    )
    session = session_factory()
    try:
        shipments_result = await session.execute(
            select(Shipment)
            .where(
                Shipment.deleted_at.is_(None),
                Shipment.status.notin_(FINAL_SHIPMENT_STATUSES),
            )
            .order_by(Shipment.id.asc())
            .with_for_update()
        )
        shipments = list(shipments_result.scalars().all())
        if not shipments:
            return 0

        shipment_ids = [shipment.id for shipment in shipments]
        bookings_result = await session.execute(
            select(Booking)
            .where(
                Booking.shipment_id.in_(shipment_ids),
                Booking.removed_from_shipment_at.is_(None),
            )
            .order_by(Booking.id.asc())
            .with_for_update()
        )
        live_by_shipment: dict[int, List[Booking]] = {
            shipment_id: [] for shipment_id in shipment_ids
        }
        for booking in bookings_result.scalars().all():
            live_by_shipment[booking.shipment_id].append(booking)

        booking_repository = BookingRepository(session)
        changed = 0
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
            changed += 1

        await session.commit()
        return changed
    except Exception:
        await session.rollback()
        raise
    finally:
        await session.close()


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
