"""Schema package.

This package defines Pydantic models for request/response validation.
"""

from backend.models.booking import BookingStatus, PaymentStatus
from backend.models.client import ClientStatus
from backend.models.document import DocumentStatus, DocumentType
from backend.models.equipment import EquipmentStatus
from backend.models.project import ProjectStatus
from backend.models.shipment import ShipmentStatus
from backend.schemas.booking import (
    BatchBookingCreate,
    BookingBase,
    BookingCreate,
    BookingPatch,
    BookingResponse,
    BookingUpdate,
    BookingWithDetails,
)
from backend.schemas.category import (
    CategoryCreate,
    CategoryResponse,
    CategoryUpdate,
    CategoryWithEquipmentCount,
)
from backend.schemas.client import (
    ClientBase,
    ClientCreate,
    ClientResponse,
    ClientUpdate,
)
from backend.schemas.document import (
    DocumentBase,
    DocumentCreate,
    DocumentResponse,
    DocumentUpdate,
)
from backend.schemas.equipment import (
    BookingConflictInfo,
    EquipmentAvailabilityResponse,
    EquipmentBase,
    EquipmentCreate,
    EquipmentResponse,
    EquipmentUpdate,
    EquipmentWithCategory,
    RegenerateBarcodeRequest,
    StatusTimelineResponse,
)
from backend.schemas.project import (
    BookingCreateForProject,
    BookingInProject,
    ClientInfo,
    DateFilterType,
    EquipmentPrintItem,
    ProjectAcceptanceApply,
    ProjectBase,
    ProjectBookingResponse,
    ProjectCreate,
    ProjectCreateWithBookings,
    ProjectPaymentStatusUpdate,
    ProjectPrint,
    ProjectResponse,
    ProjectUpdate,
    ProjectWithBookings,
    ShipmentSummary,
)
from backend.schemas.scan_session import (
    EquipmentItemInput,
    EquipmentItemResponse,
    ScanSessionCreate,
    ScanSessionResponse,
    ScanSessionUpdate,
)
from backend.schemas.shipment import (
    ShipmentBookingResponse,
    ShipmentCreate,
    ShipmentResponse,
    ShipmentUpdate,
    ShipmentWithBookings,
)

__all__ = [
    # Status enums
    'BookingStatus',
    'PaymentStatus',
    'ClientStatus',
    'DocumentStatus',
    'DocumentType',
    'EquipmentStatus',
    'ProjectStatus',
    'ShipmentStatus',
    # Booking schemas
    'BatchBookingCreate',
    'BookingBase',
    'BookingCreate',
    'BookingPatch',
    'BookingResponse',
    'BookingUpdate',
    'BookingWithDetails',
    # Client schemas
    'ClientBase',
    'ClientCreate',
    'ClientResponse',
    'ClientUpdate',
    # Document schemas
    'DocumentBase',
    'DocumentCreate',
    'DocumentResponse',
    'DocumentUpdate',
    # Equipment schemas
    'EquipmentBase',
    'EquipmentCreate',
    'EquipmentResponse',
    'EquipmentUpdate',
    'EquipmentWithCategory',
    'RegenerateBarcodeRequest',
    'StatusTimelineResponse',
    'EquipmentAvailabilityResponse',
    'BookingConflictInfo',
    # Category schemas
    'CategoryCreate',
    'CategoryResponse',
    'CategoryUpdate',
    'CategoryWithEquipmentCount',
    'CategoryTree',
    # Project schemas
    'ProjectBase',
    'ProjectAcceptanceApply',
    'ProjectCreate',
    'ProjectResponse',
    'ProjectUpdate',
    'ProjectWithBookings',
    'BookingInProject',
    'BookingCreateForProject',
    'ProjectCreateWithBookings',
    'ProjectPaymentStatusUpdate',
    'ClientInfo',
    'EquipmentPrintItem',
    'ProjectPrint',
    'DateFilterType',
    'ProjectBookingResponse',
    'ShipmentSummary',
    # Shipment schemas
    'ShipmentBookingResponse',
    'ShipmentCreate',
    'ShipmentResponse',
    'ShipmentUpdate',
    'ShipmentWithBookings',
    # Scan Session
    'EquipmentItemInput',
    'EquipmentItemResponse',
    'ScanSessionCreate',
    'ScanSessionUpdate',
    'ScanSessionResponse',
]
