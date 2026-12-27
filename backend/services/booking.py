"""Booking service module.

This module implements business logic for managing equipment bookings.
"""

import logging
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from typing import Any, List, Optional

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from backend.core.timezone_utils import ensure_timezone_aware
from backend.exceptions import (
    AvailabilityError,
    DateError,
    DurationError,
    NotFoundError,
    StateError,
    StatusTransitionError,
    ValidationError,
)
from backend.exceptions.messages import ProjectErrorMessages
from backend.models import (
    Booking,
    BookingStatus,
    EquipmentStatus,
    PaymentStatus,
    Project,
    Shipment,
    ShipmentStatus,
)
from backend.repositories import (
    BookingRepository,
    EquipmentRepository,
    ProjectRepository,
    ShipmentRepository,
)
from backend.repositories.locking import (
    lock_booking_rows,
    lock_equipment_rows,
    lock_project_row,
    lock_shipment_row,
)
from backend.schemas import BookingWithDetails
from backend.services.equipment import EquipmentService
from backend.services.shipment_status import (
    compute_shipment_status,
    recalculate_shipment_status,
)

# Constants for booking validation
MIN_BOOKING_DURATION = timedelta(hours=1)  # Minimum 1 hour instead of 1 day
MAX_BOOKING_DURATION = timedelta(days=365)
MAX_ADVANCE_DAYS = 365

# Configure logger
log = logging.getLogger(__name__)


