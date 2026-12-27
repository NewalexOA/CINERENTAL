"""Shipment schemas.

Request and response models for nested project shipments.
"""

from datetime import datetime
from typing import List, Optional

from pydantic import BaseModel, ConfigDict, Field, field_validator

from backend.models import ShipmentStatus
from backend.schemas.project import (
    BookingCreateForProject,
    BookingInProject,
    ProjectBookingResponse,
    YearRangeMixin,
)


class ShipmentResponse(BaseModel):
    """Shipment card response schema."""

    id: int
    project_id: int
    project_name: str = ''
    number: int
    name: str
    contact_client_id: int
    contact_client_name: str = ''
    start_date: datetime
    end_date: datetime
    status: ShipmentStatus
    description: Optional[str] = None
    notes: Optional[str] = None
    created_at: Optional[datetime] = None
    updated_at: Optional[datetime] = None

    model_config = ConfigDict(
        from_attributes=True,
        ser_json_bytes='utf8',
        ser_json_timedelta='iso8601',
        validate_default=True,
    )


class ShipmentDateConflict(BaseModel):
    """A position whose dates were kept because the new period conflicts.

    ``reason`` is a stable machine-readable code (currently
    ``equipment_unavailable``) that clients localize for display.
    """

    booking_id: int = Field(..., title='Booking ID')
    equipment_id: int = Field(..., title='Equipment ID')
    current_start_date: datetime = Field(..., title='Current Start Date')
    current_end_date: datetime = Field(..., title='Current End Date')
    requested_start_date: datetime = Field(..., title='Requested Start Date')
    requested_end_date: datetime = Field(..., title='Requested End Date')
    reason: str = Field(
        ...,
        title='Conflict Reason',
        description=(
            'Stable conflict reason code; currently equipment_unavailable '
            '(equipment cannot be booked for the requested period)'
        ),
    )

    model_config = ConfigDict(
        from_attributes=True,
        ser_json_bytes='utf8',
        ser_json_timedelta='iso8601',
    )


class ShipmentWithBookings(ShipmentResponse):
    """Shipment response with its positions."""

    bookings: List[BookingInProject] = Field(default_factory=list)
    date_conflicts: List[ShipmentDateConflict] = Field(
        default_factory=list,
        title='Date Conflicts',
        description=(
            'Positions kept with their current dates because the requested '
            'period conflicts with equipment availability; populated by PATCH, '
            'empty for other responses'
        ),
    )

    model_config = ConfigDict(
        from_attributes=True,
        ser_json_bytes='utf8',
        ser_json_timedelta='iso8601',
        validate_default=True,
    )


class ShipmentCreate(YearRangeMixin):
    """Create shipment request schema."""

    name: Optional[str] = Field(None, max_length=255, title='Shipment Name')
    contact_client_id: Optional[int] = Field(None, title='Contact Client ID')
    start_date: Optional[datetime] = Field(None, title='Start Date')
    end_date: Optional[datetime] = Field(None, title='End Date')
    description: Optional[str] = Field(None, max_length=1000, title='Description')
    notes: Optional[str] = Field(None, max_length=1000, title='Notes')
    bookings: List[BookingCreateForProject] = Field(
        ...,
        min_length=1,
        title='Bookings',
        description='Shipment positions; at least one is required',
    )

    @field_validator('name', mode='before')
    @classmethod
    def _validate_name(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            return None
        if not isinstance(value, str):
            raise ValueError('Shipment name must be a string')
        trimmed = value.strip()
        if not trimmed:
            raise ValueError('Shipment name cannot be empty')
        return trimmed

    model_config = ConfigDict(
        from_attributes=True,
        extra='forbid',
        ser_json_bytes='utf8',
        ser_json_timedelta='iso8601',
        validate_default=True,
    )


class ShipmentUpdate(YearRangeMixin):
    """Update shipment request schema (partial update).

    ``start_date`` and ``end_date`` must be sent together as a non-null pair
    with duration from 1 hour to 365 days. Sending only one of them, a null
    pair or an invalid pair is rejected with 400; omitting both leaves the
    shipment period unchanged. On a valid pair, matching unreturned,
    non-removed, non-deleted positions get the new dates unless equipment
    availability conflicts, in which case they are reported in
    ``date_conflicts`` of the response.
    """

    name: Optional[str] = Field(None, max_length=255, title='Shipment Name')
    description: Optional[str] = Field(None, max_length=1000, title='Description')
    notes: Optional[str] = Field(None, max_length=1000, title='Notes')
    contact_client_id: Optional[int] = Field(None, title='Contact Client ID')
    status: Optional[ShipmentStatus] = Field(None, title='Shipment Status')
    start_date: Optional[datetime] = Field(
        None,
        title='Shipment Start Date',
        description=(
            'New shipment period start; must be sent together with end_date '
            'as a non-null pair (1 hour to 365 days). Omit both to keep the '
            'current period.'
        ),
    )
    end_date: Optional[datetime] = Field(
        None,
        title='Shipment End Date',
        description=(
            'New shipment period end; must be sent together with start_date '
            'as a non-null pair and be later than start_date.'
        ),
    )

    @field_validator('name', mode='before')
    @classmethod
    def _validate_name(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            raise ValueError('Shipment name cannot be empty')
        if not isinstance(value, str):
            raise ValueError('Shipment name must be a string')
        trimmed = value.strip()
        if not trimmed:
            raise ValueError('Shipment name cannot be empty')
        return trimmed

    model_config = ConfigDict(
        from_attributes=True,
        extra='forbid',
        ser_json_bytes='utf8',
        ser_json_timedelta='iso8601',
    )


class ShipmentBookingResponse(ProjectBookingResponse):
    """Paginated position schema for the shipment page."""

    project_id: int
    project_name: str = ''
    shipment_id: int
    shipment_name: str = ''
    contact_client_id: Optional[int] = None
    contact_client_name: Optional[str] = None
    equipment_description: Optional[str] = Field(None, title='Equipment Description')
    actual_return_date: Optional[datetime] = Field(
        default=None,
        title='Actual Return Date',
        description=(
            'Date the position was accepted back with the equipment; null '
            'until acceptance or after acceptance is reverted'
        ),
    )
