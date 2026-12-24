"""Shipment model module.

A shipment groups equipment bookings inside a project and carries its own
contact person, period and status.
"""

import enum
from datetime import datetime
from typing import TYPE_CHECKING, List, Optional

from sqlalchemy import DateTime, ForeignKey, Integer, String, UniqueConstraint
from sqlalchemy.dialects.postgresql import ENUM
from sqlalchemy.orm import Mapped, mapped_column, relationship

from backend.models.core import Base
from backend.models.mixins import SoftDeleteMixin, TimestampMixin

if TYPE_CHECKING:
    from backend.models.booking import Booking
    from backend.models.client import Client
    from backend.models.project import Project


class ShipmentStatus(str, enum.Enum):
    """Shipment status enumeration."""

    BOOKED = 'BOOKED'
    ACTIVE = 'ACTIVE'
    OVERDUE = 'OVERDUE'
    COMPLETED = 'COMPLETED'
    CANCELLED = 'CANCELLED'


shipment_status_enum = ENUM(
    ShipmentStatus,
    name='shipmentstatus',
    create_type=True,
    values_callable=lambda obj: [e.value for e in obj],
    metadata=Base.metadata,
)


class Shipment(TimestampMixin, SoftDeleteMixin, Base):
    """Shipment model.

    Attributes:
        id: Primary key
        project_id: Reference to the parent project
        number: Business number inside the project (immutable, unique)
        name: Display name
        contact_client_id: Contact person for the shipment
        start_date: Booking period start
        end_date: Booking period end
        status: Current shipment status
        description: Optional shipment description
        notes: Optional shipment notes
        project: Project relationship
        contact_client: Contact person relationship
        bookings: Bookings relationship
    """

    __tablename__ = 'shipments'
    __table_args__ = (
        UniqueConstraint('project_id', 'number', name='uq_shipments_project_id_number'),
        UniqueConstraint('project_id', 'id', name='uq_shipments_project_id_id'),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    project_id: Mapped[int] = mapped_column(
        ForeignKey('projects.id', ondelete='RESTRICT'),
        nullable=False,
        index=True,
    )
    number: Mapped[int] = mapped_column(Integer, nullable=False)
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    contact_client_id: Mapped[int] = mapped_column(
        ForeignKey('clients.id', ondelete='RESTRICT'),
        nullable=False,
        index=True,
    )
    start_date: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False
    )
    end_date: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    status: Mapped[ShipmentStatus] = mapped_column(
        shipment_status_enum,
        default=ShipmentStatus.BOOKED,
        nullable=False,
    )
    description: Mapped[Optional[str]] = mapped_column(String(1000))
    notes: Mapped[Optional[str]] = mapped_column(String(1000))

    # Relationships
    project: Mapped['Project'] = relationship(back_populates='shipments')
    contact_client: Mapped['Client'] = relationship(back_populates='shipments')
    bookings: Mapped[List['Booking']] = relationship(
        back_populates='shipment', foreign_keys='Booking.shipment_id'
    )