class BookingService:
    """Service for managing bookings."""

    def __init__(self, db_session: AsyncSession) -> None:
        """Initialize service.

        Args:
            db_session: Database session
        """
        self.repository = BookingRepository(db_session)
        self.equipment_repository = EquipmentRepository(db_session)
        self.project_repository = ProjectRepository(db_session)
        self.shipment_repository = ShipmentRepository(db_session)
        self.equipment_service = EquipmentService(db_session)

    @staticmethod
    def ensure_shipment_writable(shipment: Shipment) -> None:
        """Reject position/date writes for COMPLETED/CANCELLED shipments (AD-15)."""
        if shipment.status not in (
            ShipmentStatus.BOOKED,
            ShipmentStatus.ACTIVE,
            ShipmentStatus.OVERDUE,
        ):
            raise ValidationError(
                ProjectErrorMessages.SHIPMENT_STATUS_FORBIDDEN.format(
                    shipment.id, shipment.status.value
                ),
                details={
                    'reason': 'shipment_status_forbidden',
                    'shipment_id': shipment.id,
                    'shipment_status': shipment.status.value,
                },
            )

    def ensure_position_writable(self, booking: Booking, shipment: Shipment) -> None:
        """Reject writes to closed shipments and removed/soft-deleted positions.

        The shipment status rule is checked first so a position of a closed
        shipment always reports ``shipment_status_forbidden`` rather than a
        generic not-found caused by the completion cascade's ``deleted_at``.
        """
        self.ensure_shipment_writable(shipment)
        if (
            booking.removed_from_shipment_at is not None
            or booking.deleted_at is not None
        ):
            raise NotFoundError(
                f'Booking with ID {booking.id} not found',
                details={'booking_id': booking.id},
            )

    async def resolve_project_and_shipment(
        self,
        project_id: int,
        shipment_id: int,
        *,
        lock: bool = False,
        require_writable: bool = False,
    ) -> tuple[Project, Shipment]:
        """Resolve and validate the project/shipment context for a booking.

        When ``lock`` is true rows are locked in AD-7 order: project first,
        then the shipment. All checks run again on the locked rows.

        Args:
            project_id: Project ID from the request context
            shipment_id: Shipment ID from the request context
            lock: Lock the project and shipment rows for the transaction
            require_writable: Reject COMPLETED/CANCELLED shipments

        Returns:
            Tuple ``(project, shipment)``

        Raises:
            ValidationError: Non-positive IDs, shipment of another project or
                a forbidden shipment status
            NotFoundError: Project or shipment missing or soft-deleted
        """
        if project_id <= 0:
            raise ValidationError('Project ID must be positive')
        if shipment_id <= 0:
            raise ValidationError('Shipment ID must be positive')

        if lock:
            project = await lock_project_row(self.repository.session, project_id)
            if project is None or project.deleted_at is not None:
                raise NotFoundError(
                    f'Project with ID {project_id} not found',
                    details={'project_id': project_id},
                )
        else:
            project = await self.project_repository.get_by_id(project_id)
            if project is None:
                raise NotFoundError(
                    f'Project with ID {project_id} not found',
                    details={'project_id': project_id},
                )

        if lock:
            shipment = await lock_shipment_row(self.repository.session, shipment_id)
            if shipment is None or shipment.deleted_at is not None:
                raise NotFoundError(
                    f'Shipment with ID {shipment_id} not found',
                    details={'shipment_id': shipment_id},
                )
        else:
            shipment = await self.shipment_repository.get_by_id(shipment_id)
            if shipment is None:
                raise NotFoundError(
                    f'Shipment with ID {shipment_id} not found',
                    details={'shipment_id': shipment_id},
                )

        if shipment.project_id != project_id:
            raise ValidationError(
                'Shipment does not belong to the specified project',
                details={
                    'project_id': project_id,
                    'shipment_id': shipment_id,
                    'shipment_project_id': shipment.project_id,
                },
            )
        if require_writable:
            self.ensure_shipment_writable(shipment)
        return project, shipment

    async def create_booking(
        self,
        client_id: Optional[int],
        equipment_id: int,
        start_date: datetime,
        end_date: datetime,
        total_amount: float,
        deposit_amount: float,
        project_id: int,
        shipment_id: int,
        quantity: int = 1,
        notes: Optional[str] = None,
        commit: bool = True,
    ) -> Booking:
        """Create new booking inside a project shipment.

        Args:
            client_id: Optional client ID; when given, must equal the project
                main client. The server always stores the project main client.
            equipment_id: Equipment ID
            start_date: Start date of booking
            end_date: End date of booking
            total_amount: Total booking amount
            deposit_amount: Required deposit amount
            project_id: Project ID (required)
            shipment_id: Shipment ID of the same project (required)
            quantity: Quantity of equipment items (default: 1)
            notes: Additional notes (optional)
            commit: Commit the transaction. When False the booking is only
                flushed, so a caller can commit the whole scenario atomically.

        Returns:
            Created booking with related objects loaded

        Raises:
            ValidationError: If any validation fails
            DateError: If dates are invalid
            DurationError: If duration is out of range
            NotFoundError: If project, shipment or equipment is not found
            AvailabilityError: If equipment is not available
        """
        # Validate IDs
        if equipment_id <= 0:
            raise ValidationError('Equipment ID must be positive')
        if quantity <= 0:
            raise ValidationError('Quantity must be positive')

        project, shipment = await self.resolve_project_and_shipment(
            project_id,
            shipment_id,
            lock=True,
            require_writable=True,
        )
        if client_id is not None and client_id != project.client_id:
            raise ValidationError(
                'client_id must match the project main client',
                details={
                    'client_id': client_id,
                    'project_client_id': project.client_id,
                },
            )
        resolved_client_id = project.client_id
        try:

            # Ensure dates are timezone-aware (assume Moscow TZ for naive inputs)
            try:
                if start_date.tzinfo is None:
                    start_date = ensure_timezone_aware(start_date)
                if end_date.tzinfo is None:
                    end_date = ensure_timezone_aware(end_date)
            except Exception:
                if start_date.tzinfo is None:
                    start_date = start_date.replace(tzinfo=timezone.utc)
                if end_date.tzinfo is None:
                    end_date = end_date.replace(tzinfo=timezone.utc)

            # Get current time in UTC
            now = datetime.now(timezone.utc)

            # Calculate start of today in UTC
            today_start = datetime(now.year, now.month, now.day, tzinfo=timezone.utc)

            # Log date information
            log.debug(
                'Booking date validation: start_date=%s, today_start=%s, now=%s',
                start_date.isoformat(),
                today_start.isoformat(),
                now.isoformat(),
            )

            # Log when creating a retroactive booking (if needed for other logic)
            if start_date < now:
                log.info(
                    'Retroactive booking (starting today but earlier than now): '
                    'start=%s (now=%s)',
                    start_date.isoformat(),
                    now.isoformat(),
                )

            # Validate end date
            if end_date <= start_date:
                raise DateError(
                    'End date must be after start date',
                    start_date=start_date,
                    end_date=end_date,
                )

            # Validate booking duration
            duration = end_date - start_date
            duration_hours = duration.total_seconds() / 3600  # Convert to hours
            duration_days = duration.days

            # Check minimum duration (1 hour) for all bookings
            if duration < MIN_BOOKING_DURATION:
                min_hours = MIN_BOOKING_DURATION.total_seconds() / 3600
                raise DurationError(
                    f'Booking duration must be at least {min_hours:.0f} hour(s)',
                    actual_days=duration_days,
                    details={'min_hours': min_hours, 'actual_hours': duration_hours},
                )
            if duration > MAX_BOOKING_DURATION:
                raise DurationError(
                    f'Booking duration cannot exceed {MAX_BOOKING_DURATION.days} days',
                    max_days=MAX_BOOKING_DURATION.days,
                    actual_days=duration_days,
                )

            # Validate advance booking
            max_advance = now + timedelta(days=MAX_ADVANCE_DAYS)
            if start_date > max_advance:
                raise DateError(
                    'Booking too far in advance',
                    start_date=start_date,
                    details={'max_advance_date': max_advance.isoformat()},
                )

            # Lock the equipment row last (AD-7) and re-read it once locked.
            await lock_equipment_rows(self.repository.session, [equipment_id])

            # Check if equipment exists
            equipment = await self.equipment_repository.get(equipment_id)
            if not equipment:
                raise NotFoundError(
                    f'Equipment {equipment_id} not found',
                    details={'equipment_id': equipment_id},
                )

            # Check equipment availability (AD-14 unified predicate).
            if not await self.equipment_repository.check_availability(
                equipment_id, start_date, end_date
            ):
                raise AvailabilityError(
                    message=f'Equipment {equipment_id} is not available',
                    resource_id=str(equipment_id),
                    resource_type='equipment',
                    details={
                        'equipment_id': equipment_id,
                        'start_date': start_date.isoformat(),
                        'end_date': end_date.isoformat(),
                    },
                )

            # Create booking
            booking = Booking(
                client_id=resolved_client_id,
                contact_client_id=shipment.contact_client_id,
                equipment_id=equipment_id,
                quantity=quantity,
                start_date=start_date,
                end_date=end_date,
                total_amount=Decimal(str(total_amount)),
                deposit_amount=Decimal(str(deposit_amount)),
                notes=notes,
                project_id=project_id,
                shipment_id=shipment_id,
            )
            # A new live position can change the derived shipment status
            # (e.g. an empty BOOKED shipment with a past period becomes
            # OVERDUE). Compute it before the repository create so the status
            # update and the new booking are flushed and committed together
            # when commit=True (commit forwarding stays unchanged). Restore
            # the in-memory status if the repository create fails so a
            # failed savepoint (commit=False) never leaves shipment.status
            # dirty.
            live_result = await self.repository.session.execute(
                select(Booking)
                .where(
                    Booking.shipment_id == shipment.id,
                    Booking.removed_from_shipment_at.is_(None),
                )
                .order_by(Booking.id.asc())
                .execution_options(populate_existing=True)
            )
            live_bookings = list(live_result.scalars().all())
            live_bookings.append(booking)
            computed_status = compute_shipment_status(shipment, live_bookings)
            previous_status = shipment.status
            if computed_status != shipment.status:
                shipment.status = computed_status
            try:
                created_booking = await self.repository.create(booking, commit=commit)
            except Exception:
                if computed_status != previous_status:
                    shipment.status = previous_status
                raise

            # Load related objects
            return await self.get_booking_with_relations(created_booking.id)
        except (
            ValidationError,
            DateError,
            DurationError,
            StateError,
            AvailabilityError,
        ):
            raise
        except Exception:
            if commit:
                await self.repository.session.rollback()
            raise

    async def update_booking(
        self,
        booking_id: int,
        start_date: Optional[datetime] = None,
        end_date: Optional[datetime] = None,
        total_amount: Optional[float] = None,
        deposit_amount: Optional[float] = None,
        paid_amount: Optional[float] = None,
        quantity: Optional[int] = None,
        notes: Optional[str] = None,
        commit: bool = True,
    ) -> Booking:
        """Update booking.

        Args:
            booking_id: Booking ID
            start_date: New start date (optional)
            end_date: New end date (optional)
            total_amount: New total amount (optional)
            deposit_amount: New deposit amount (optional)
            paid_amount: New paid amount (optional)
            quantity: New quantity (optional)
            notes: New notes (optional)
            commit: Commit the transaction. Pass False to keep the update in
                the current transaction and commit it together with the
                caller's other operations.

        Returns:
            Updated booking with related objects loaded

        Raises:
            ValidationError: If booking_id is not positive
            NotFoundError: If booking is not found
            DateError: If new dates are invalid
            StateError: If equipment is not available for new dates
            ValueError: If any validation fails
        """
        try:
            if booking_id <= 0:
                raise ValidationError('Booking ID must be positive')

            initial = await self.repository.get(booking_id, include_deleted=True)
            if not initial:
                raise NotFoundError(
                    f'Booking with ID {booking_id} not found',
                    details={'booking_id': booking_id},
                )

            # AD-7 lock order: project -> shipment -> booking -> equipment.
            project_id = initial.project_id
            shipment_id = initial.shipment_id
            project = await lock_project_row(self.repository.session, project_id)
            if project is None or project.deleted_at is not None:
                raise NotFoundError(
                    f'Project with ID {project_id} not found',
                    details={'project_id': project_id},
                )
            shipment = await lock_shipment_row(self.repository.session, shipment_id)
            if (
                shipment is None
                or shipment.deleted_at is not None
                or shipment.project_id != project_id
            ):
                raise NotFoundError(
                    f'Shipment with ID {shipment_id} not found',
                    details={'shipment_id': shipment_id},
                )

            locked = await lock_booking_rows(self.repository.session, [booking_id])
            booking = locked.get(booking_id)
            if booking is None:
                raise NotFoundError(
                    f'Booking with ID {booking_id} not found',
                    details={'booking_id': booking_id},
                )
            if booking.project_id != project_id or booking.shipment_id != shipment_id:
                raise ValidationError(
                    'Booking does not belong to the specified shipment',
                    details={
                        'booking_id': booking_id,
                        'project_id': project_id,
                        'shipment_id': shipment_id,
                    },
                )

            await lock_equipment_rows(self.repository.session, [booking.equipment_id])
            self.ensure_position_writable(booking, shipment)

            if start_date is not None:
                start_date = ensure_timezone_aware(start_date)
            if end_date is not None:
                end_date = ensure_timezone_aware(end_date)

            effective_start = (
                start_date if start_date is not None else booking.start_date
            )
            effective_end = end_date if end_date is not None else booking.end_date
            dates_changed = (
                start_date is not None and start_date != booking.start_date
            ) or (end_date is not None and end_date != booking.end_date)
            if booking.actual_return_date is not None and dates_changed:
                raise ValidationError(
                    'Dates of an accepted position cannot be changed',
                    details={
                        'booking_id': booking_id,
                        'current_start_date': booking.start_date.isoformat(),
                        'current_end_date': booking.end_date.isoformat(),
                        'requested_start_date': (
                            start_date.isoformat() if start_date else None
                        ),
                        'requested_end_date': (
                            end_date.isoformat() if end_date else None
                        ),
                    },
                )
            if dates_changed and booking.booking_status in (
                BookingStatus.COMPLETED,
                BookingStatus.CANCELLED,
            ):
                raise ValidationError(
                    'Dates of a closed position cannot be changed',
                    details={
                        'booking_id': booking_id,
                        'booking_status': booking.booking_status.value,
                        'requested_start_date': (
                            start_date.isoformat() if start_date else None
                        ),
                        'requested_end_date': (
                            end_date.isoformat() if end_date else None
                        ),
                    },
                )

            if quantity is not None:
                if quantity <= 0:
                    raise ValidationError('Quantity must be positive')
                if quantity > booking.quantity and (
                    booking.actual_return_date is not None
                    or booking.booking_status
                    in (
                        BookingStatus.COMPLETED,
                        BookingStatus.CANCELLED,
                        BookingStatus.OVERDUE,
                    )
                ):
                    raise ValidationError(
                        'Quantity of a returned or closed position cannot be increased',
                        details={
                            'booking_id': booking_id,
                            'booking_status': booking.booking_status.value,
                            'actual_return_date': (
                                booking.actual_return_date.isoformat()
                                if booking.actual_return_date
                                else None
                            ),
                            'requested_quantity': quantity,
                        },
                    )

            if start_date is not None or end_date is not None:
                # Validate the effective date pair and duration.
                if effective_start > effective_end:
                    raise ValidationError(
                        'Start date must be earlier or equal to end date'
                    )

                duration = effective_end - effective_start
                duration_hours = duration.total_seconds() / 3600

                if duration < MIN_BOOKING_DURATION:
                    min_hours = MIN_BOOKING_DURATION.total_seconds() / 3600
                    raise DurationError(
                        f'Booking duration must be at least {min_hours:.0f} hour(s)',
                        actual_days=duration.days,
                        details={
                            'min_hours': min_hours,
                            'actual_hours': duration_hours,
                        },
                    )
                if duration > MAX_BOOKING_DURATION:
                    raise DurationError(
                        f'Booking duration cannot exceed {MAX_BOOKING_DURATION.days} '
                        'days',
                        max_days=MAX_BOOKING_DURATION.days,
                        actual_days=duration.days,
                    )

                # Re-check availability under lock whenever either date moves.
                if dates_changed and not (
                    await self.equipment_repository.check_availability(
                        booking.equipment_id,
                        effective_start,
                        effective_end,
                        exclude_booking_id=booking_id,
                    )
                ):
                    raise AvailabilityError(
                        message=f'Equipment {booking.equipment_id} is not available',
                        resource_id=str(booking.equipment_id),
                        resource_type='equipment',
                        details={
                            'equipment_id': booking.equipment_id,
                            'start_date': effective_start.isoformat(),
                            'end_date': effective_end.isoformat(),
                        },
                    )

            # Update fields if provided
            if quantity is not None:
                booking.quantity = quantity
            if start_date is not None:
                booking.start_date = start_date
            if end_date is not None:
                booking.end_date = end_date
            if total_amount is not None:
                booking.total_amount = Decimal(str(total_amount))
            if deposit_amount is not None:
                booking.deposit_amount = Decimal(str(deposit_amount))
            if paid_amount is not None:
                booking.paid_amount = Decimal(str(paid_amount))
            if notes is not None:
                booking.notes = notes

            # Ensure equipment_id is preserved
            booking.equipment_id = booking.equipment_id

            updated_booking = await self.repository.update(booking, commit=commit)
            return await self.get_booking_with_relations(updated_booking.id)
        except (ValidationError, DateError, StateError) as e:
            # Do not convert domain-specific errors to ValueError
            if isinstance(e, NotFoundError):
                raise
            raise e
        except AvailabilityError:
            # Re-raise AvailabilityError without converting
            raise

    async def get_booking(self, booking_id: int) -> Booking:
        """Get booking by ID, including soft-deleted ones.

        Args:
            booking_id: Booking ID

        Returns:
            Booking if found

        Raises:
            ValidationError: If booking_id is not positive
            NotFoundError: If booking is not found
        """
        if booking_id <= 0:
            raise ValidationError('Booking ID must be positive')

        # Call repository.get with include_deleted=True
        booking = await self.repository.get(booking_id, include_deleted=True)
        if not booking:
            raise NotFoundError(
                f'Booking with ID {booking_id} not found',
                details={'booking_id': booking_id},
            )
        return booking

    async def get_bookings(self) -> List[Booking]:
        """Get all bookings.

        Returns:
            List of all bookings
        """
        return await self.repository.get_all()

    async def get_by_client(self, client_id: int) -> List[BookingWithDetails]:
        """Get bookings by client.

        Args:
            client_id: Client ID

        Returns:
            List of client's bookings with details

        Raises:
            ValidationError: If client_id is not positive
        """
        if client_id <= 0:
            raise ValidationError('Client ID must be positive')
        return await self.repository.get_by_client(client_id)

    async def get_by_equipment(
        self, equipment_id: int, include_deleted: bool = False
    ) -> List[Booking]:
        """Get bookings by equipment.

        Args:
            equipment_id: Equipment ID

        Returns:
            List of equipment's bookings (includes soft-deleted when
            include_deleted=True)

        Raises:
            ValidationError: If equipment_id is not positive
        """
        if equipment_id <= 0:
            raise ValidationError('Equipment ID must be positive')
        return await self.repository.get_by_equipment(
            equipment_id, include_deleted=include_deleted
        )

    async def get_active_for_period(
        self, start_date: datetime, end_date: datetime
    ) -> List[Booking]:
        """Get active bookings for period.

        Args:
            start_date: Period start date
            end_date: Period end date

        Returns:
            List of active bookings for period

        Raises:
            DateError: If dates are invalid
        """
        if start_date > end_date:
            raise DateError(
                'Start date must be earlier or equal to end date',
                start_date=start_date,
                end_date=end_date,
            )
        return await self.repository.get_active_for_period(start_date, end_date)

    async def get_by_status(self, status: BookingStatus) -> List[Booking]:
        """Get bookings by status.

        Args:
            status: Booking status

        Returns:
            List of bookings with specified status

        Raises:
            ValidationError: If status is invalid
        """
        if not isinstance(status, BookingStatus):
            raise ValidationError(
                'Invalid booking status',
                details={'status': str(status)},
            )
        return await self.repository.get_by_status(status)

    async def get_by_payment_status(self, status: PaymentStatus) -> List[Booking]:
        """Get bookings by payment status.

        Args:
            status: Payment status

        Returns:
            List of bookings with specified status

        Raises:
            ValidationError: If status is invalid
        """
        if not isinstance(status, PaymentStatus):
            raise ValidationError(
                'Invalid payment status',
                details={'status': str(status)},
            )
        return await self.repository.get_by_payment_status(status)

    async def get_overdue(self, now: datetime) -> List[Booking]:
        """Get overdue bookings.

        Args:
            now: Current datetime

        Returns:
            List of overdue bookings
        """
        now = datetime.now(timezone.utc)
        return await self.repository.get_overdue(now)

    async def delete_booking(self, booking_id: int, commit: bool = True) -> None:
        """Soft delete a booking position inside its shipment.

        In one transaction the position gets both ``deleted_at`` and
        ``removed_from_shipment_at`` set to the same server time; the shipment,
        the booking ID and linked documents are preserved, and equipment is
        released for ACTIVE/OVERDUE positions by the existing rules. Deletion
        is forbidden in COMPLETED/CANCELLED shipments (400). Deleting an
        already deleted/removed position is an idempotent no-op.

        Args:
            booking_id: Booking ID
            commit: Commit the transaction at the end of the operation

        Raises:
            ValidationError: Booking ID is invalid or shipment is closed
            NotFoundError: If booking, shipment or project is not found/deleted
        """
        if booking_id <= 0:
            raise ValidationError('Booking ID must be positive')

        try:
            initial = await self.repository.get(booking_id, include_deleted=True)
            if not initial:
                raise NotFoundError(f'Booking with ID {booking_id} not found')

            # AD-7 lock order: project -> shipment -> booking -> equipment.
            project_id = initial.project_id
            shipment_id = initial.shipment_id
            project = await lock_project_row(self.repository.session, project_id)
            if project is None or project.deleted_at is not None:
                raise NotFoundError(
                    f'Project with ID {project_id} not found',
                    details={'project_id': project_id},
                )
            shipment = await lock_shipment_row(self.repository.session, shipment_id)
            if (
                shipment is None
                or shipment.deleted_at is not None
                or shipment.project_id != project_id
            ):
                raise NotFoundError(
                    f'Shipment with ID {shipment_id} not found',
                    details={'shipment_id': shipment_id},
                )
            locked = await lock_booking_rows(self.repository.session, [booking_id])
            booking = locked.get(booking_id)
            if booking is None:
                raise NotFoundError(f'Booking with ID {booking_id} not found')

            # Closed shipment is rejected before the idempotency shortcut so a
            # position of a COMPLETED/CANCELLED shipment always reports 400.
            self.ensure_shipment_writable(shipment)
            if (
                booking.removed_from_shipment_at is not None
                or booking.deleted_at is not None
            ):
                # Repeated deletion of an already removed position is
                # idempotent; end the transaction so the row locks release.
                if commit:
                    await self.repository.session.commit()
                return

            await lock_equipment_rows(self.repository.session, [booking.equipment_id])

            # Soft delete inside the same transaction (flush-only until the
            # caller's commit at the end of the operation). Both markers are
            # set to the same database timestamp in one UPDATE.
            await self.repository.soft_delete_position(booking.id)

            # Release equipment for ACTIVE and OVERDUE bookings alike.
            if booking.booking_status in (BookingStatus.ACTIVE, BookingStatus.OVERDUE):
                await self.equipment_service.change_status(
                    booking.equipment_id,
                    EquipmentStatus.AVAILABLE,
                    exclude_booking_id=booking.id,
                    commit=False,
                )

            # Removing a live position can change the derived shipment status
            # immediately (empty -> BOOKED, all remaining closed with a return
            # -> COMPLETED with cascade) within the same transaction.
            await recalculate_shipment_status(self.repository.session, shipment)

            if commit:
                await self.repository.session.commit()
        except Exception:
            if commit:
                await self.repository.session.rollback()
            raise

    @staticmethod
    def validate_activation(booking: Booking) -> None:
        """Reject activating a booking that still carries a return date."""
        if booking.actual_return_date is not None:
            message = (
                'Для активирования принятой позиции откатите возврат '
                'в приёмке отгрузки.'
            )
            raise StatusTransitionError(
                message,
                current_status=booking.booking_status.value,
                new_status=BookingStatus.ACTIVE.value,
            )

    async def change_status(
        self,
        booking_id: int,
        new_status: BookingStatus,
        commit: bool = True,
    ) -> Booking:
        """Change booking status.

        Args:
            booking_id: Booking ID
            new_status: New booking status
            commit: Commit the transaction. Pass False to keep the status
                change in the current transaction and commit it together
                with the caller's other operations.

        Returns:
            Updated booking with related objects loaded

        Raises:
            NotFoundError: If booking not found
            StateError: If equipment is not available for booking
        """
        booking = await self.repository.get(booking_id, include_deleted=True)
        if not booking:
            raise NotFoundError(f'Booking with ID {booking_id} not found')

        # AD-7 lock order: project -> shipment -> booking -> equipment.
        project_id = booking.project_id
        shipment_id = booking.shipment_id
        project = await lock_project_row(self.repository.session, project_id)
        if project is None or project.deleted_at is not None:
            raise NotFoundError(
                f'Project with ID {project_id} not found',
                details={'project_id': project_id},
            )
        shipment = await lock_shipment_row(self.repository.session, shipment_id)
        if (
            shipment is None
            or shipment.deleted_at is not None
            or shipment.project_id != project_id
        ):
            raise NotFoundError(
                f'Shipment with ID {shipment_id} not found',
                details={'shipment_id': shipment_id},
            )
        locked_bookings = await lock_booking_rows(self.repository.session, [booking_id])
        booking = locked_bookings.get(booking_id)
        if booking is None:
            raise NotFoundError(f'Booking with ID {booking_id} not found')
        await lock_equipment_rows(self.repository.session, [booking.equipment_id])
        self.ensure_position_writable(booking, shipment)

        # Only check equipment availability for ACTIVE status
        if new_status == BookingStatus.ACTIVE:
            self.validate_activation(booking)
            # Check equipment availability
            equipment = await self.equipment_repository.get(booking.equipment_id)
            if not equipment or equipment.status not in [
                EquipmentStatus.AVAILABLE,
                EquipmentStatus.RENTED,
            ]:
                raise StateError('Equipment is not available for booking')

            # Check for overlapping bookings
            is_available = await self.equipment_repository.check_availability(
                equipment.id,
                booking.start_date,
                booking.end_date,
                exclude_booking_id=booking.id,
            )
            if not is_available:
                raise StateError('Equipment is already booked for this period')

        try:
            # Update equipment status inside the same transaction; the single
            # commit happens in the repository update below (AD-7). Mutate the
            # booking only after the equipment step succeeds so a failure with
            # commit=False does not leave a dirty booking in the session.
            if new_status == BookingStatus.ACTIVE:
                await self.equipment_service.change_status(
                    booking.equipment_id,
                    EquipmentStatus.RENTED,
                    commit=False,
                )
            elif new_status in [BookingStatus.COMPLETED, BookingStatus.CANCELLED]:
                await self.equipment_service.change_status(
                    booking.equipment_id,
                    EquipmentStatus.AVAILABLE,
                    exclude_booking_id=booking.id,
                    commit=False,
                )

            booking.booking_status = new_status
            updated_booking = await self.repository.update(booking, commit=False)
            # Closing or reopening a position changes the derived shipment
            # status; recalculate it in the same transaction.
            await recalculate_shipment_status(self.repository.session, shipment)
            if commit:
                await self.repository.session.commit()
            return await self.get_booking_with_relations(updated_booking.id)
        except Exception:
            if commit:
                await self.repository.session.rollback()
            raise

    async def change_payment_status(
        self, booking_id: int, status: PaymentStatus, commit: bool = True
    ) -> Booking:
        """Change booking payment status.

        Args:
            booking_id: Booking ID
            status: New payment status
            commit: Commit the transaction. Pass False to keep the payment
                status change in the current transaction and commit it
                together with the caller's other operations.

        Returns:
            Updated booking with related objects loaded

        Raises:
            NotFoundError: If booking is not found
            StatusTransitionError: If status transition is invalid
        """
        booking = await self.repository.get(booking_id)
        if not booking or booking.removed_from_shipment_at is not None:
            raise NotFoundError(
                f'Booking with ID {booking_id} not found',
                details={'booking_id': booking_id},
            )

        # Define allowed transitions
        allowed_transitions: dict[str, list[str]] = {
            PaymentStatus.PENDING.value: [
                PaymentStatus.PARTIAL.value,
                PaymentStatus.PAID.value,
            ],
            PaymentStatus.PARTIAL.value: [
                PaymentStatus.PAID.value,
                PaymentStatus.PENDING.value,
            ],
            PaymentStatus.PAID.value: [PaymentStatus.PENDING.value],
            PaymentStatus.REFUNDED.value: [],
            PaymentStatus.OVERDUE.value: [
                PaymentStatus.PAID.value,
                PaymentStatus.PENDING.value,
            ],
        }

        current_status = booking.payment_status.value
        new_status = status.value
        allowed = allowed_transitions.get(current_status, [])
        if new_status not in allowed:
            raise StatusTransitionError(
                f'Invalid payment status transition from {current_status} '
                f'to {new_status}',
                current_status=current_status,
                new_status=new_status,
                allowed_transitions=allowed,
            )

        booking.payment_status = status
        updated_booking = await self.repository.update(booking, commit=commit)

        return await self.get_booking_with_relations(updated_booking.id)

    async def _check_equipment_availability(
        self,
        equipment_ids: list[int],
        available_from: datetime,
        available_to: datetime,
    ) -> None:
        """Check if all equipment is available for the given time period.

        Args:
            equipment_ids: List of equipment IDs to check
            available_from: Start of the period
            available_to: End of the period

        Raises:
            AvailabilityError: If any equipment is not available
        """
        for equipment_id in equipment_ids:
            if not await self.equipment_repository.check_availability(
                equipment_id, available_from, available_to
            ):
                raise AvailabilityError(
                    message='Equipment is not available for the specified time period',
                    resource_id=str(equipment_id),
                    resource_type='equipment',
                    details={
                        'available_from': available_from.isoformat(),
                        'available_to': available_to.isoformat(),
                    },
                )

    async def _check_equipment_availability_for_update(
        self,
        equipment_ids: list[int],
        booking_id: int,
        available_from: datetime,
        available_to: datetime,
    ) -> None:
        """Check if all equipment is available for the given time period.

        This check excludes the current booking from availability verification.

        Args:
            equipment_ids: List of equipment IDs to check
            booking_id: ID of the current booking to exclude from check
            available_from: Start of the period
            available_to: End of the period

        Raises:
            AvailabilityError: If any equipment is not available
        """
        for equipment_id in equipment_ids:
            is_available = await self.equipment_repository.check_availability(
                equipment_id,
                available_from,
                available_to,
                exclude_booking_id=booking_id,
            )
            if not is_available:
                raise AvailabilityError(
                    message='Equipment is not available for the specified time period',
                    resource_id=str(equipment_id),
                    resource_type='equipment',
                    details={
                        'booking_id': str(booking_id),
                        'available_from': available_from.isoformat(),
                        'available_to': available_to.isoformat(),
                    },
                )

    async def get_booking_with_relations(self, booking_id: int) -> Booking:
        """Get booking with related objects loaded.

        Args:
            booking_id: Booking ID

        Returns:
            Booking with related objects loaded

        Raises:
            NotFoundError: If booking is not found
        """
        # First check if the booking exists
        if booking_id <= 0:
            raise ValidationError('Booking ID must be positive')

        # Use the repository to get the booking with relations
        booking = await self.repository.get_with_relations(booking_id)
        if booking is None:
            raise NotFoundError(
                f'Booking with ID {booking_id} not found',
                details={'booking_id': booking_id},
            )

        return booking

    async def get_filtered_bookings_query(
        self,
        query: Optional[str] = None,
        equipment_query: Optional[str] = None,
        equipment_id: Optional[int] = None,
        booking_status: Optional[BookingStatus] = None,
        payment_status: Optional[PaymentStatus] = None,
        start_date: Optional[datetime] = None,
        end_date: Optional[datetime] = None,
        active_only: bool = False,
        include_deleted: bool = False,
    ) -> Any:
        """Get bookings query for pagination support.

        This method returns a SQLAlchemy query object that can be used
        with fastapi-pagination to provide efficient database-level pagination.

        Args:
            query: Search query for client details.
            equipment_query: Search query for equipment details.
            equipment_id: Filter by equipment ID.
            booking_status: Filter by booking status.
            payment_status: Filter by payment status.
            start_date: Filter by start date.
            end_date: Filter by end date.
            active_only: Return only active bookings.

        Returns:
            SQLAlchemy query object for pagination
        """
        # Get the paginatable query from repository
        bookings_query = self.repository.get_paginatable_query(
            query=query,
            equipment_query=equipment_query,
            equipment_id=equipment_id,
            booking_status=booking_status,
            payment_status=payment_status,
            start_date=start_date,
            end_date=end_date,
            include_deleted=include_deleted,
        )

        # Apply active_only filter if needed
        if active_only:
            active_statuses = [
                BookingStatus.PENDING,
                BookingStatus.CONFIRMED,
                BookingStatus.ACTIVE,
                BookingStatus.OVERDUE,
            ]
            bookings_query = bookings_query.where(
                Booking.booking_status.in_(active_statuses)
            )

        return bookings_query

    async def get_filtered_bookings(
        self,
        query: Optional[str] = None,
        equipment_query: Optional[str] = None,
        equipment_id: Optional[int] = None,
        booking_status: Optional[BookingStatus] = None,
        payment_status: Optional[PaymentStatus] = None,
        start_date: Optional[datetime] = None,
        end_date: Optional[datetime] = None,
        active_only: bool = False,
        # Add skip/limit if pagination handled here, otherwise in repository
    ) -> List[BookingWithDetails]:
        """Get bookings based on various filter criteria.

        Args:
            query: Search query for client details.
            equipment_query: Search query for equipment details.
            equipment_id: Filter by equipment ID.
            booking_status: Filter by booking status.
            payment_status: Filter by payment status.
            start_date: Filter by start date.
            end_date: Filter by end date.
            active_only: Return only active bookings.

        Returns:
            List of filtered bookings with details and relations loaded.
        """
        result: List[BookingWithDetails] = await self.repository.get_filtered(
            query=query,
            equipment_query=equipment_query,
            equipment_id=equipment_id,
            booking_status=booking_status,
            payment_status=payment_status,
            start_date=start_date,
            end_date=end_date,
        )

        if active_only:
            active_statuses = [
                BookingStatus.PENDING,
                BookingStatus.CONFIRMED,
                BookingStatus.ACTIVE,
                BookingStatus.OVERDUE,
            ]
            filtered_result: List[BookingWithDetails] = []
            for booking in result:
                status: BookingStatus = getattr(booking, 'booking_status')
                if status in active_statuses:
                    filtered_result.append(booking)
            return filtered_result
        return result
