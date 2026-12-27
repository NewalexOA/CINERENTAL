"""Query operations for project service.

This module contains methods for querying and filtering projects.
"""

from datetime import datetime
from typing import Any, List, Optional, Tuple

from loguru import logger
from sqlalchemy import ARRAY, Integer, and_, case, cast, exists, func, or_, select
from sqlalchemy.dialects.postgresql import array as pg_array
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from backend.constants.log_messages import ClientLogMessages, ProjectLogMessages
from backend.core.timezone_utils import truncate_to_minute_utc
from backend.exceptions import NotFoundError
from backend.exceptions.messages import ProjectErrorMessages
from backend.models import (
    Client,
    Project,
    ProjectPaymentStatus,
    ProjectStatus,
    Shipment,
)
from backend.models.booking import Booking
from backend.models.category import Category
from backend.models.equipment import Equipment
from backend.repositories import ClientRepository, ProjectRepository, ShipmentRepository


def _escape_like(value: str) -> str:
    """Escape LIKE wildcard characters in a user search term."""
    return value.replace('\\', '\\\\').replace('%', '\\%').replace('_', '\\_')


class QueryOperations:
    """Class for handling project query operations."""

    def __init__(self, db_session: AsyncSession) -> None:
        """Initialize query operations.

        Args:
            db_session: Database session
        """
        self.db_session = db_session
        self.repository = ProjectRepository(db_session)
        self.client_repository = ClientRepository(db_session)
        self.shipment_repository = ShipmentRepository(db_session)

    async def get_projects(
        self,
        limit: int = 100,
        offset: int = 0,
        client_id: Optional[int] = None,
        status: Optional[ProjectStatus] = None,
        payment_status: Optional[ProjectPaymentStatus] = None,
        start_date: Optional[datetime] = None,
        end_date: Optional[datetime] = None,
        query: Optional[str] = None,
    ) -> Tuple[List[Project], int]:
        """Get projects with pagination and filtering.

        Args:
            limit: Maximum number of projects to return
            offset: Number of projects to skip
            client_id: Filter by project main client ID or a non-deleted
                shipment contact client ID
            status: Filter by project status
            payment_status: Filter by payment status
            start_date: Filter by start date
            end_date: Filter by end date
            query: Search by project name or non-deleted shipment name
                (case-insensitive, wildcard characters are literal)

        Returns:
            Tuple of list of projects and total count

        Raises:
            NotFoundError: If client not found
        """
        log = logger.bind(
            limit=limit,
            offset=offset,
            client_id=client_id,
            status=status.value if status else None,
            payment_status=payment_status.value if payment_status else None,
            start_date=start_date,
            end_date=end_date,
            query=query,
        )

        # Validate client_id if provided
        if client_id is not None:
            client = await self.client_repository.get(client_id)
            if client is None:
                log.warning(ClientLogMessages.CLIENT_NOT_FOUND, client_id)
                raise NotFoundError(
                    ProjectErrorMessages.CLIENT_NOT_FOUND.format(client_id),
                    details={'client_id': client_id},
                )

        # Get projects
        result = await self.repository.get_projects_with_filters(
            limit=limit,
            offset=offset,
            client_id=client_id,
            status=status,
            payment_status=payment_status,
            start_date=start_date,
            end_date=end_date,
            query=query,
        )

        log.debug(ProjectLogMessages.PROJECT_LISTING, len(result[0]))
        return result

    async def get_projects_list_query(
        self,
        client_id: Optional[int] = None,
        status: Optional[ProjectStatus] = None,
        payment_status: Optional[ProjectPaymentStatus] = None,
        start_date: Optional[datetime] = None,
        end_date: Optional[datetime] = None,
        include_deleted: bool = False,
        query: Optional[str] = None,
    ) -> Any:
        """Get projects list query for pagination.

        Args:
            client_id: Filter by project main client ID or a non-deleted
                shipment contact client ID
            status: Filter by project status
            payment_status: Filter by payment status
            start_date: Filter by start date
            end_date: Filter by end date
            include_deleted: Whether to include deleted projects
            query: Search by project name or non-deleted shipment name
                (case-insensitive, wildcard characters are literal)

        Returns:
            SQLAlchemy query object

        Raises:
            NotFoundError: If client not found
        """
        # Validate client_id if provided
        if client_id is not None:
            client = await self.client_repository.get(client_id)
            if client is None:
                raise NotFoundError(
                    ProjectErrorMessages.CLIENT_NOT_FOUND.format(client_id),
                    details={'client_id': client_id},
                )

        # Get paginatable query
        return self.repository.get_paginatable_query(
            client_id=client_id,
            status=status,
            payment_status=payment_status,
            start_date=start_date,
            end_date=end_date,
            include_deleted=include_deleted,
            query=query,
        )

    async def get_project_bookings_paginated(
        self,
        project_id: int,
        query: Optional[str] = None,
        category_id: Optional[int] = None,
        date_filter: str = 'all',
    ) -> Any:
        """Get paginated project bookings with filtering.

        Args:
            project_id: Project ID
            query: Search query (name, serial_number, barcode)
            category_id: Filter by category
            date_filter: Filter by date comparison with project
                ('all', 'different', 'matching')

        Returns:
            SQLAlchemy Query for pagination

        Raises:
            NotFoundError: If project not found
        """
        log = logger.bind(project_id=project_id)
        log.debug('Getting paginated project bookings with filters')

        # Check if project exists
        project = await self.repository.get_by_id(project_id)
        if project is None:
            log.warning(ProjectLogMessages.PROJECT_NOT_FOUND, project_id)
            raise NotFoundError(
                ProjectErrorMessages.PROJECT_NOT_FOUND.format(project_id),
                details={'project_id': project_id},
            )

        # Build base query with joins
        base_query = (
            select(
                Booking.id,
                Booking.equipment_id,
                Equipment.name.label('equipment_name'),
                Equipment.serial_number,
                Equipment.barcode,
                Category.name.label('category_name'),
                Category.id.label('category_id'),
                Booking.start_date,
                Booking.end_date,
                Booking.booking_status,
                Booking.payment_status,
                Booking.quantity,
                # Calculate has_different_dates using SQL
                or_(
                    func.date(Booking.start_date) != func.date(project.start_date),
                    func.date(Booking.end_date) != func.date(project.end_date),
                ).label('has_different_dates'),
            )
            .join(Equipment, Booking.equipment_id == Equipment.id)
            .outerjoin(Category, Equipment.category_id == Category.id)
            .join(Shipment, Booking.shipment_id == Shipment.id)
            .where(
                Booking.project_id == project_id,
                Booking.removed_from_shipment_at.is_(None),
                Booking.deleted_at.is_(None),
                Shipment.deleted_at.is_(None),
            )
        )

        # Apply search query filter
        if query and len(query.strip()) >= 3:
            search_term = f'%{query.strip().lower()}%'
            search_conditions = or_(
                func.lower(Equipment.name).like(search_term),
                func.lower(Equipment.serial_number).like(search_term),
                func.lower(Equipment.barcode).like(search_term),
            )
            base_query = base_query.where(search_conditions)

        # Apply category filter
        if category_id:
            base_query = base_query.where(Equipment.category_id == category_id)

        # Apply date filter
        if date_filter == 'different':
            base_query = base_query.where(
                or_(
                    func.date(Booking.start_date) != func.date(project.start_date),
                    func.date(Booking.end_date) != func.date(project.end_date),
                )
            )
        elif date_filter == 'matching':
            base_query = base_query.where(
                and_(
                    func.date(Booking.start_date) == func.date(project.start_date),
                    func.date(Booking.end_date) == func.date(project.end_date),
                )
            )
        # "all" - no additional filter needed

        # Order by equipment name for consistent pagination
        base_query = base_query.order_by(Equipment.name, Booking.id)

        log.debug(
            'Built paginated query with filters: query={}, category_id={}, '
            'date_filter={}',
            query,
            category_id,
            date_filter,
        )

        return base_query

    async def get_shipment_bookings_paginated(
        self,
        project_id: int,
        shipment_id: int,
        query: Optional[str] = None,
        category_id: Optional[int] = None,
        date_filter: str = 'all',
    ) -> Any:
        """Get paginated positions of one shipment used by the shipment page.

        Only positions of the selected shipment with
        ``removed_from_shipment_at IS NULL`` are returned. Date comparisons use
        minute-precision UTC equality against the shipment period (AD-13).

        Args:
            project_id: Project ID
            shipment_id: Shipment ID
            query: Search query (name, description, serial_number, barcode)
            category_id: Filter by category
            date_filter: 'all', 'different' or 'matching'

        Returns:
            SQLAlchemy Select query for pagination

        Raises:
            NotFoundError: If project or shipment is missing/deleted
        """
        log = logger.bind(project_id=project_id, shipment_id=shipment_id)
        log.debug('Getting paginated shipment bookings with filters')

        project = await self.repository.get_by_id(project_id)
        if project is None:
            log.warning(ProjectLogMessages.PROJECT_NOT_FOUND, project_id)
            raise NotFoundError(
                ProjectErrorMessages.PROJECT_NOT_FOUND.format(project_id),
                details={'project_id': project_id},
            )
        shipment = await self.shipment_repository.get_by_project_and_id(
            project_id, shipment_id
        )
        if shipment is None:
            raise NotFoundError(
                f'Shipment with ID {shipment_id} not found',
                details={'project_id': project_id, 'shipment_id': shipment_id},
            )

        shipment_start = truncate_to_minute_utc(shipment.start_date).replace(
            tzinfo=None
        )
        shipment_end = truncate_to_minute_utc(shipment.end_date).replace(tzinfo=None)
        booking_start = func.date_trunc(
            'minute', func.timezone('UTC', Booking.start_date)
        )
        booking_end = func.date_trunc('minute', func.timezone('UTC', Booking.end_date))
        has_different_dates = or_(
            booking_start != shipment_start,
            booking_end != shipment_end,
        )
        contact_client = aliased(Client)

        # Root-to-category ancestry path for the print-form ordering
        # (sort_path, non-serialized first, serial number desc, name asc).
        # Mirror get_category_path_from_root: a live category whose parent is
        # missing or soft-deleted starts its own path instead of being omitted.
        child_category = aliased(Category)
        parent_category = aliased(Category)
        has_live_parent = exists().where(
            parent_category.id == Category.parent_id,
            parent_category.deleted_at.is_(None),
        )
        category_tree = (
            select(
                Category.id.label('category_id'),
                cast(pg_array([Category.id]), ARRAY(Integer)).label('sort_path'),
            )
            .where(Category.deleted_at.is_(None), ~has_live_parent)
            .cte(name='category_print_tree', recursive=True)
        )
        category_tree = category_tree.union_all(
            select(
                child_category.id.label('category_id'),
                func.array_cat(
                    category_tree.c.sort_path,
                    cast(pg_array([child_category.id]), ARRAY(Integer)),
                ).label('sort_path'),
            ).where(
                child_category.parent_id == category_tree.c.category_id,
                child_category.deleted_at.is_(None),
            )
        )

        base_query = (
            select(
                Booking.id,
                Booking.project_id,
                Project.name.label('project_name'),
                Booking.shipment_id,
                Shipment.name.label('shipment_name'),
                Booking.contact_client_id,
                contact_client.name.label('contact_client_name'),
                Booking.equipment_id,
                Equipment.name.label('equipment_name'),
                Equipment.description.label('equipment_description'),
                Equipment.serial_number,
                Equipment.barcode,
                Category.name.label('category_name'),
                Category.id.label('category_id'),
                Booking.start_date,
                Booking.end_date,
                Booking.actual_return_date,
                Booking.booking_status,
                Booking.payment_status,
                Booking.quantity,
                has_different_dates.label('has_different_dates'),
            )
            .join(Equipment, Booking.equipment_id == Equipment.id)
            .outerjoin(Category, Equipment.category_id == Category.id)
            .outerjoin(
                category_tree, Equipment.category_id == category_tree.c.category_id
            )
            .join(Shipment, Booking.shipment_id == Shipment.id)
            .join(Project, Booking.project_id == Project.id)
            .outerjoin(contact_client, Booking.contact_client_id == contact_client.id)
            .where(
                Booking.project_id == project_id,
                Booking.shipment_id == shipment_id,
                Booking.removed_from_shipment_at.is_(None),
                Shipment.deleted_at.is_(None),
                Project.deleted_at.is_(None),
            )
        )

        if query and len(query.strip()) >= 3:
            escaped = _escape_like(query.strip().lower())
            search_term = f'%{escaped}%'
            base_query = base_query.where(
                or_(
                    func.lower(Equipment.name).like(search_term, escape='\\'),
                    func.lower(Equipment.description).like(search_term, escape='\\'),
                    func.lower(Equipment.serial_number).like(search_term, escape='\\'),
                    func.lower(Equipment.barcode).like(search_term, escape='\\'),
                )
            )
        if category_id:
            base_query = base_query.where(Equipment.category_id == category_id)
        if date_filter == 'different':
            base_query = base_query.where(has_different_dates)
        elif date_filter == 'matching':
            base_query = base_query.where(
                and_(
                    booking_start == shipment_start,
                    booking_end == shipment_end,
                )
            )

        # Reproduce the print form ordering exactly (backend print endpoint):
        # sort_path asc, non-serialized equipment first, serial number desc,
        # name asc.  ``COLLATE "C"`` matches Python's code-point comparison.
        sort_path = func.coalesce(
            category_tree.c.sort_path, cast(pg_array([]), ARRAY(Integer))
        )
        serial_missing = or_(
            Equipment.serial_number.is_(None), Equipment.serial_number == ''
        )
        return base_query.order_by(
            sort_path.asc(),
            case((serial_missing, 0), else_=1).asc(),
            func.coalesce(func.lower(Equipment.serial_number), '').collate('C').desc(),
            func.lower(Equipment.name).collate('C').asc(),
            Booking.id.asc(),
        )
