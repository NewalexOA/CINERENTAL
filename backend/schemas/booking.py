"""Booking schema module.

This module defines Pydantic models for booking data validation,
including request/response schemas for creating and managing rental records.
"""

from datetime import datetime
from decimal import Decimal
from typing import Optional

from pydantic import BaseModel, ConfigDict, Field, model_validator

from backend.models import BookingStatus, PaymentStatus
from backend.schemas.equipment import EquipmentResponse
from backend.schemas.project import ProjectBase, YearRangeMixin


class BookingBase(BaseModel):
    """Base booking schema — shared fields for request and response models.

    Do NOT use directly as a request body. Year-range validation lives on
    input schemas (BookingCreate / BookingUpdate / BookingPatch) via
    YearRangeMixin.
    """

    equipment_id: int = Field(
        ..., title='Equipment ID', description='ID of the equipment being booked'
    )
    client_id: int = Field(
        ..., title='Client ID', description='ID of the client making the booking'
    )
    start_date: datetime = Field(
        ..., title='Start Date', description='Start date of the booking'
    )
    end_date: datetime = Field(
        ..., title='End Date', description='End date of the booking'
    )
    total_amount: Decimal = Field(
        ..., title='Total Amount', description='Total amount for the booking'
    )
    quantity: int = Field(
        1, title='Quantity', description='Quantity of equipment items in this booking'
    )
    project_id: Optional[int] = Field(
        None,
        title='Project ID',
        description='ID of the project this booking belongs to',
    )

    model_config = ConfigDict(
        from_attributes=True,
        ser_json_bytes='utf8',
        ser_json_timedelta='iso8601',
        validate_default=True,
    )


class BookingCreate(YearRangeMixin):
    """Create booking request schema.

    ``project_id`` and ``shipment_id`` are required: every booking belongs to
    a shipment of a project.  ``client_id`` is optional and, when present, must
    equal the project's main client.  ``contact_client_id`` is not accepted —
    the server copies it from the shipment.
    """

    equipment_id: int = Field(
        ..., title='Equipment ID', description='ID of the equipment being booked'
    )
    client_id: Optional[int] = Field(
        None,
        title='Client ID',
        description='Optional; must equal the project main client when sent',
    )
    start_date: datetime = Field(
        ..., title='Start Date', description='Start date of the booking'
    )
    end_date: datetime = Field(
        ..., title='End Date', description='End date of the booking'
    )
    total_amount: Decimal = Field(
        ..., title='Total Amount', description='Total amount for the booking'
    )
    quantity: int = Field(
        1, title='Quantity', description='Quantity of equipment items in this booking'
    )
    project_id: int = Field(
        ..., title='Project ID', description='ID of the project this booking belongs to'
    )
    shipment_id: int = Field(
        ...,
        title='Shipment ID',
        description='ID of the shipment this booking belongs to',
    )

    @model_validator(mode='before')
    @classmethod
    def _reject_contact_client_id(cls, data: object) -> object:
        if isinstance(data, dict) and 'contact_client_id' in data:
            raise ValueError('contact_client_id is not accepted; use the shipment')
        return data

    model_config = ConfigDict(
        from_attributes=True,
        ser_json_bytes='utf8',
        ser_json_timedelta='iso8601',
        validate_default=True,
    )


class BatchBookingCreate(YearRangeMixin):
    """Batch item schema; project and shipment come from query parameters."""

    equipment_id: int = Field(
        ..., title='Equipment ID', description='ID of the equipment being booked'
    )
    client_id: Optional[int] = Field(
        None,
        title='Client ID',
        description='Optional; must equal the project main client when sent',
    )
    start_date: datetime = Field(
        ..., title='Start Date', description='Start date of the booking'
    )
    end_date: datetime = Field(
        ..., title='End Date', description='End date of the booking'
    )
    total_amount: Decimal = Field(
        Decimal('0'),
        title='Total Amount',
        description='Total amount for the booking',
    )
    quantity: int = Field(
        1, title='Quantity', description='Quantity of equipment items in this booking'
    )
    project_id: Optional[int] = Field(
        None,
        title='Project ID',
        description='Optional; must match the query project_id when sent',
    )
    shipment_id: Optional[int] = Field(
        None,
        title='Shipment ID',
        description='Optional; must match the query shipment_id when sent',
    )

    @model_validator(mode='before')
    @classmethod
    def _reject_contact_client_id(cls, data: object) -> object:
        if isinstance(data, dict) and 'contact_client_id' in data:
            raise ValueError('contact_client_id is not accepted; use the shipment')
        return data

    model_config = ConfigDict(
        from_attributes=True,
        ser_json_bytes='utf8',
        ser_json_timedelta='iso8601',
        validate_default=True,
    )


