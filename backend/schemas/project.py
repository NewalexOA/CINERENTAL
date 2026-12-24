"""Project schema module.

This module defines Pydantic models for project data validation,
including request/response schemas for creating and managing project records.
"""

from datetime import datetime
from enum import Enum
from typing import List, Optional

from pydantic import BaseModel, ConfigDict, Field, ValidationInfo, field_validator

from backend.core.timezone_utils import MOSCOW_TZ, ensure_timezone_aware
from backend.models import ProjectPaymentStatus, ProjectStatus, ShipmentStatus


def _validate_year(v: Optional[datetime]) -> Optional[datetime]:
    """Reject datetimes with year outside the acceptable range (2020-2100)."""
    if v is not None and (v.year < 2020 or v.year > 2100):
        raise ValueError(f'Year {v.year} is outside the acceptable range (2020-2100)')
    return v


class YearRangeMixin(BaseModel):
    """Enforces year range on declared start_date/end_date fields.

    Apply to INPUT schemas only. Never mix into a Base or Response class,
    since response models hydrate from legacy DB rows that may contain
    out-of-range years from before this validation existed.
    """

    @field_validator('start_date', 'end_date', check_fields=False)
    @classmethod
    def _validate_year_range(cls, v: Optional[datetime]) -> Optional[datetime]:
        return _validate_year(v)


class DateRange(BaseModel):
    """Date range schema for future multi-period support."""

    start_date: datetime = Field(..., title='Start Date')
    end_date: datetime = Field(..., title='End Date')

    model_config = ConfigDict(
        from_attributes=True,
        ser_json_bytes='utf8',
        ser_json_timedelta='iso8601',
        validate_default=True,
    )


class ProjectBase(BaseModel):
    """Base project schema — shared fields for request and response models.

    Do NOT use directly as a request body. Year-range validation lives on
    input schemas (ProjectCreate / ProjectUpdate) via YearRangeMixin.
    """

    name: str = Field(..., title='Project Name', description='Name of the project')
    client_id: int = Field(
        ..., title='Client ID', description='ID of the client for the project'
    )
    start_date: Optional[datetime] = Field(
        None, title='Start Date', description='Planned start date of the project'
    )
    end_date: Optional[datetime] = Field(
        None, title='End Date', description='Planned end date of the project'
    )
    description: Optional[str] = Field(
        None, title='Description', description='Description of the project'
    )
    notes: Optional[str] = Field(
        None, title='Notes', description='Additional notes for the project'
    )

    model_config = ConfigDict(
        from_attributes=True,
        ser_json_bytes='utf8',
        ser_json_timedelta='iso8601',
        validate_default=True,
    )


class ProjectCreate(ProjectBase, YearRangeMixin):
    """Create project request schema."""

    status: ProjectStatus = Field(default=ProjectStatus.DRAFT, title='Project Status')
    payment_status: ProjectPaymentStatus = Field(
        default=ProjectPaymentStatus.UNPAID, title='Payment Status'
    )


class BookingCreateForProject(YearRangeMixin):
    """Booking schema for project creation."""

    equipment_id: int = Field(..., title='Equipment ID')
    start_date: datetime = Field(..., title='Booking Start Date')
    end_date: datetime = Field(..., title='Booking End Date')
    quantity: int = Field(
        1,
        title='Quantity',
        description='Quantity of equipment items in this booking',
    )


class ProjectCreateWithBookings(ProjectCreate):
    """Create project with bookings request schema."""

    bookings: List[BookingCreateForProject] = Field(
        default_factory=list, title='Bookings'
    )


class ProjectUpdate(YearRangeMixin):
    """Update project request schema.

    Note: payment_status is not included here as it requires captcha validation
    and must be updated via the dedicated /payment-status endpoint.
    """

    name: Optional[str] = Field(None, title='Project Name')
    description: Optional[str] = Field(None, title='Description')
    client_id: Optional[int] = Field(None, title='Client ID')
    start_date: Optional[datetime] = Field(None, title='Start Date')
    end_date: Optional[datetime] = Field(None, title='End Date')
    status: Optional[ProjectStatus] = Field(None, title='Status')
    notes: Optional[str] = Field(None, title='Notes')

    model_config = ConfigDict(
        from_attributes=True,
        ser_json_bytes='utf8',
        ser_json_timedelta='iso8601',
        validate_default=True,
    )


