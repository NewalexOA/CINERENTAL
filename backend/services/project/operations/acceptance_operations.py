"""Acceptance operations for shipment positions.

This module applies equipment acceptance marks to bookings of one shipment in
one transaction, bypassing the service layer because
``BookingService.change_status``, ``EquipmentService.change_status`` and
``BaseRepository.update`` commit on their own. The operation flushes only; the
caller assembles the response and owns the single commit.
"""

from datetime import datetime
from typing import Dict, List, Optional

from loguru import logger
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from backend.constants.log_messages import ProjectLogMessages
from backend.core.timezone_utils import ensure_timezone_aware
from backend.exceptions import AvailabilityError, NotFoundError, ValidationError
from backend.exceptions.messages import ProjectErrorMessages, ResourceErrorMessages
from backend.models import (
    Booking,
    BookingStatus,
    EquipmentStatus,
    Shipment,
    ShipmentStatus,
)
from backend.repositories import BookingRepository, EquipmentRepository
from backend.repositories.locking import (
    lock_bookings_for_shipment,
    lock_equipment_rows,
    lock_project_row,
    lock_shipment_row,
)


class AcceptanceOperations:
    """Class for applying shipment equipment acceptance atomically."""

    def __init__(self, db_session: AsyncSession) -> None:
        """Initialize acceptance operations.

        Args:
            db_session: Database session
        """
        self.db_session = db_session
        self.booking_repository = BookingRepository(db_session)
        self.equipment_repository = EquipmentRepository(db_session)

    async def apply_acceptance(
        self,
        project_id: int,
        shipment_id: int,
        acceptance_date: datetime,
        accepted_booking_ids: List[int],
        reverted_booking_ids: List[int],
        accepted_booking_dates: Optional[dict[int, datetime]] = None,
    ) -> Shipment:
        """Apply an acceptance delta to positions of one shipment atomically.

        Accepted bookings become ``COMPLETED`` with ``actual_return_date``
        set to ``acceptance_date`` and their equipment becomes ``AVAILABLE``.
        Reverted bookings become ``ACTIVE`` with ``actual_return_date``
        cleared, ``deleted_at`` reset and their equipment becomes ``RENTED``.
        Bookings already in the target state are left untouched (no-op).

        Every position of the shipment is locked after the shipment row. After
        the whole delta is applied, the shipment status is recalculated once
        from a fresh read of all live positions: an ``ACTIVE`` shipment is
        moved to ``COMPLETED`` when at least one live position is returned and
        every live position is closed, applying the completion cascade from
        AD-21 in the same transaction; a ``COMPLETED`` shipment is moved back
        to ``ACTIVE`` when at least one live position is open, changing only
        the shipment status. A request that changed no position never triggers
        the recalculation.

        Args:
            project_id: Project ID
            shipment_id: Shipment ID belonging to the project
            acceptance_date: Date recorded as actual return date
            accepted_booking_ids: Bookings to mark as accepted
            reverted_booking_ids: Bookings whose acceptance to revert
            accepted_booking_dates: Per-booking acceptance dates

        Returns:
            The locked shipment with the changes flushed; the caller commits

        Raises:
            NotFoundError: If project, shipment or equipment is not found
            ValidationError: If the shipment status, booking membership or
                booking status is not acceptable
            AvailabilityError: If a reverted booking's equipment is
                unavailable for its period
        """
        log = logger.bind(
            project_id=project_id,
            shipment_id=shipment_id,
            accepted_count=len(accepted_booking_ids),
            reverted_count=len(reverted_booking_ids),
        )

        try:
            acceptance_date = ensure_timezone_aware(acceptance_date)

            # AD-7 lock order: project -> shipment -> bookings -> equipment.
            project = await lock_project_row(self.db_session, project_id)
            if project is None or project.deleted_at is not None:
                log.warning(ProjectLogMessages.PROJECT_NOT_FOUND, project_id)
                raise NotFoundError(
                    ProjectErrorMessages.PROJECT_NOT_FOUND.format(project_id),
                    details={'project_id': project_id},
                )

            shipment = await lock_shipment_row(self.db_session, shipment_id)
            if (
                shipment is None
                or shipment.deleted_at is not None
                or shipment.project_id != project_id
            ):
                raise NotFoundError(
                    ProjectErrorMessages.SHIPMENT_NOT_FOUND.format(shipment_id),
                    details={
                        'project_id': project_id,
                        'shipment_id': shipment_id,
                    },
                )

            if shipment.status not in (
                ShipmentStatus.ACTIVE,
                ShipmentStatus.COMPLETED,
            ):
                raise ValidationError(
                    ProjectErrorMessages.INVALID_SHIPMENT_STATUS_FOR_ACCEPTANCE.format(
                        shipment.id, shipment.status.value
                    ),
                    details={
                        'project_id': project_id,
                        'shipment_id': shipment_id,
                        'shipment_status': shipment.status.value,
                    },
                )

            requested_ids = list(
                dict.fromkeys(accepted_booking_ids + reverted_booking_ids)
            )
            # AD-7/AD-17: lock every position of the shipment (including
            # deleted and removed rows) before resolving the request.
            positions = await lock_bookings_for_shipment(self.db_session, shipment.id)
            bookings = await self._resolve_requested_bookings(
                project_id,
                shipment_id,
                requested_ids,
                {booking.id: booking for booking in positions},
            )

            # Equipment locks are taken last, in ascending id order.
            await lock_equipment_rows(
                self.db_session,
                [booking.equipment_id for booking in bookings.values()],
            )

            # Reject the whole request before mutating anything.
            acceptable_statuses = (
                BookingStatus.ACTIVE,
                BookingStatus.OVERDUE,
                BookingStatus.COMPLETED,
            )
            for booking_id in requested_ids:
                booking = bookings[booking_id]
                if booking.booking_status == BookingStatus.CANCELLED:
                    raise ValidationError(
                        ProjectErrorMessages.CANCELLED_BOOKING_NOT_ACCEPTABLE.format(
                            booking_id
                        ),
                        details={'booking_id': booking_id},
                    )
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

            changed = False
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
                changed = True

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
                )
                if not is_available:
                    raise AvailabilityError(
                        ProjectErrorMessages.BOOKING_NOT_AVAILABLE_FOR_REVERT.format(
                            booking_id
                        ),
                        resource_id=str(booking.equipment_id),
                        resource_type='equipment',
                        details={
                            'booking_id': booking_id,
                            'equipment_id': booking.equipment_id,
                            'project_id': project_id,
                            'shipment_id': shipment_id,
                        },
                    )

                booking.deleted_at = None
                booking.booking_status = BookingStatus.ACTIVE
                booking.actual_return_date = None
                await self._set_equipment_status(
                    booking.equipment_id, EquipmentStatus.RENTED
                )
                await self.db_session.flush()
                changed = True

            await self.db_session.flush()

            # AD-17: one status recalculation after the whole delta, from a
            # fresh read of all live positions; a no-op request skips it.
            if changed:
                await self._recalculate_shipment_status(shipment)

            log.info(
                'Shipment acceptance applied (project ID: {}, shipment ID: {})',
                project_id,
                shipment_id,
            )
            return shipment

        except (NotFoundError, ValidationError, AvailabilityError):
            # Re-raise domain exceptions
            await self.db_session.rollback()
            raise
        except Exception as e:
            # Handle unexpected errors
            await self.db_session.rollback()
            log.error('Failed to apply shipment acceptance: {}', str(e))
            raise

    async def _recalculate_shipment_status(self, shipment: Shipment) -> bool:
        """Recalculate a locked shipment status from all live positions.

        The decision uses a fresh query of all live positions of the shipment
        (AD-17); the accepted/reverted request lists are not consulted. An
        ``ACTIVE`` shipment becomes ``COMPLETED`` with the flush-only
        completion cascade (AD-21) when at least one live position is returned
        and every live position is closed. A ``COMPLETED`` shipment becomes
        ``ACTIVE`` without the cascade when at least one live position is open;
        all other positions keep their status and ``deleted_at``.

        Args:
            shipment: Locked shipment whose delta was already applied

        Returns:
            True when the shipment status was changed
        """
        if shipment.status not in (ShipmentStatus.ACTIVE, ShipmentStatus.COMPLETED):
            return False
        result = await self.db_session.execute(
            select(Booking)
            .where(
                Booking.shipment_id == shipment.id,
                Booking.removed_from_shipment_at.is_(None),
            )
            .order_by(Booking.id.asc())
            .execution_options(populate_existing=True)
        )
        live_bookings = list(result.scalars().all())

        if shipment.status == ShipmentStatus.ACTIVE:
            if not live_bookings:
                return False
            if not any(
                booking.actual_return_date is not None for booking in live_bookings
            ):
                return False
            all_closed = all(
                booking.actual_return_date is not None
                or booking.booking_status
                in (BookingStatus.COMPLETED, BookingStatus.CANCELLED)
                for booking in live_bookings
            )
            if not all_closed:
                return False

            shipment.status = ShipmentStatus.COMPLETED
            await self.booking_repository.apply_completion_cascade(shipment.id)
            await self.db_session.flush()
            logger.info(
                'Shipment auto-completed (project ID: {}, shipment ID: {})',
                shipment.project_id,
                shipment.id,
            )
            return True

        has_open_live_position = any(
            booking.actual_return_date is None
            and booking.booking_status
            not in (BookingStatus.COMPLETED, BookingStatus.CANCELLED)
            for booking in live_bookings
        )
        if not has_open_live_position:
            return False

        shipment.status = ShipmentStatus.ACTIVE
        await self.db_session.flush()
        logger.info(
            'Shipment reopened after acceptance revert '
            '(project ID: {}, shipment ID: {})',
            shipment.project_id,
            shipment.id,
        )
        return True

    async def _resolve_requested_bookings(
        self,
        project_id: int,
        shipment_id: int,
        booking_ids: List[int],
        locked_positions: Dict[int, Booking],
    ) -> Dict[int, Booking]:
        """Resolve requested IDs against locked positions of the shipment.

        Args:
            project_id: Project ID
            shipment_id: Shipment ID
            booking_ids: Requested booking IDs in request order
            locked_positions: All positions of the shipment keyed by ID

        Returns:
            Mapping of requested booking ID to fresh booking instance

        Raises:
            ValidationError: If a booking is missing, belongs to another
                project/shipment, or was explicitly removed from the shipment
        """
        missing_ids = [
            booking_id
            for booking_id in booking_ids
            if booking_id not in locked_positions
        ]
        foreign_or_missing: Dict[int, Booking] = {}
        if missing_ids:
            result = await self.db_session.execute(
                select(Booking).where(Booking.id.in_(missing_ids))
            )
            foreign_or_missing = {
                booking.id: booking for booking in result.scalars().all()
            }
        bookings: Dict[int, Booking] = {}
        for booking_id in booking_ids:
            booking = locked_positions.get(booking_id) or foreign_or_missing.get(
                booking_id
            )
            if booking is None:
                raise ValidationError(
                    ProjectErrorMessages.BOOKING_NOT_FOUND.format(booking_id),
                    details={'booking_id': booking_id},
                )
            if booking.project_id != project_id or booking.shipment_id != shipment_id:
                raise ValidationError(
                    ProjectErrorMessages.BOOKING_NOT_IN_SHIPMENT.format(
                        booking_id, shipment_id
                    ),
                    details={
                        'booking_id': booking_id,
                        'project_id': project_id,
                        'shipment_id': shipment_id,
                        'actual_project_id': booking.project_id,
                        'actual_shipment_id': booking.shipment_id,
                    },
                )
            if getattr(booking, 'removed_from_shipment_at', None) is not None:
                raise ValidationError(
                    ProjectErrorMessages.REMOVED_BOOKING_NOT_ACCEPTABLE.format(
                        booking_id
                    ),
                    details={
                        'booking_id': booking_id,
                        'project_id': project_id,
                        'shipment_id': shipment_id,
                    },
                )
            bookings[booking_id] = booking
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
