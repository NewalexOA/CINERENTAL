"""Acceptance operations for project service.

This module applies equipment acceptance marks to project bookings in a
single transaction, bypassing the service layer because
``BookingService.change_status``, ``EquipmentService.change_status`` and
``BaseRepository.update`` commit on their own.
"""

from datetime import datetime
from typing import Dict, List

from loguru import logger
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from backend.constants.log_messages import ProjectLogMessages
from backend.core.timezone_utils import ensure_timezone_aware
from backend.exceptions import NotFoundError, ValidationError
from backend.exceptions.messages import ProjectErrorMessages, ResourceErrorMessages
from backend.models import (
    Booking,
    BookingStatus,
    Equipment,
    EquipmentStatus,
    Project,
    ProjectStatus,
)
from backend.repositories import EquipmentRepository, ProjectRepository
from backend.services.project.operations.crud_operations import CrudOperations


class AcceptanceOperations:
    """Class for applying project equipment acceptance atomically."""

    def __init__(self, db_session: AsyncSession) -> None:
        """Initialize acceptance operations.

        Args:
            db_session: Database session
        """
        self.db_session = db_session
        self.repository = ProjectRepository(db_session)
        self.equipment_repository = EquipmentRepository(db_session)
        self.crud_operations = CrudOperations(db_session)

    async def apply_acceptance(
        self,
        project_id: int,
        acceptance_date: datetime,
        accepted_booking_ids: List[int],
        reverted_booking_ids: List[int],
        accepted_booking_dates: dict[int, datetime] | None = None,
    ) -> Project:
        """Apply acceptance delta to project bookings in one transaction.

        Accepted bookings become ``COMPLETED`` with ``actual_return_date``
        set to ``acceptance_date`` and their equipment becomes ``AVAILABLE``.
        Reverted bookings become ``ACTIVE`` with ``actual_return_date``
        cleared and their equipment becomes ``RENTED``. Bookings already in
        the target state are left untouched.

        Args:
            project_id: Project ID
            acceptance_date: Date recorded as actual return date
            accepted_booking_ids: Bookings to mark as accepted
            reverted_booking_ids: Bookings whose acceptance to revert

        Returns:
            Project with bookings loaded

        Raises:
            NotFoundError: If project (or its equipment) not found
            ValidationError: If project status is not acceptable, a booking
                does not belong to the project, a cancelled booking is listed,
                a booking cannot be accepted in its current status, or a
                reverted booking's equipment is unavailable for its period
        """
        log = logger.bind(
            project_id=project_id,
            accepted_count=len(accepted_booking_ids),
            reverted_count=len(reverted_booking_ids),
        )

        try:
            acceptance_date = ensure_timezone_aware(acceptance_date)
            project = await self.repository.get_by_id(project_id)
            if project is None:
                log.warning(ProjectLogMessages.PROJECT_NOT_FOUND, project_id)
                raise NotFoundError(
                    ProjectErrorMessages.PROJECT_NOT_FOUND.format(project_id),
                    details={'project_id': project_id},
                )

            if project.status not in (
                ProjectStatus.ACTIVE,
                ProjectStatus.COMPLETED,
            ):
                raise ValidationError(
                    ProjectErrorMessages.INVALID_PROJECT_STATUS_FOR_ACCEPTANCE.format(
                        project_id, project.status.value
                    ),
                    details={
                        'project_id': project_id,
                        'status': project.status.value,
                    },
                )

            requested_ids = list(
                dict.fromkeys(accepted_booking_ids + reverted_booking_ids)
            )
            bookings = await self._load_project_bookings(project_id, requested_ids)

            # Reject the whole request before mutating anything.
            for booking_id in requested_ids:
                booking = bookings[booking_id]
                if booking.booking_status == BookingStatus.CANCELLED:
                    raise ValidationError(
                        ProjectErrorMessages.CANCELLED_BOOKING_NOT_ACCEPTABLE.format(
                            booking_id
                        ),
                        details={'booking_id': booking_id},
                    )

            acceptable_statuses = (
                BookingStatus.ACTIVE,
                BookingStatus.OVERDUE,
                BookingStatus.COMPLETED,
            )
            for booking_id in accepted_booking_ids:
                booking = bookings[booking_id]
                if booking.booking_status not in acceptable_statuses:
                    raise ValidationError(
                        ProjectErrorMessages.BOOKING_STATUS_NOT_ACCEPTABLE.format(
                            booking_id, booking.booking_status.value
                        ),
                        details={
                            'booking_id': booking_id,
                            'booking_status': booking.booking_status.value,
                        },
                    )

            for booking_id in accepted_booking_ids:
                booking = bookings[booking_id]
                if booking.actual_return_date is not None:
                    continue
                booking.booking_status = BookingStatus.COMPLETED
                booking.actual_return_date = (
                    ensure_timezone_aware(accepted_booking_dates[booking_id])
                    if accepted_booking_dates is not None
                    else acceptance_date
                )
                await self._set_equipment_status(
                    booking.equipment_id, EquipmentStatus.AVAILABLE
                )

            await self.db_session.flush()

            # Reverting makes the equipment rented again, so its period must
            # still be free of other active bookings.
            for booking_id in reverted_booking_ids:
                booking = bookings[booking_id]
                if booking.actual_return_date is None:
                    continue
                is_available = await self.equipment_repository.check_availability(
                    booking.equipment_id,
                    booking.start_date,
                    booking.end_date,
                    exclude_booking_id=booking.id,
                    include_overdue=True,
                )
                if not is_available:
                    raise ValidationError(
                        ProjectErrorMessages.BOOKING_NOT_AVAILABLE_FOR_REVERT.format(
                            booking_id
                        ),
                        details={
                            'booking_id': booking_id,
                            'equipment_id': booking.equipment_id,
                        },
                    )

                booking.deleted_at = None
                booking.booking_status = BookingStatus.ACTIVE
                booking.actual_return_date = None
                await self._set_equipment_status(
                    booking.equipment_id, EquipmentStatus.RENTED
                )
                await self.db_session.flush()

            await self.db_session.flush()
            project = await self.crud_operations.get_project(
                project_id, with_bookings=True, include_deleted_client=True
            )
            await self.db_session.commit()

            log.info('Project acceptance applied (ID: {})', project_id)
            return project

        except (NotFoundError, ValidationError):
            # Re-raise domain exceptions
            await self.db_session.rollback()
            raise
        except Exception as e:
            # Handle unexpected errors
            await self.db_session.rollback()
            log.error('Failed to apply project acceptance: {}', str(e))
            raise

    async def _load_project_bookings(
        self, project_id: int, booking_ids: List[int]
    ) -> Dict[int, Booking]:
        """Load requested bookings and verify they belong to the project.

        Args:
            project_id: Project ID
            booking_ids: Booking IDs to load

        Returns:
            Mapping of booking ID to booking instance

        Raises:
            ValidationError: If a booking is missing or belongs to another
                project
        """
        # Serialize batches sharing an instance, including across projects.
        equipment_ids = select(Booking.equipment_id).where(
            Booking.id.in_(booking_ids), Booking.project_id == project_id
        )
        await self.db_session.execute(
            select(Equipment.id)
            .where(Equipment.id.in_(equipment_ids))
            .order_by(Equipment.id)
            .with_for_update()
        )
        rows = await self.db_session.scalars(
            select(Booking)
            .where(Booking.id.in_(booking_ids))
            .execution_options(populate_existing=True)
        )
        bookings = {booking.id: booking for booking in rows}
        for booking_id in booking_ids:
            booking = bookings.get(booking_id)
            if booking is None:
                raise ValidationError(
                    ProjectErrorMessages.BOOKING_NOT_FOUND.format(booking_id),
                    details={'booking_id': booking_id},
                )
            if booking.project_id != project_id:
                raise ValidationError(
                    ProjectErrorMessages.BOOKING_NOT_IN_PROJECT.format(
                        booking_id, project_id
                    ),
                    details={
                        'booking_id': booking_id,
                        'project_id': project_id,
                        'actual_project_id': booking.project_id,
                    },
                )
        return bookings

    async def _set_equipment_status(
        self, equipment_id: int, new_status: EquipmentStatus
    ) -> None:
        """Set equipment status without committing.

        Args:
            equipment_id: Equipment ID
            new_status: Target equipment status

        Raises:
            NotFoundError: If equipment not found
        """
        equipment = await self.equipment_repository.get(equipment_id)
        if equipment is None:
            raise NotFoundError(
                ResourceErrorMessages.EQUIPMENT_NOT_FOUND.format(equipment_id),
                details={'equipment_id': equipment_id},
            )
        if new_status == EquipmentStatus.AVAILABLE:
            if equipment.status != EquipmentStatus.RENTED:
                return
            await self.db_session.flush()
            occupied = await self.db_session.scalar(
                select(Booking.id)
                .where(
                    Booking.equipment_id == equipment_id,
                    Booking.deleted_at.is_(None),
                    Booking.booking_status.in_(
                        [BookingStatus.ACTIVE, BookingStatus.OVERDUE]
                    ),
                )
                .limit(1)
            )
            if occupied is not None:
                return
        equipment.status = new_status