class ProjectResponse(ProjectBase):
    """Project response schema."""

    id: int
    status: ProjectStatus
    payment_status: ProjectPaymentStatus
    created_at: datetime
    updated_at: datetime
    client_name: str
    summary_start_date: Optional[datetime] = Field(
        None,
        title='Summary Start Date',
        description=(
            'Earliest booking start across BOOKED/ACTIVE/OVERDUE/COMPLETED '
            'shipments; computed on read'
        ),
    )
    summary_end_date: Optional[datetime] = Field(
        None,
        title='Summary End Date',
        description=(
            'Latest booking end across BOOKED/ACTIVE/OVERDUE/COMPLETED '
            'shipments; computed on read'
        ),
    )

    model_config = ConfigDict(
        from_attributes=True,
        ser_json_bytes='utf8',
        ser_json_timedelta='iso8601',
        validate_default=True,
    )


class BookingInProject(BaseModel):
    """Simplified booking schema for project response."""

    id: int
    project_id: Optional[int] = None
    shipment_id: Optional[int] = None
    contact_client_id: Optional[int] = None
    equipment_id: int
    equipment_name: str
    serial_number: Optional[str] = None
    barcode: Optional[str] = None
    category_name: Optional[str] = None
    sort_path: List[int] = Field(
        default_factory=list,
        title='Category Sort Path',
        description=(
            'Category ancestry as IDs from root to the equipment category. '
            'Primary ordering key of the print form; exposed so clients can '
            'reproduce that order.'
        ),
    )
    start_date: datetime
    end_date: datetime
    actual_return_date: Optional[datetime] = Field(
        default=None,
        title='Actual Return Date',
        description=(
            'Date the position was accepted back with the equipment; null '
            'until acceptance or after acceptance is reverted'
        ),
    )
    booking_status: str
    payment_status: str
    quantity: int = 1
    has_different_dates: Optional[bool] = Field(
        default=False,
        title='Has Different Dates',
        description='True if booking dates (ignoring time) differ from project dates',
    )

    model_config = ConfigDict(
        from_attributes=True,
        ser_json_bytes='utf8',
        ser_json_timedelta='iso8601',
        validate_default=True,
    )


class BookingInProjectFuture(BookingInProject):
    """Extended booking schema for future multi-period support."""

    date_ranges: List[DateRange] = Field(
        default_factory=list,
        title='Date Ranges',
        description='List of date ranges for multi-period bookings (future feature)',
    )


class ShipmentSummary(BaseModel):
    """Shipment summary embedded into the project card response."""

    id: int
    number: int
    name: str
    contact_client_id: int
    contact_client_name: str
    start_date: datetime
    end_date: datetime
    status: ShipmentStatus

    model_config = ConfigDict(
        from_attributes=True,
        ser_json_bytes='utf8',
        ser_json_timedelta='iso8601',
        validate_default=True,
    )


class ProjectWithBookings(ProjectResponse):
    """Project response schema with bookings and shipments."""

    bookings: List[BookingInProject]
    shipments: List[ShipmentSummary] = Field(default_factory=list)
    next_shipment_number: int = Field(
        default=1,
        title='Next Shipment Number',
        description='Number the next shipment of the project will receive',
    )

    model_config = ConfigDict(
        from_attributes=True,
        ser_json_bytes='utf8',
        ser_json_timedelta='iso8601',
        validate_default=True,
    )


class ClientInfo(BaseModel):
    """Client information for print form."""

    id: int
    name: str
    company: str
    phone: Optional[str] = None

    model_config = ConfigDict(
        from_attributes=True,
    )


class PrintableCategoryInfo(BaseModel):
    """Schema for printable category information."""

    id: int
    name: str
    level: int

    model_config = ConfigDict(from_attributes=True)


class EquipmentPrintItem(BaseModel):
    """Equipment item for project print form."""

    id: int
    name: str
    description: Optional[str] = None
    serial_number: Optional[str] = None
    liability_amount: float
    quantity: int
    printable_categories: List[PrintableCategoryInfo]
    start_date: Optional[datetime] = Field(
        None, title='Booking Start Date', description='Start date of equipment booking'
    )
    end_date: Optional[datetime] = Field(
        None, title='Booking End Date', description='End date of equipment booking'
    )
    has_different_dates: Optional[bool] = Field(
        default=False,
        title='Has Different Dates',
        description='True if booking dates differ from project dates',
    )

    model_config = ConfigDict(from_attributes=True)


class ProjectPrint(BaseModel):
    """Project print form schema."""

    project: ProjectResponse
    client: ClientInfo
    equipment: List[EquipmentPrintItem]
    total_items: int
    total_liability: float
    generated_at: datetime = Field(default_factory=datetime.now)
    show_dates_column: bool = Field(
        default=False,
        title='Show Dates Column',
        description='True if any equipment has different dates from project',
    )

    model_config = ConfigDict(
        from_attributes=True,
    )


# New schemas for enhanced equipment filtering and pagination
class DateFilterType(str, Enum):
    """Enum for date filter types in project equipment view."""

    ALL = 'all'
    DIFFERENT = 'different'  # Equipment with dates different from project
    MATCHING = 'matching'  # Equipment with dates matching project


