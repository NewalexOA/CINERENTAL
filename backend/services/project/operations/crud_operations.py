"""CRUD operations for project management.

This module contains all basic CRUD operations for projects.
"""

from datetime import datetime
from typing import Any, Dict, Optional

from loguru import logger
from sqlalchemy.ext.asyncio import AsyncSession

from backend.constants.log_messages import (
    ClientLogMessages,
    ErrorLogMessages,
    ProjectLogMessages,
)
from backend.core.config import settings
from backend.core.timezone_utils import ensure_timezone_aware, normalize_project_period
from backend.exceptions import CaptchaError, DateError, NotFoundError, ValidationError
from backend.exceptions.messages import DateErrorMessages, ProjectErrorMessages
from backend.models import Project, ProjectPaymentStatus, ProjectStatus
from backend.repositories import (
    BookingRepository,
    ClientRepository,
    ProjectRepository,
    ShipmentRepository,
)
from backend.repositories.locking import lock_project_row

UNSET: Any = object()


class CrudOperations:
    """CRUD operations for projects."""

    def __init__(self, db_session: AsyncSession) -> None:
        """Initialize CRUD operations.

        Args:
            db_session: Database session
        """
        self.db_session = db_session
        self.repository = ProjectRepository(db_session)
        self.client_repository = ClientRepository(db_session)
        self.booking_repository = BookingRepository(db_session)
        self.shipment_repository = ShipmentRepository(db_session)

    async def create_project(
        self,
        name: str,
        client_id: int,
        start_date: Optional[datetime] = None,
        end_date: Optional[datetime] = None,
        description: Optional[str] = None,
        notes: Optional[str] = None,
        status: ProjectStatus = ProjectStatus.ACTIVE,
        commit: bool = True,
    ) -> Project:
        """Create new project.

        Planned dates are optional, but must be supplied together: either both
        are ``None`` or both are set with ``start_date < end_date``.

        Args:
            name: Project name
            client_id: Client ID
            start_date: Planned start date of project (optional)
            end_date: Planned end date of project (optional)
            description: Project description
            notes: Additional notes
            status: Initial project status (ACTIVE by default)
            commit: Commit the transaction. When False the project is only
                flushed, so a caller can build the whole scenario atomically.

        Returns:
            Created project

        Raises:
            ValidationError: If validation fails
            NotFoundError: If client not found
            DateError: If date validation fails
        """
        log = logger.bind(
            name=name, client_id=client_id, start_date=start_date, end_date=end_date
        )

        try:
            if (start_date is None) != (end_date is None):
                raise DateError(
                    DateErrorMessages.INVALID_DATES,
                    details={
                        'start_date': start_date.isoformat() if start_date else None,
                        'end_date': end_date.isoformat() if end_date else None,
                    },
                )

            if start_date is not None and end_date is not None:
                # Normalize timezone and clamp to business day boundaries
                start_date, end_date = normalize_project_period(start_date, end_date)

                # Extra safety to ensure tz-aware datetimes
                start_date = ensure_timezone_aware(start_date)
                end_date = ensure_timezone_aware(end_date)

                # Validate dates: both dates must form a strict period
                if start_date >= end_date:
                    raise DateError(
                        DateErrorMessages.INVALID_DATES,
                        start_date=start_date,
                        end_date=end_date,
                    )

            # Check if client exists
            client = await self.client_repository.get(client_id)
            if client is None:
                raise NotFoundError(
                    ProjectErrorMessages.CLIENT_NOT_FOUND.format(client_id),
                    details={'client_id': client_id},
                )

            # Create project
            project = Project(
                name=name,
                client_id=client_id,
                start_date=start_date,
                end_date=end_date,
                description=description,
                notes=notes,
                status=status,
            )

            # Save project
            created_project = await self.repository.create(project)

            # Commit transaction
            if commit:
                await self.db_session.commit()

            log.info(
                ProjectLogMessages.PROJECT_CREATED, created_project.id, client.name
            )

            return created_project

        except (ValidationError, NotFoundError, DateError):
            # Re-raise domain exceptions without wrapping
            if commit:
                await self.db_session.rollback()
            raise
        except Exception as e:
            # Rollback in case of error
            if commit:
                await self.db_session.rollback()
            log.error(ErrorLogMessages.CREATE_PROJECT_ERROR, str(e))
            raise

    async def get_project(
        self,
        project_id: int,
        with_bookings: bool = False,
        include_deleted_client: bool = False,
    ) -> Project:
        """Get project by ID.

        Args:
            project_id: Project ID
            with_bookings: Whether to include bookings
            include_deleted_client: Whether a soft-deleted client still counts
                as found. Used after a mutation whose response must not depend
                on the client's deletion state.

        Returns:
            Project

        Raises:
            NotFoundError: If project not found, or if the client is missing
                and ``include_deleted_client`` is False
        """
        log = logger.bind(
            project_id=project_id,
            with_bookings=with_bookings,
            include_deleted_client=include_deleted_client,
        )

        # Get project
        if with_bookings:
            project = await self.repository.get_by_id_with_bookings(project_id)
        else:
            project = await self.repository.get_by_id(project_id)

        # Check if project exists
        if project is None:
            log.warning(ProjectLogMessages.PROJECT_NOT_FOUND, project_id)
            raise NotFoundError(
                ProjectErrorMessages.PROJECT_NOT_FOUND.format(project_id),
                details={'project_id': project_id},
            )

        # Get client name for response
        client = await self.client_repository.get(
            project.client_id, include_deleted=include_deleted_client
        )
        if client is None:
            log.warning(ClientLogMessages.CLIENT_NOT_FOUND, project.client_id)
            if not include_deleted_client:
                raise NotFoundError(
                    ProjectErrorMessages.CLIENT_NOT_FOUND.format(project.client_id),
                    details={'client_id': project.client_id},
                )
            # The client row is gone even when soft deletions are included.
            # A response about an already applied mutation must still be built,
            # so fall back to a placeholder name instead of failing.
            setattr(project, 'client_name', f'Client {project.client_id}')
        else:
            setattr(project, 'client_name', client.name)

        # Get equipment names for bookings if needed
        if with_bookings and project.bookings:
            for booking in project.bookings:
                # Get equipment information
                equipment = booking.equipment

                # Set names for response
                if equipment:
                    setattr(booking, 'equipment_name', equipment.name)

        log.debug(ProjectLogMessages.PROJECT_RETRIEVED, project_id)
        return project

    async def update_project(
        self,
        project_id: int,
        name: Optional[str] = None,
        client_id: Optional[int] = None,
        start_date: Any = UNSET,
        end_date: Any = UNSET,
        status: Optional[ProjectStatus] = None,
        description: Any = UNSET,
        notes: Any = UNSET,
    ) -> Project:
        """Update project.

        Planned dates may be cleared by sending both as ``None``.  Sending
        only one date without the other, or leaving one NULL, is a DateError.

        Args:
            project_id: Project ID
            name: Project name
            client_id: Client ID
            start_date: Planned start date (sentinel UNSET when omitted)
            end_date: Planned end date (sentinel UNSET when omitted)
            status: Project status
            description: Project description
            notes: Additional notes

        Returns:
            Updated project

        Raises:
            NotFoundError: If project or client not found
            ValidationError: If validation fails
            DateError: If date validation fails
        """
        log = logger.bind(
            project_id=project_id,
            name=name,
            client_id=client_id,
            start_date=None if start_date is UNSET else start_date,
            end_date=None if end_date is UNSET else end_date,
            status=status.value if status else None,
        )

        try:
            # Check if project exists. The row lock (AD-7: project first)
            # serializes the completion guard with concurrent shipment and
            # booking writes that take the same project lock.
            project = await lock_project_row(self.db_session, project_id)
            if project is None or project.deleted_at is not None:
                log.warning(ProjectLogMessages.PROJECT_NOT_FOUND, project_id)
                raise NotFoundError(
                    ProjectErrorMessages.PROJECT_NOT_FOUND.format(project_id),
                    details={'project_id': project_id},
                )

            # A project can be completed only when it has no live unfinished
            # shipments. Re-saving an already COMPLETED status stays a no-op.
            if (
                status == ProjectStatus.COMPLETED
                and project.status != ProjectStatus.COMPLETED
                and await self.shipment_repository.has_unfinished_for_project(
                    project_id
                )
            ):
                log.warning(
                    'Project {} completion blocked: unfinished shipments exist',
                    project_id,
                )
                raise ValidationError(
                    ProjectErrorMessages.PROJECT_COMPLETION_BLOCKED,
                    details={'project_id': project_id},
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

            # Prepare update data - only include explicitly provided values
            update_data: Dict[str, Any] = {}

            if name is not None:
                update_data['name'] = name
            if client_id is not None:
                update_data['client_id'] = client_id
            if status is not None:
                update_data['status'] = status
            if description is not UNSET:
                update_data['description'] = description
            if notes is not UNSET:
                update_data['notes'] = notes

            # Resolve the planned date pair; both NULL or both start < end.
            start_provided = start_date is not UNSET
            end_provided = end_date is not UNSET
            if start_provided or end_provided:
                candidate_start = start_date if start_provided else project.start_date
                candidate_end = end_date if end_provided else project.end_date
                if (candidate_start is None) != (candidate_end is None):
                    raise DateError(
                        DateErrorMessages.INVALID_DATES,
                        details={
                            'start_date': (
                                candidate_start.isoformat()
                                if candidate_start is not None
                                else None
                            ),
                            'end_date': (
                                candidate_end.isoformat()
                                if candidate_end is not None
                                else None
                            ),
                        },
                    )
                if candidate_start is not None and candidate_end is not None:
                    candidate_start = ensure_timezone_aware(candidate_start)
                    candidate_end = ensure_timezone_aware(candidate_end)
                    if candidate_start >= candidate_end:
                        raise DateError(
                            DateErrorMessages.INVALID_DATES,
                            start_date=candidate_start,
                            end_date=candidate_end,
                        )
                if start_provided:
                    update_data['start_date'] = (
                        ensure_timezone_aware(candidate_start)
                        if candidate_start is not None
                        else None
                    )
                if end_provided:
                    update_data['end_date'] = (
                        ensure_timezone_aware(candidate_end)
                        if candidate_end is not None
                        else None
                    )

            # Update project
            updated_project = await self.repository.update_project(
                project_id, update_data
            )
            if updated_project is None:
                log.warning(ProjectLogMessages.PROJECT_NOT_FOUND, project_id)
                raise NotFoundError(
                    ProjectErrorMessages.PROJECT_NOT_FOUND.format(project_id),
                    details={'project_id': project_id},
                )

            # Project status is independent of shipment and booking statuses:
            # changing it does not cascade to shipments or bookings (AD-4).

            # Get client name for response
            client = await self.client_repository.get(updated_project.client_id)
            if client is None:
                client_id = updated_project.client_id
                log.warning(ClientLogMessages.CLIENT_NOT_FOUND, client_id)
                raise NotFoundError(
                    ProjectErrorMessages.CLIENT_NOT_FOUND.format(client_id),
                    details={'client_id': client_id},
                )
            setattr(updated_project, 'client_name', client.name)

            # Commit the transaction
            await self.db_session.commit()

            log.info(ProjectLogMessages.PROJECT_UPDATED, project_id)
            return updated_project

        except (ValidationError, NotFoundError, DateError):
            # Re-raise domain exceptions
            await self.db_session.rollback()
            raise
        except Exception as e:
            # Handle unexpected errors
            await self.db_session.rollback()
            log.error(ErrorLogMessages.UPDATE_PROJECT_ERROR, str(e))
            raise

    async def delete_project(self, project_id: int) -> bool:
        """Soft delete a project, its live shipments and live bookings atomically.

        Rows are locked in AD-7 order (project -> shipments ascending ->
        bookings ascending). Only rows with ``deleted_at IS NULL`` receive a new
        server timestamp; earlier ``deleted_at`` values are preserved. Equipment
        status is not released and documents are kept.

        Args:
            project_id: Project ID

        Returns:
            True if the project was deleted or was already deleted

        Raises:
            NotFoundError: If project not found
        """
        log = logger.bind(project_id=project_id)

        try:
            project = await lock_project_row(self.db_session, project_id)
            if project is None:
                log.warning(ProjectLogMessages.PROJECT_NOT_FOUND, project_id)
                raise NotFoundError(
                    ProjectErrorMessages.PROJECT_NOT_FOUND.format(project_id),
                    details={'project_id': project_id},
                )
            if project.deleted_at is not None:
                log.info('Project {} is already deleted (idempotent)', project_id)
                await self.db_session.commit()
                return True

            # AD-7 lock order: project is locked above, then shipments and
            # bookings of the project in ascending ID order.
            await self.shipment_repository.lock_by_project(project_id)
            await self.booking_repository.lock_by_project(project_id)

            shipments_count = await self.shipment_repository.soft_delete_by_project(
                project_id
            )
            bookings_count = await self.booking_repository.soft_delete_for_project(
                project_id
            )
            result = await self.repository.delete(project_id)
            await self.db_session.commit()

            if result:
                log.info(ProjectLogMessages.PROJECT_DELETED, project_id)
                log.info(
                    'Soft deleted {} shipment(s) and {} booking(s) for project {}',
                    shipments_count,
                    bookings_count,
                    project_id,
                )

            return result

        except NotFoundError:
            await self.db_session.rollback()
            raise
        except Exception as e:
            await self.db_session.rollback()
            log.error(ErrorLogMessages.DELETE_PROJECT_ERROR, str(e))
            raise

    async def update_payment_status(
        self,
        project_id: int,
        payment_status: ProjectPaymentStatus,
        captcha_code: str,
    ) -> Project:
        """Update project payment status with captcha validation.

        Args:
            project_id: Project ID
            payment_status: New payment status
            captcha_code: Captcha code for validation

        Returns:
            Updated project

        Raises:
            NotFoundError: If project not found
            CaptchaError: If captcha code is invalid
        """
        log = logger.bind(
            project_id=project_id,
            payment_status=payment_status.value,
        )

        try:
            # Validate captcha code
            if captcha_code != settings.PAYMENT_STATUS_CAPTCHA_CODE:
                log.warning('Invalid captcha code for payment status update')
                raise CaptchaError(
                    'Invalid captcha code',
                    details={'project_id': project_id},
                )

            # Check if project exists
            project = await self.repository.get_by_id(project_id)
            if project is None:
                log.warning(ProjectLogMessages.PROJECT_NOT_FOUND, project_id)
                raise NotFoundError(
                    ProjectErrorMessages.PROJECT_NOT_FOUND.format(project_id),
                    details={'project_id': project_id},
                )

            # Update payment status
            update_data = {'payment_status': payment_status}
            updated_project = await self.repository.update_project(
                project_id, update_data
            )
            if updated_project is None:
                log.warning(ProjectLogMessages.PROJECT_NOT_FOUND, project_id)
                raise NotFoundError(
                    ProjectErrorMessages.PROJECT_NOT_FOUND.format(project_id),
                    details={'project_id': project_id},
                )

            # Get client name for response
            client = await self.client_repository.get(updated_project.client_id)
            if client is None:
                client_id = updated_project.client_id
                log.warning(ClientLogMessages.CLIENT_NOT_FOUND, client_id)
                raise NotFoundError(
                    ProjectErrorMessages.CLIENT_NOT_FOUND.format(client_id),
                    details={'client_id': client_id},
                )
            setattr(updated_project, 'client_name', client.name)

            # Commit the transaction
            await self.db_session.commit()

            log.info(
                'Project {} payment status updated to {}',
                project_id,
                payment_status.value,
            )
            return updated_project

        except (NotFoundError, CaptchaError):
            # Re-raise domain exceptions
            await self.db_session.rollback()
            raise
        except Exception as e:
            # Handle unexpected errors
            await self.db_session.rollback()
            log.error('Error updating payment status: {}', str(e))
            raise
