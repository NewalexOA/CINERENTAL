"""Booking operations for project service.

This module contains methods for creating a project together with its first
shipment and bookings.
"""

from datetime import datetime
from typing import Any, Dict, List, Optional

from loguru import logger
from sqlalchemy.ext.asyncio import AsyncSession

from backend.constants.log_messages import BookingLogMessages, ErrorLogMessages
from backend.core.timezone_utils import ensure_timezone_aware, normalize_project_period
from backend.exceptions import (
    AvailabilityError,
    DateError,
    DurationError,
    NotFoundError,
    StateError,
    ValidationError,
)
from backend.exceptions.messages import ProjectErrorMessages
from backend.models import Project, ProjectStatus, Shipment
from backend.repositories import (
    BookingRepository,
    ProjectRepository,
    ShipmentRepository,
)
from backend.repositories.locking import lock_equipment_rows
from backend.services.booking import BookingService
from backend.services.project.operations.crud_operations import CrudOperations
from backend.services.shipment_status import status_for_period


class BookingOperations:
    """Class for handling project booking operations."""

    def __init__(self, db_session: AsyncSession) -> None:
        """Initialize booking operations.

        Args:
            db_session: Database session
        """
        self.db_session = db_session
        self.repository = ProjectRepository(db_session)
        self.booking_repository = BookingRepository(db_session)
        self.shipment_repository = ShipmentRepository(db_session)
        self.booking_service = BookingService(db_session)
        self.crud_operations = CrudOperations(db_session)

    @staticmethod
    def _validate_booking_item(
        index: int, booking_data: Dict[str, Any]
    ) -> Dict[str, Any]:
        """Validate one requested project position before any write.

        Args:
            index: Position index for error details
            booking_data: Raw booking payload

        Returns:
            Normalized payload with integer equipment_id/quantity and tz-aware dates

        Raises:
            ValidationError: If a field is missing or has an invalid type
            DateError: If the position period is not positive
        """
        if not isinstance(booking_data, dict):
            raise ValidationError(
                ProjectErrorMessages.INCOMPLETE_BOOKING_DATA,
                details={'index': index},
            )

        equipment_raw = booking_data.get('equipment_id')
        try:
            equipment_id = int(str(equipment_raw))
        except (ValueError, TypeError):
            raise ValidationError(
                ProjectErrorMessages.INVALID_EQUIPMENT_ID.format(equipment_raw),
                details={'index': index, 'equipment_id': equipment_raw},
            )
        if equipment_id <= 0:
            raise ValidationError(
                ProjectErrorMessages.INVALID_EQUIPMENT_ID.format(equipment_raw),
                details={'index': index, 'equipment_id': equipment_raw},
            )

        start_date = booking_data.get('start_date')
        end_date = booking_data.get('end_date')
        if not isinstance(start_date, datetime):
            raise ValidationError(
                ProjectErrorMessages.INVALID_DATE_TYPE.format(start_date),
                details={'index': index, 'start_date': str(start_date)},
            )
        if not isinstance(end_date, datetime):
            raise ValidationError(
                ProjectErrorMessages.INVALID_DATE_TYPE.format(end_date),
                details={'index': index, 'end_date': str(end_date)},
            )
        # Normalize only if end is 00:00 (date-only);
        # otherwise keep explicit times
        if (
            end_date.hour == 0
            and end_date.minute == 0
            and end_date.second == 0
            and end_date.microsecond == 0
        ):
            start_date, end_date = normalize_project_period(start_date, end_date)
        start_date = ensure_timezone_aware(start_date)
        end_date = ensure_timezone_aware(end_date)
        if start_date >= end_date:
            raise DateError(
                'End date must be after start date',
                start_date=start_date,
                end_date=end_date,
            )

        quantity_raw = booking_data.get('quantity', 1)
        try:
            quantity = int(quantity_raw)
        except (ValueError, TypeError):
            raise ValidationError(
                'Quantity must be a positive integer',
                details={'index': index, 'quantity': quantity_raw},
            )
        if quantity <= 0:
            raise ValidationError(
                'Quantity must be positive',
                details={'index': index, 'quantity': quantity_raw},
            )

        return {
            'equipment_id': equipment_id,
            'start_date': start_date,
            'end_date': end_date,
            'quantity': quantity,
        }

    async def create_project_with_bookings(
        self,
        name: str,
        client_id: int,
        start_date: Optional[datetime],
        end_date: Optional[datetime],
        bookings: List[Dict[str, Any]],
        description: Optional[str] = None,
        notes: Optional[str] = None,
        status: ProjectStatus = ProjectStatus.ACTIVE,
    ) -> Project:
        """Create a project, its first shipment and all positions atomically.

        Without positions only the project is created (no shipments).  With
        positions one «Отгрузка №1» is created together with all bookings;
        its status is derived from the period and current time (BOOKED,
        ACTIVE or OVERDUE). The shipment period is the project planned period
        when set, otherwise ``MIN(booking.start_date)``/``MAX(booking.end_date)``.
        Individual position dates are preserved.  Any error rolls the whole
        scenario back.

        Args:
            name: Project name
            client_id: Project main client ID
            start_date: Planned project start date (optional)
            end_date: Planned project end date (optional)
            bookings: Position payloads (equipment_id, start_date, end_date, quantity)
            description: Project description
            notes: Additional project notes
            status: Initial project status (ACTIVE by default)

        Returns:
            Created project with bookings loaded

        Raises:
            ValidationError: Invalid payload fields or completing a project
                with unfinished shipments
            DateError: Invalid project or position dates
            DurationError: Position duration is out of range
            NotFoundError: Client or equipment not found
            AvailabilityError: Equipment is unavailable on the position period
        """
        log = logger.bind(
            client_id=client_id,
            bookings_count=len(bookings),
            start_date=start_date,
            end_date=end_date,
        )

        try:
            log.info(BookingLogMessages.CREATING_WITH_BOOKINGS, len(bookings))

            # Validate every position before the transaction does any writes
            normalized_bookings = [
                self._validate_booking_item(index, booking_data)
                for index, booking_data in enumerate(bookings)
            ]

            # Positions always create a live shipment in BOOKED, ACTIVE or
            # OVERDUE, so a project with positions cannot start COMPLETED.
            if status == ProjectStatus.COMPLETED and normalized_bookings:
                raise ValidationError(
                    ProjectErrorMessages.PROJECT_COMPLETION_BLOCKED,
                    details={'client_id': client_id},
                )

            # Project creation is flush-only; this operation owns the transaction
            project = await self.crud_operations.create_project(
                name=name,
                client_id=client_id,
                start_date=start_date,
                end_date=end_date,
                description=description,
                notes=notes,
                status=status,
                commit=False,
            )

            if normalized_bookings:
                if project.start_date is not None and project.end_date is not None:
                    shipment_start = project.start_date
                    shipment_end = project.end_date
                else:
                    shipment_start = min(
                        item['start_date'] for item in normalized_bookings
                    )
                    shipment_end = max(item['end_date'] for item in normalized_bookings)

                shipment = Shipment(
                    project_id=project.id,
                    number=1,
                    name='Отгрузка №1',
                    contact_client_id=project.client_id,
                    start_date=shipment_start,
                    end_date=shipment_end,
                    status=status_for_period(shipment_start, shipment_end),
                )
                await self.shipment_repository.create(shipment)

                await lock_equipment_rows(
                    self.db_session,
                    [item['equipment_id'] for item in normalized_bookings],
                )

                for item in normalized_bookings:
                    await self.booking_service.create_booking(
                        client_id=project.client_id,
                        equipment_id=item['equipment_id'],
                        start_date=item['start_date'],
                        end_date=item['end_date'],
                        total_amount=0,
                        deposit_amount=0,
                        project_id=project.id,
                        shipment_id=shipment.id,
                        quantity=item['quantity'],
                        notes=None,
                        commit=False,
                    )
                    log.info(
                        BookingLogMessages.BOOKING_CREATED,
                        item['equipment_id'],
                        project.id,
                    )

            await self.db_session.commit()
            return await self.crud_operations.get_project(
                project.id, with_bookings=True, include_deleted_client=True
            )

        except (
            ValidationError,
            DateError,
            DurationError,
            NotFoundError,
            AvailabilityError,
            StateError,
        ):
            await self.db_session.rollback()
            raise
        except Exception as e:
            await self.db_session.rollback()
            log.error(ErrorLogMessages.CREATE_PROJECT_ERROR, str(e))
            raise