class BookingUpdate(YearRangeMixin):
    """Update booking request schema.

    Only dates, quantity and membership assertions are accepted.  Statuses are
    changed by their dedicated endpoints; ``client_id``, ``equipment_id``,
    ``contact_client_id`` and lifecycle timestamps are rejected.
    """

    start_date: Optional[datetime] = Field(
        None, title='Start Date', description='Start date of the booking'
    )
    end_date: Optional[datetime] = Field(
        None, title='End Date', description='End date of the booking'
    )
    quantity: Optional[int] = Field(
        None, title='Quantity', description='Quantity of equipment items'
    )
    project_id: Optional[int] = Field(
        None,
        title='Project ID',
        description='Optional membership assertion; must match the booking project',
    )
    shipment_id: Optional[int] = Field(
        None,
        title='Shipment ID',
        description='Optional membership assertion; must match the booking shipment',
    )

    model_config = ConfigDict(
        from_attributes=True,
        ser_json_bytes='utf8',
        ser_json_timedelta='iso8601',
        validate_default=True,
        extra='forbid',
    )


class BookingPatch(YearRangeMixin):
    """Partial booking update request schema for PATCH /api/v1/bookings/{id}.

    Statuses are not accepted here; they are changed through
    PUT /api/v1/bookings/{id} or the /status and /payment endpoints.
    project_id is not accepted by PATCH and is not changed by these endpoints.
    """

    start_date: Optional[datetime] = Field(
        None, title='Start Date', description='Start date of the booking'
    )
    end_date: Optional[datetime] = Field(
        None, title='End Date', description='End date of the booking'
    )
    quantity: Optional[int] = Field(
        None, title='Quantity', description='Quantity of equipment items'
    )

    model_config = ConfigDict(
        from_attributes=True,
        ser_json_bytes='utf8',
        ser_json_timedelta='iso8601',
        validate_default=True,
        extra='forbid',
    )


class BookingResponse(BookingBase):
    """Booking response schema."""

    id: int
    shipment_id: int
    contact_client_id: Optional[int] = None
    booking_status: BookingStatus
    payment_status: PaymentStatus
    created_at: datetime
    updated_at: datetime
    equipment_name: str
    client_name: str
    project_name: Optional[str] = None
    shipment_name: Optional[str] = None
    contact_client_name: Optional[str] = None

    model_config = ConfigDict(
        from_attributes=True,
        ser_json_bytes='utf8',
        ser_json_timedelta='iso8601',
        validate_default=True,
    )


class BookingWithDetails(BookingBase):
    """Booking schema with additional details.

    Extends:
        BookingBase

    Attributes:
        id: Booking ID
        created_at: Creation timestamp
        updated_at: Last update timestamp
        booking_status: Current booking status
        payment_status: Current payment status
        equipment: Equipment details
        project: Project details if associated
        client_name: Client name (optional)
    """

    id: int
    shipment_id: Optional[int] = None
    contact_client_id: Optional[int] = None
    created_at: datetime
    updated_at: datetime
    booking_status: BookingStatus
    payment_status: PaymentStatus
    equipment: Optional[EquipmentResponse] = None
    project: Optional[ProjectBase] = None
    client_name: Optional[str] = None
    project_name: Optional[str] = None
    shipment_name: Optional[str] = None
    contact_client_name: Optional[str] = None

    model_config = ConfigDict(
        from_attributes=True,
        ser_json_bytes='utf8',
        ser_json_timedelta='iso8601',
        validate_default=True,
    )