class ProjectBookingResponse(BaseModel):
    """Response schema for paginated project bookings with enhanced information."""

    id: int = Field(..., title='Booking ID')
    equipment_id: int = Field(..., title='Equipment ID')
    equipment_name: str = Field(..., title='Equipment Name')
    serial_number: Optional[str] = Field(None, title='Serial Number')
    barcode: Optional[str] = Field(None, title='Barcode')
    category_name: Optional[str] = Field(None, title='Category Name')
    category_id: Optional[int] = Field(None, title='Category ID')
    start_date: datetime = Field(..., title='Booking Start Date')
    end_date: datetime = Field(..., title='Booking End Date')
    booking_status: str = Field(..., title='Booking Status')
    payment_status: str = Field(..., title='Payment Status')
    quantity: int = Field(1, title='Quantity')
    has_different_dates: bool = Field(
        False,
        title='Has Different Dates',
        description='True if booking dates differ from project dates',
    )

    model_config = ConfigDict(
        from_attributes=True,
        ser_json_bytes='utf8',
        ser_json_timedelta='iso8601',
        validate_default=True,
    )


class ProjectPaymentStatusUpdate(BaseModel):
    """Update project payment status with captcha validation."""

    payment_status: ProjectPaymentStatus = Field(
        ...,
        title='Payment Status',
        description='New payment status for the project',
    )
    captcha_code: str = Field(
        ...,
        title='Captcha Code',
        description='4-digit captcha code for validation',
        min_length=4,
        max_length=4,
        pattern=r'^\d{4}$',
    )

    model_config = ConfigDict(
        from_attributes=True,
        ser_json_bytes='utf8',
        validate_default=True,
    )


class ProjectAcceptanceApply(BaseModel):
    """Request schema for applying equipment acceptance to project bookings.

    Both booking ID groups are applied atomically in a single transaction:
    ``accepted_booking_ids`` marks bookings as returned, while
    ``reverted_booking_ids`` cancels a previously applied acceptance.
    """

    acceptance_date: datetime = Field(
        ...,
        title='Acceptance Date',
        description='Date recorded as actual_return_date for accepted bookings',
    )
    accepted_booking_ids: List[int] = Field(
        default_factory=list,
        title='Accepted Booking IDs',
        description='Bookings to mark as accepted (COMPLETED)',
    )
    reverted_booking_ids: List[int] = Field(
        default_factory=list,
        title='Reverted Booking IDs',
        description='Bookings whose acceptance should be reverted (ACTIVE)',
    )

    accepted_booking_dates: Optional[dict[int, datetime]] = Field(
        default=None,
        description='Dates by accepted booking ID. When provided, every accepted ID '
        'must appear exactly once. Otherwise acceptance_date applies to all.',
    )

    @field_validator('accepted_booking_dates', mode='before')
    @classmethod
    def _validate_date_keys(cls, dates: object) -> object:
        # Reject aliases such as "01" before Pydantic converts them to integers.
        if isinstance(dates, dict) and any(
            not str(key).isascii()
            or not str(key).isdecimal()
            or str(key).startswith('0')
            for key in dates
        ):
            raise ValueError('Booking date keys must be canonical positive IDs')
        return dates

    @field_validator('accepted_booking_dates')
    @classmethod
    def _validate_mark_dates(
        cls, dates: Optional[dict[int, datetime]], info: ValidationInfo
    ) -> Optional[dict[int, datetime]]:
        if dates is not None:
            ids = info.data.get('accepted_booking_ids', [])
            if len(ids) != len(dates) or set(ids) != set(dates):
                raise ValueError(
                    'accepted_booking_dates must match accepted_booking_ids'
                )
            for date in dates.values():
                _validate_year(ensure_timezone_aware(date).astimezone(MOSCOW_TZ))
        return dates

    @field_validator('acceptance_date')
    @classmethod
    def _validate_acceptance_date_year(cls, v: datetime) -> datetime:
        """Reject acceptance dates outside the 2020-2100 DB CHECK range."""
        _validate_year(ensure_timezone_aware(v).astimezone(MOSCOW_TZ))
        return v

    @field_validator('reverted_booking_ids')
    @classmethod
    def _validate_disjoint_booking_ids(
        cls, v: List[int], info: ValidationInfo
    ) -> List[int]:
        """Reject a booking that appears in both acceptance groups."""
        accepted_ids = info.data.get('accepted_booking_ids', [])
        overlap = sorted(set(accepted_ids) & set(v))
        if overlap:
            raise ValueError(
                'accepted_booking_ids and reverted_booking_ids must not '
                f'overlap, got {overlap}'
            )
        return v

    model_config = ConfigDict(
        from_attributes=True,
        ser_json_bytes='utf8',
        validate_default=True,
    )
