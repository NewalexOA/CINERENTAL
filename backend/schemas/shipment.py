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


class ShipmentWithBookings(ShipmentResponse):
    """Shipment response with its positions."""

    bookings: List[BookingInProject] = Field(default_factory=list)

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


class ShipmentUpdate(BaseModel):
    """Update shipment request schema (partial update)."""

    name: Optional[str] = Field(None, max_length=255, title='Shipment Name')
    description: Optional[str] = Field(None, max_length=1000, title='Description')
    notes: Optional[str] = Field(None, max_length=1000, title='Notes')
    contact_client_id: Optional[int] = Field(None, title='Contact Client ID')
    status: Optional[ShipmentStatus] = Field(None, title='Shipment Status')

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
