"""Shared equipment availability predicate (AD-14).

Availability conflicts are checked against live positions only:
``CONFIRMED``/``ACTIVE``/``OVERDUE``, not soft-deleted (``bookings.deleted_at``
is NULL), in non-deleted shipments/projects and without an explicit
``removed_from_shipment_at`` marker.  Explicitly removed positions are always
excluded; legacy soft-deleted rows are also excluded from availability checks
so a mistakenly deleted booking does not block a new rental.
"""

from datetime import datetime
from typing import List, Optional

from sqlalchemy import and_, or_
from sqlalchemy.sql.elements import ColumnElement

from backend.models import Booking, BookingStatus, Project, Shipment

CONFLICTING_BOOKING_STATUSES = (
    BookingStatus.CONFIRMED,
    BookingStatus.ACTIVE,
    BookingStatus.OVERDUE,
)


def availability_conflict_conditions(
    equipment_id: int,
    start_date: datetime,
    end_date: datetime,
    exclude_booking_id: Optional[int] = None,
) -> List[ColumnElement[bool]]:
    """Return WHERE conditions for overlapping live bookings of equipment."""
    conditions: List[ColumnElement[bool]] = [
        Booking.equipment_id == equipment_id,
        Booking.booking_status.in_(CONFLICTING_BOOKING_STATUSES),
        Booking.deleted_at.is_(None),
        Booking.removed_from_shipment_at.is_(None),
        Shipment.deleted_at.is_(None),
        Project.deleted_at.is_(None),
        or_(
            and_(
                Booking.start_date < end_date,
                Booking.end_date > start_date,
            ),
            and_(
                Booking.start_date <= start_date,
                Booking.end_date >= end_date,
            ),
        ),
    ]
    if exclude_booking_id is not None:
        conditions.append(Booking.id != exclude_booking_id)
    return conditions
