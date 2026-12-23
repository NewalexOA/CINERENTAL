"""Equipment repository module.

This module provides database operations for managing rental equipment,
including inventory tracking, availability status, and maintenance records.
"""

from datetime import datetime, timezone
from typing import Any, List, Optional, Protocol, TypeVar, Union
from uuid import UUID

from sqlalchemy import Column, ScalarSelect, and_, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import joinedload
from sqlalchemy.sql import Select

from backend.exceptions import BusinessError
from backend.models.booking import Booking, BookingStatus
from backend.models.equipment import Equipment, EquipmentStatus
from backend.models.project import Project
from backend.models.shipment import Shipment
from backend.repositories import BaseRepository

T = TypeVar('T')


class HasBookingStatus(Protocol):
    """Protocol for models with booking_status attribute."""

    booking_status: Column[BookingStatus]


class EquipmentRepository(BaseRepository[Equipment]):
    """Repository for managing equipment entities."""

    def __init__(self, session: AsyncSession) -> None:
        """Initialize equipment repository.

        Args:
            session: SQLAlchemy async session
        """
        super().__init__(model=Equipment, session=session)

    async def get_by_barcode(self, barcode: str) -> Optional[Equipment]:
        """Get equipment by barcode.

        Args:
            barcode: Equipment barcode

        Returns:
            Equipment if found, None otherwise

        Note:
            Search is case-sensitive using simple equality for debugging
        """
        query: Select[tuple[Equipment]] = select(Equipment).where(
            and_(
                Equipment.barcode == barcode,
                Equipment.deleted_at.is_(None),
            )
        )
        result = await self.session.execute(query)
        return result.scalar_one_or_none()

    async def get_by_serial_number(self, serial_number: str) -> Optional[Equipment]:
        """Get equipment by serial number.

        Args:
            serial_number: Equipment serial number

        Returns:
            Equipment if found, None otherwise
        """
        query: Select[tuple[Equipment]] = select(self.model).where(
            self.model.serial_number == serial_number
        )
        result: Optional[Equipment] = await self.session.scalar(query)
        return result

    async def get_by_category(self, category_id: int) -> List[Equipment]:
        """Get equipment by category.

        Args:
            category_id: Category ID

        Returns:
            List of equipment in category
        """
        query: Select[tuple[Equipment]] = select(Equipment).where(
            and_(Equipment.category_id == category_id, Equipment.deleted_at.is_(None))
        )
        result = await self.session.execute(query)
        return list(result.scalars().all())

    async def get_available(
        self, start_date: datetime, end_date: datetime
    ) -> List[Equipment]:
        """Get available equipment for given period.

        Args:
            start_date: Start date of period
            end_date: End date of period

        Returns:
            List of available equipment
        """
        booked_equipment = (
            select(Booking.equipment_id)
            .join(Shipment, Booking.shipment_id == Shipment.id)
            .join(Project, Booking.project_id == Project.id)
            .where(
                and_(
                    Booking.start_date < end_date,
                    Booking.end_date > start_date,
                    Booking.booking_status.in_(
                        [
                            BookingStatus.PENDING,
                            BookingStatus.CONFIRMED,
                            BookingStatus.ACTIVE,
                        ]
                    ),
                    Booking.deleted_at.is_(None),
                    Booking.removed_from_shipment_at.is_(None),
                    Shipment.deleted_at.is_(None),
                    Project.deleted_at.is_(None),
                )
            )
            .distinct()
        )
        query = select(Equipment).where(
            and_(
                Equipment.status == EquipmentStatus.AVAILABLE,
                ~Equipment.id.in_(booked_equipment),
            )
        )
        result = await self.session.scalars(query)
        return list(result.all())

    async def get_equipment_list(
        self,
        category_id: Optional[int] = None,
        status: Optional[EquipmentStatus] = None,
        available_from: Optional[datetime] = None,
        available_to: Optional[datetime] = None,
        skip: int = 0,
        limit: int = 100,
    ) -> List[Equipment]:
        """Get equipment list with filtering and pagination.

        Args:
            category_id: Filter by category ID
            status: Filter by equipment status
            available_from: Filter by availability start date
            available_to: Filter by availability end date
            skip: Number of records to skip
            limit: Maximum number of records to return

        Returns:
            List of equipment items
        """
        query = select(Equipment).where(Equipment.deleted_at.is_(None))

        if category_id is not None:
            query = query.where(Equipment.category_id == category_id)
        if status is not None:
            query = query.where(Equipment.status == status)
        if available_from is not None and available_to is not None:
            bookings_subquery = self._build_availability_subquery(
                available_from, available_to
            )
            query = query.where(
                and_(
                    Equipment.status == EquipmentStatus.AVAILABLE,
                    Equipment.id.not_in(bookings_subquery),
                )
            )

        query = query.offset(skip).limit(limit)
        result = await self.session.execute(query)
        return list(result.scalars().all())

    def _build_availability_subquery(
        self, available_from: datetime, available_to: datetime
    ) -> ScalarSelect[Any]:
        """Build subquery for checking equipment availability.

        Args:
            available_from: Start date to check availability
            available_to: End date to check availability

        Returns:
            SQLAlchemy scalar subquery for availability check
        """
        return (
            select(Booking.equipment_id)
            .join(Shipment, Booking.shipment_id == Shipment.id)
            .join(Project, Booking.project_id == Project.id)
            .where(
                and_(
                    Booking.booking_status != BookingStatus.CANCELLED,
                    Booking.deleted_at.is_(None),
                    Booking.removed_from_shipment_at.is_(None),
                    Shipment.deleted_at.is_(None),
                    Project.deleted_at.is_(None),
                    or_(
                        and_(
                            Booking.start_date <= available_from,
                            Booking.end_date >= available_from,
                        ),
                        and_(
                            Booking.start_date <= available_to,
                            Booking.end_date >= available_to,
                        ),
                        and_(
                            Booking.start_date >= available_from,
                            Booking.end_date <= available_to,
                        ),
                    ),
                )
            )
            .distinct()
            .scalar_subquery()
        )

    async def search(
        self,
        query_str: str,
        sort_by: Optional[str] = None,
        sort_order: Optional[str] = 'asc',
        include_deleted: bool = False,
    ) -> List[Equipment]:
        """Search for equipment by name, description, barcode, or serial number.

        Args:
            query_str: Search query string
            include_deleted: Whether to include deleted equipment in search results

        Returns:
            List of matching equipment
        """
        query = select(Equipment).where(
            or_(
                Equipment.name.ilike(f'%{query_str}%'),
                Equipment.description.ilike(f'%{query_str}%'),
                Equipment.barcode.ilike(f'%{query_str}%'),
                Equipment.serial_number.ilike(f'%{query_str}%'),
            )
        )

        if not include_deleted:
            query = query.where(Equipment.deleted_at.is_(None))

        result = await self.session.execute(query)
        return list(result.scalars().all())

    async def check_availability(
        self,
        equipment_id: int,
        start_date: datetime,
        end_date: datetime,
        exclude_booking_id: Optional[int] = None,
        *,
        include_overdue: bool = False,
    ) -> bool:
        """Check if equipment is available for the specified period.

        Args:
            equipment_id: Equipment ID
            start_date: Start date
            end_date: End date
            exclude_booking_id: Booking ID to exclude from check (optional)

        Returns:
            True if equipment is available, False otherwise
        """
        # First check if equipment exists and is in a valid status
        equipment = await self.get(equipment_id)
        if not equipment:
            return False

        valid_equipment_statuses = [EquipmentStatus.AVAILABLE, EquipmentStatus.RENTED]
        if equipment.status not in valid_equipment_statuses:
            return False

        # Equipment without serial number (consumables) is always available
        # as we assume unlimited quantity in stock
        if not equipment.serial_number or equipment.serial_number.strip() == '':
            return True

        # For equipment with serial number, check for overlapping bookings
        booking_statuses = [BookingStatus.CONFIRMED, BookingStatus.ACTIVE]
        if include_overdue:
            booking_statuses.append(BookingStatus.OVERDUE)
        query = (
            select(Booking)
            .join(Shipment, Booking.shipment_id == Shipment.id)
            .join(Project, Booking.project_id == Project.id)
            .where(
                and_(
                    Booking.equipment_id == equipment_id,
                    Booking.booking_status.in_(booking_statuses),
                    Booking.deleted_at.is_(None),
                    Booking.removed_from_shipment_at.is_(None),
                    Shipment.deleted_at.is_(None),
                    Project.deleted_at.is_(None),
                    or_(
                        # Existing booking overlaps with requested period
                        and_(
                            Booking.start_date < end_date,
                            Booking.end_date > start_date,
                        ),
                        # Requested period is within existing booking
                        and_(
                            Booking.start_date <= start_date,
                            Booking.end_date >= end_date,
                        ),
                    ),
                )
            )
        )

        if exclude_booking_id:
            query = query.where(Booking.id != exclude_booking_id)

        result = await self.session.execute(query.limit(1))
        return result.scalar_one_or_none() is None

    async def get_by_status(self, status: EquipmentStatus) -> List[Equipment]:
        """Get equipment by status.

        Args:
            status: Equipment status

        Returns:
            List of equipment with specified status
        """
        result = await self.session.execute(
            select(Equipment).where(Equipment.status == status)
        )
        return list(result.scalars().all())

    async def get(
        self, id: Union[int, UUID], include_deleted: bool = False
    ) -> Optional[Equipment]:
        """Get equipment by ID.

        Args:
            id: Equipment ID
            include_deleted: Whether to include deleted equipment

        Returns:
            Equipment if found, None otherwise
        """
        return await super().get(id=id, include_deleted=include_deleted)

    async def delete(self, id: Union[int, UUID]) -> bool:
        """Delete equipment by ID.

        Args:
            id: Equipment ID

        Returns:
            True if equipment was deleted, False otherwise
        """
        return await super().delete(id=id)

    async def get_bookings(self, equipment_id: int) -> List[Booking]:
        """Get equipment bookings.

        Args:
            equipment_id: Equipment ID

        Returns:
            List of bookings
        """
        query = (
            select(Booking)
            .where(Booking.equipment_id == equipment_id)
            .options(joinedload(Booking.equipment))
        )
        result = await self.session.execute(query)
        return list(result.scalars().all())

    async def get_list(
        self,
        skip: int = 0,
        limit: int = 100,
        status: Optional[EquipmentStatus] = None,
        category_id: Optional[int] = None,
        category_ids: Optional[List[int]] = None,
        query: Optional[str] = None,
        available_from: Optional[datetime] = None,
        available_to: Optional[datetime] = None,
        include_deleted: bool = False,
    ) -> List[Equipment]:
        """Get list of equipment with optional filtering and search."""
        try:
            stmt = select(Equipment)

            # Фильтрация удалённых элементов, если include_deleted=False
            if not include_deleted:
                stmt = stmt.where(Equipment.deleted_at.is_(None))

            if status:
                stmt = stmt.where(Equipment.status == status)

            # Use category_ids if provided, otherwise fall back to category_id
            if category_ids:
                stmt = stmt.where(Equipment.category_id.in_(category_ids))
            elif category_id:
                stmt = stmt.where(Equipment.category_id == category_id)

            if query:
                search_pattern = f'%{query}%'
                stmt = stmt.where(
                    or_(
                        Equipment.name.ilike(search_pattern),
                        Equipment.description.ilike(search_pattern),
                        Equipment.barcode.ilike(search_pattern),
                        Equipment.serial_number.ilike(search_pattern),
                    )
                )

            # Add date filtering if both dates are provided
            if available_from and available_to:
                # Get equipment IDs that are not booked during the specified period
                booked_equipment = (
                    select(Booking.equipment_id)
                    .join(Shipment, Booking.shipment_id == Shipment.id)
                    .join(Project, Booking.project_id == Project.id)
                    .where(
                        and_(
                            Booking.start_date < available_to,
                            Booking.end_date > available_from,
                            Booking.booking_status.in_(
                                [
                                    BookingStatus.PENDING,
                                    BookingStatus.CONFIRMED,
                                    BookingStatus.ACTIVE,
                                ]
                            ),
                            Booking.deleted_at.is_(None),
                            Booking.removed_from_shipment_at.is_(None),
                            Shipment.deleted_at.is_(None),
                            Project.deleted_at.is_(None),
                        )
                    )
                    .distinct()
                )
                stmt = stmt.where(~Equipment.id.in_(booked_equipment))

            stmt = stmt.offset(skip).limit(limit)
            result = await self.session.execute(stmt)
            return list(result.scalars().all())

        except Exception as e:
            raise BusinessError(
                'Failed to get equipment list',
                details={'error': str(e)},
            ) from e

    def get_paginatable_query(
        self,
        status: Optional[EquipmentStatus] = None,
        category_id: Optional[int] = None,
        category_ids: Optional[List[int]] = None,
        query: Optional[str] = None,
        available_from: Optional[datetime] = None,
        available_to: Optional[datetime] = None,
        include_deleted: bool = False,
    ) -> Select:
        """Get a paginatable query for equipment with optional filtering and search.

        Args:
            status: Filter by equipment status
            category_id: Filter by category ID (deprecated, use category_ids)
            category_ids: Filter by list of category IDs (includes subcategories)
            query: Search query
            available_from: Filter by availability start date
            available_to: Filter by availability end date
            include_deleted: Whether to include deleted equipment

        Returns:
            SQLAlchemy Select query object
        """
        stmt = select(Equipment).options(joinedload(Equipment.category))

        # Filter deleted items if include_deleted=False
        if not include_deleted:
            stmt = stmt.where(Equipment.deleted_at.is_(None))

        if status:
            stmt = stmt.where(Equipment.status == status)

        # Use category_ids if provided, otherwise fall back to category_id
        if category_ids:
            stmt = stmt.where(Equipment.category_id.in_(category_ids))
        elif category_id:
            stmt = stmt.where(Equipment.category_id == category_id)

        if query:
            search_pattern = f'%{query}%'
            stmt = stmt.where(
                or_(
                    Equipment.name.ilike(search_pattern),
                    Equipment.description.ilike(search_pattern),
                    Equipment.barcode.ilike(search_pattern),
                    Equipment.serial_number.ilike(search_pattern),
                )
            )

        # Add date filtering if both dates are provided
        if available_from and available_to:
            # Get equipment IDs that are not booked during the specified period
            booked_equipment = (
                select(Booking.equipment_id)
                .join(Shipment, Booking.shipment_id == Shipment.id)
                .join(Project, Booking.project_id == Project.id)
                .where(
                    and_(
                        Booking.start_date < available_to,
                        Booking.end_date > available_from,
                        Booking.booking_status.in_(
                            [
                                BookingStatus.PENDING,
                                BookingStatus.CONFIRMED,
                                BookingStatus.ACTIVE,
                            ]
                        ),
                        Booking.deleted_at.is_(None),
                        Booking.removed_from_shipment_at.is_(None),
                        Shipment.deleted_at.is_(None),
                        Project.deleted_at.is_(None),
                    )
                )
                .distinct()
            )
            stmt = stmt.where(~Equipment.id.in_(booked_equipment))

        # Order by name by default for consistent pagination
        stmt = stmt.order_by(Equipment.name)

        return stmt

    def get_count_query(
        self,
        status: Optional[EquipmentStatus] = None,
        category_id: Optional[int] = None,
        category_ids: Optional[List[int]] = None,
        query: Optional[str] = None,
        available_from: Optional[datetime] = None,
        available_to: Optional[datetime] = None,
        include_deleted: bool = False,
    ) -> Select:
        """Get a count query for equipment with optional filtering and search.

        This method is similar to get_paginatable_query but without ORDER BY
        clause to avoid PostgreSQL GROUP BY issues when counting.

        Args:
            status: Filter by equipment status
            category_id: Filter by category ID (deprecated, use category_ids)
            category_ids: Filter by list of category IDs (includes subcategories)
            query: Search query
            available_from: Filter by availability start date
            available_to: Filter by availability end date
            include_deleted: Whether to include deleted equipment

        Returns:
            SQLAlchemy Select query object without ORDER BY
        """
        stmt = select(Equipment)

        # Filter deleted items if include_deleted=False
        if not include_deleted:
            stmt = stmt.where(Equipment.deleted_at.is_(None))

        if status:
            stmt = stmt.where(Equipment.status == status)

        # Use category_ids if provided, otherwise fall back to category_id
        if category_ids:
            stmt = stmt.where(Equipment.category_id.in_(category_ids))
        elif category_id:
            stmt = stmt.where(Equipment.category_id == category_id)

        if query:
            search_pattern = f'%{query}%'
            stmt = stmt.where(
                or_(
                    Equipment.name.ilike(search_pattern),
                    Equipment.description.ilike(search_pattern),
                    Equipment.barcode.ilike(search_pattern),
                    Equipment.serial_number.ilike(search_pattern),
                )
            )

        # Add date filtering if both dates are provided
        if available_from and available_to:
            # Get equipment IDs that are not booked during the specified period
            booked_equipment = (
                select(Booking.equipment_id)
                .join(Shipment, Booking.shipment_id == Shipment.id)
                .join(Project, Booking.project_id == Project.id)
                .where(
                    and_(
                        Booking.start_date < available_to,
                        Booking.end_date > available_from,
                        Booking.booking_status.in_(
                            [
                                BookingStatus.PENDING,
                                BookingStatus.CONFIRMED,
                                BookingStatus.ACTIVE,
                            ]
                        ),
                        Booking.deleted_at.is_(None),
                        Booking.removed_from_shipment_at.is_(None),
                        Shipment.deleted_at.is_(None),
                        Project.deleted_at.is_(None),
                    )
                )
                .distinct()
            )
            stmt = stmt.where(~Equipment.id.in_(booked_equipment))

        return stmt

    async def get_active_projects_for_equipment(
        self, equipment_ids: List[int]
    ) -> List[dict]:
        """Get active projects for given equipment IDs.

        This method retrieves active booking information for the specified equipment
        items, including project details and booking dates.

        Args:
            equipment_ids: List of equipment IDs to get projects for

        Returns:
            List of dictionaries containing:
                - equipment_id: Equipment ID
                - project_id: Project ID
                - project_name: Project name
                - start_date: Booking start date
                - end_date: Booking end date
        """
        if not equipment_ids:
            return []

        now = datetime.now(timezone.utc)
        query = (
            select(
                Booking.equipment_id,
                Project.id.label('project_id'),
                Project.name.label('project_name'),
                Booking.start_date,
                Booking.end_date,
            )
            .join(Project, Booking.project_id == Project.id)
            .join(Shipment, Booking.shipment_id == Shipment.id)
            .where(
                Booking.equipment_id.in_(equipment_ids),
                Booking.booking_status.in_(
                    [
                        BookingStatus.PENDING,  # Черновик
                        BookingStatus.ACTIVE,  # Активен
                    ]
                ),
                Booking.end_date >= now,  # Only current and future bookings
                Booking.deleted_at.is_(None),
                Booking.removed_from_shipment_at.is_(None),
                Shipment.deleted_at.is_(None),
                Project.deleted_at.is_(None),
            )
            .order_by(Booking.start_date)
        )

        result = await self.session.execute(query)
        return [dict(row._mapping) for row in result.fetchall()]
