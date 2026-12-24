"""Project repository module.

This module provides repository functionality for Project model.
"""

from datetime import datetime
from typing import Any, List, Optional, Tuple, Union, cast
from uuid import UUID

from sqlalchemy import exists, func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import joinedload, selectinload
from sqlalchemy.sql import Select

from backend.models import (
    Booking,
    Client,
    Equipment,
    Project,
    ProjectPaymentStatus,
    ProjectStatus,
    Shipment,
    ShipmentStatus,
)
from backend.repositories.base import BaseRepository
from backend.repositories.locking import lock_project_row

SUMMARY_SHIPMENT_STATUSES = (
    ShipmentStatus.BOOKED,
    ShipmentStatus.ACTIVE,
    ShipmentStatus.OVERDUE,
    ShipmentStatus.COMPLETED,
)


def _project_summary_start_subquery() -> Any:
    """Correlated MIN(booking.start_date) for a project's summary period."""
    return (
        select(func.min(Booking.start_date))
        .select_from(Booking)
        .join(Shipment, Booking.shipment_id == Shipment.id)
        .where(
            Shipment.project_id == Project.id,
            Project.deleted_at.is_(None),
            Shipment.deleted_at.is_(None),
            Shipment.status.in_(SUMMARY_SHIPMENT_STATUSES),
            Booking.removed_from_shipment_at.is_(None),
        )
        .correlate(Project)
        .scalar_subquery()
    )


def _project_summary_end_subquery() -> Any:
    """Correlated MAX(booking.end_date) for a project's summary period."""
    return (
        select(func.max(Booking.end_date))
        .select_from(Booking)
        .join(Shipment, Booking.shipment_id == Shipment.id)
        .where(
            Shipment.project_id == Project.id,
            Project.deleted_at.is_(None),
            Shipment.deleted_at.is_(None),
            Shipment.status.in_(SUMMARY_SHIPMENT_STATUSES),
            Booking.removed_from_shipment_at.is_(None),
        )
        .correlate(Project)
        .scalar_subquery()
    )


def _project_matches_client(client_id: int) -> Any:
    """Match a project by its main client or a non-deleted shipment contact.

    Uses ``EXISTS`` so a project appears once regardless of how many shipments
    match the client.
    """
    return or_(
        Project.client_id == client_id,
        exists(
            select(Shipment.id).where(
                Shipment.project_id == Project.id,
                Shipment.deleted_at.is_(None),
                Shipment.contact_client_id == client_id,
            )
        ).correlate(Project),
    )


def _escape_like(value: str) -> str:
    """Escape LIKE wildcard characters in a user search term."""
    return value.replace('\\', '\\\\').replace('%', '\\%').replace('_', '\\_')


def _project_matches_search(search_term: str) -> Any:
    """Match a project by its name or a non-deleted shipment name.

    Uses ``EXISTS`` so a project appears once regardless of how many shipments
    match the search term. Wildcard characters in the term are escaped, so the
    search is a literal case-insensitive substring match.
    """
    pattern = f'%{_escape_like(search_term)}%'
    return or_(
        Project.name.ilike(pattern, escape='\\'),
        exists(
            select(Shipment.id).where(
                Shipment.project_id == Project.id,
                Shipment.deleted_at.is_(None),
                Shipment.name.ilike(pattern, escape='\\'),
            )
        ).correlate(Project),
    )


class ProjectRepository(BaseRepository[Project]):
    """Project repository.

    This repository provides CRUD operations for Project model.
    """

    model = Project

    def __init__(self, session: AsyncSession) -> None:
        """Initialize repository.

        Args:
            session: Database session
        """
        super().__init__(session=session, model=self.model)

    async def create(self, project: Project, commit: bool = False) -> Project:
        """Create new project.

        Args:
            project: Project to create
            commit: Commit the transaction when True; default is flush-only.

        Returns:
            Created project
        """
        try:
            self.session.add(project)
            await self.session.flush()
            await self.session.refresh(project)
            if commit:
                await self.session.commit()
            return project
        except Exception:
            if commit:
                await self.session.rollback()
            raise

    async def get_by_id(self, project_id: Union[int, UUID]) -> Optional[Project]:
        """Get project by ID.

        Args:
            project_id: Project ID

        Returns:
            Project if found, None otherwise (excluding soft deleted)
        """
        query = select(Project).where(
            Project.id == project_id, Project.deleted_at.is_(None)
        )
        result = await self.session.execute(query)
        return result.scalars().first()

    async def get_by_id_for_update(self, project_id: int) -> Optional[Project]:
        """Lock and return a project row by ID, including soft-deleted rows.

        The caller must check ``deleted_at`` after acquiring the lock.
        """
        return await lock_project_row(self.session, project_id)

    async def get_by_id_with_bookings(
        self, project_id: Union[int, UUID]
    ) -> Optional[Project]:
        """Get project by ID with bookings preloaded.

        Args:
            project_id: Project ID

        Returns:
            Project with bookings if found, None otherwise (excluding soft deleted)
        """
        query = (
            select(Project)
            .where(Project.id == project_id, Project.deleted_at.is_(None))
            .options(
                selectinload(Project.bookings)
                .selectinload(Booking.equipment)
                .selectinload(Equipment.category)
            )
        )
        result = await self.session.execute(query)
        return result.scalars().first()

    async def get_projects_with_filters(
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
        """Get all projects with pagination and filtering.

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
        """
        query_obj = select(Project).where(Project.deleted_at.is_(None))
        count_query = select(func.count(Project.id)).where(Project.deleted_at.is_(None))

        # Apply filters
        if client_id is not None:
            client_filter = _project_matches_client(client_id)
            query_obj = query_obj.where(client_filter)
            count_query = count_query.where(client_filter)

        if status is not None:
            query_obj = query_obj.where(Project.status == status)
            count_query = count_query.where(Project.status == status)

        if payment_status is not None:
            query_obj = query_obj.where(Project.payment_status == payment_status)
            count_query = count_query.where(Project.payment_status == payment_status)

        if start_date is not None and end_date is not None:
            date_filter = (Project.start_date <= end_date) & (
                Project.end_date >= start_date
            )
            query_obj = query_obj.where(date_filter)
            count_query = count_query.where(date_filter)
        elif start_date is not None:
            query_obj = query_obj.where(Project.end_date >= start_date)
            count_query = count_query.where(Project.end_date >= start_date)
        elif end_date is not None:
            query_obj = query_obj.where(Project.start_date <= end_date)
            count_query = count_query.where(Project.start_date <= end_date)

        # Add search filter
        if query is not None and query.strip():
            search_filter = _project_matches_search(query.strip())
            query_obj = query_obj.where(search_filter)
            count_query = count_query.where(search_filter)

        # Add client relationship and computed summary period for response
        query_obj = query_obj.join(Client).add_columns(
            Client.name.label('client_name'),
            _project_summary_start_subquery().label('summary_start_date'),
            _project_summary_end_subquery().label('summary_end_date'),
        )

        # Apply pagination
        query_obj = query_obj.limit(limit).offset(offset)

        # Execute queries
        result = await self.session.execute(query_obj)
        count_result = await self.session.execute(count_query)

        # Process results
        records = result.all()
        projects = []

        for record in records:
            project = record[0]
            project.client_name = record[1]
            project.summary_start_date = record[2]
            project.summary_end_date = record[3]
            projects.append(project)

        total = cast(int, count_result.scalar())

        return projects, total

    async def update_project(
        self, project_id: int, update_data: dict
    ) -> Optional[Project]:
        """Update project.

        Args:
            project_id: Project ID
            update_data: Updated data

        Returns:
            Updated project if found, None otherwise
        """
        project = await self.get_by_id(project_id)
        if project is None:
            return None

        for key, value in update_data.items():
            if hasattr(project, key):
                setattr(project, key, value)

        await self.session.flush()
        await self.session.refresh(project)
        return project

    def get_paginatable_query(
        self,
        client_id: Optional[int] = None,
        status: Optional[ProjectStatus] = None,
        payment_status: Optional[ProjectPaymentStatus] = None,
        start_date: Optional[datetime] = None,
        end_date: Optional[datetime] = None,
        include_deleted: bool = False,
        query: Optional[str] = None,
    ) -> Select:
        """Get a paginatable query for projects with optional filtering.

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
            SQLAlchemy Select query object
        """
        query_obj = (
            select(
                Project,
                Client.name.label('client_name'),
                _project_summary_start_subquery().label('summary_start_date'),
                _project_summary_end_subquery().label('summary_end_date'),
            )
            .join(Client)
            .options(joinedload(Project.client))
        )

        if not include_deleted:
            query_obj = query_obj.where(Project.deleted_at.is_(None))

        if client_id is not None:
            query_obj = query_obj.where(_project_matches_client(client_id))

        if status is not None:
            query_obj = query_obj.where(Project.status == status)

        if payment_status is not None:
            query_obj = query_obj.where(Project.payment_status == payment_status)

        if start_date is not None and end_date is not None:
            query_obj = query_obj.where(
                (Project.start_date <= end_date) & (Project.end_date >= start_date)
            )
        elif start_date is not None:
            query_obj = query_obj.where(Project.end_date >= start_date)
        elif end_date is not None:
            query_obj = query_obj.where(Project.start_date <= end_date)

        # Add search filter
        if query is not None and query.strip():
            query_obj = query_obj.where(_project_matches_search(query.strip()))

        query_obj = query_obj.order_by(Project.created_at.desc())

        return query_obj

    async def get_summary_period(
        self, project_id: int
    ) -> Tuple[Optional[datetime], Optional[datetime]]:
        """Return the computed summary booking period of a project.

        MIN(booking.start_date)/MAX(booking.end_date) across BOOKED, ACTIVE,
        OVERDUE and COMPLETED shipments with non-removed positions. Booking status,
        booking soft-deletion and project status are intentionally not
        filtered (AD-5, AD-14). Returns ``(None, None)`` when no positions are
        counted.
        """
        query = (
            select(func.min(Booking.start_date), func.max(Booking.end_date))
            .select_from(Booking)
            .join(Shipment, Booking.shipment_id == Shipment.id)
            .join(Project, Shipment.project_id == Project.id)
            .where(
                Project.id == project_id,
                Project.deleted_at.is_(None),
                Shipment.deleted_at.is_(None),
                Shipment.status.in_(SUMMARY_SHIPMENT_STATUSES),
                Booking.removed_from_shipment_at.is_(None),
            )
        )
        result = await self.session.execute(query)
        row = result.one()
        return row[0], row[1]

    async def delete(self, project_id: Union[int, UUID], commit: bool = False) -> bool:
        """Soft delete a live project using the server clock.

        Already deleted projects are left untouched, so an earlier
        ``deleted_at`` is never overwritten. Default is flush-only so the
        caller owns the transaction; pass ``commit=True`` to commit here.

        Args:
            project_id: Project ID
            commit: Commit the transaction when True; default is flush-only.

        Returns:
            True if a live project was marked deleted, False otherwise
        """
        stmt = (
            update(Project)
            .where(
                Project.id == project_id,
                Project.deleted_at.is_(None),
            )
            .values(deleted_at=func.now())
            .execution_options(synchronize_session=False)
        )
        result = await self.session.execute(stmt)
        await self.session.flush()
        if commit:
            await self.session.commit()
        return bool(getattr(result, 'rowcount', 0))
