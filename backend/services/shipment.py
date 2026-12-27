"""Shipment service module.

Business operations for nested project shipments: listing, atomic creation
with positions, detail, updates and shipment-scoped position queries.
"""

from datetime import datetime
from typing import Any, Dict, List, Optional, Tuple

from loguru import logger
from sqlalchemy.ext.asyncio import AsyncSession

from backend.core.timezone_utils import (
    ensure_timezone_aware,
    normalize_project_period,
    same_minute_utc,
)
from backend.exceptions import (
    BusinessError,
    DateError,
    DurationError,
    NotFoundError,
    ValidationError,
)
from backend.models import BookingStatus, Client, Project, Shipment, ShipmentStatus
from backend.repositories import (
    BookingRepository,
    ClientRepository,
    EquipmentRepository,
    ProjectRepository,
    ShipmentRepository,
)
from backend.repositories.locking import (
    lock_bookings_for_shipment,
    lock_equipment_rows,
    lock_project_row,
    lock_shipment_row,
)
from backend.services.booking import (
    MAX_BOOKING_DURATION,
    MIN_BOOKING_DURATION,
    BookingService,
)
from backend.services.project.formatters import FormattersOperations
from backend.services.project.operations.acceptance_operations import (
    AcceptanceOperations,
)
from backend.services.project.operations.booking_operations import BookingOperations
from backend.services.project.operations.crud_operations import UNSET
from backend.services.project.operations.query_operations import QueryOperations
from backend.services.shipment_status import (
    recalculate_shipment_status,
    status_for_period,
)

CONFLICT_REASON_EQUIPMENT_UNAVAILABLE = 'equipment_unavailable'


class ShipmentService:
    """Service for managing project shipments."""

    def __init__(self, db_session: AsyncSession) -> None:
        """Initialize service.

        Args:
            db_session: Database session
        """
        self.db_session = db_session
        self.repository = ShipmentRepository(db_session)
        self.project_repository = ProjectRepository(db_session)
        self.client_repository = ClientRepository(db_session)
        self.booking_repository = BookingRepository(db_session)
        self.equipment_repository = EquipmentRepository(db_session)
        self.booking_service = BookingService(db_session)
        self.formatters_operations = FormattersOperations(db_session)
        self.query_operations = QueryOperations(db_session)
        self.acceptance_operations = AcceptanceOperations(db_session)

    async def _get_project_or_404(self, project_id: int) -> Project:
        """Return a non-deleted project or raise NotFoundError."""
        project = await self.project_repository.get_by_id(project_id)
        if project is None:
            raise NotFoundError(
                f'Project with ID {project_id} not found',
                details={'project_id': project_id},
            )
        return project

    async def next_shipment_number(self, project_id: int) -> int:
        """Return the next shipment number for the project."""
        await self._get_project_or_404(project_id)
        return await self.repository.get_next_number(project_id)

    async def list_shipments(self, project_id: int) -> List[Shipment]:
        """List non-deleted shipments of the project ordered by number."""
        await self._get_project_or_404(project_id)
        return await self.repository.get_by_project(project_id)

    async def get_shipment(self, project_id: int, shipment_id: int) -> Shipment:
        """Return one non-deleted shipment belonging to the project."""
        await self._get_project_or_404(project_id)
        shipment = await self.repository.get_by_project_and_id(project_id, shipment_id)
        if shipment is None:
            raise NotFoundError(
                f'Shipment with ID {shipment_id} not found',
                details={'project_id': project_id, 'shipment_id': shipment_id},
            )
        return shipment

    async def get_shipment_with_project(
        self, project_id: int, shipment_id: int
    ) -> tuple[Project, Shipment]:
        """Return the project and shipment pair after visibility checks."""
        project = await self._get_project_or_404(project_id)
        shipment = await self.repository.get_by_project_and_id(project_id, shipment_id)
        if shipment is None:
            raise NotFoundError(
                f'Shipment with ID {shipment_id} not found',
                details={'project_id': project_id, 'shipment_id': shipment_id},
            )
        return project, shipment

    async def get_contact_client(self, shipment: Shipment) -> Optional[Client]:
        """Return the shipment contact client, loading it when needed."""
        contact_client = shipment.__dict__.get('contact_client')
        if isinstance(contact_client, Client):
            return contact_client
        return await self.client_repository.get(
            shipment.contact_client_id, include_deleted=True
        )

    async def shipment_to_dict(
        self,
        shipment: Shipment,
        *,
        project_name: str = '',
        bookings: Optional[List[dict]] = None,
    ) -> Dict[str, Any]:
        """Convert a shipment ORM row into an API response dictionary."""
        contact_client = await self.get_contact_client(shipment)
        data: Dict[str, Any] = {
            'id': shipment.id,
            'project_id': shipment.project_id,
            'project_name': project_name,
            'number': shipment.number,
            'name': shipment.name,
            'contact_client_id': shipment.contact_client_id,
            'contact_client_name': (
                contact_client.name if contact_client is not None else ''
            ),
            'start_date': shipment.start_date,
            'end_date': shipment.end_date,
            'status': shipment.status,
            'description': shipment.description,
            'notes': shipment.notes,
            'created_at': shipment.created_at,
            'updated_at': shipment.updated_at,
        }
        if bookings is not None:
            data['bookings'] = bookings
        return data

    async def get_shipment_detail(
        self, project_id: int, shipment_id: int
    ) -> Dict[str, Any]:
        """Return shipment fields together with its positions."""
        project, shipment = await self.get_shipment_with_project(
            project_id, shipment_id
        )
        bookings = await self.formatters_operations.get_project_bookings(
            project_id,
            shipment_id=shipment.id,
            reference_start=shipment.start_date,
            reference_end=shipment.end_date,
        )
        return await self.shipment_to_dict(
            shipment,
            project_name=project.name,
            bookings=bookings,
        )

    async def get_shipment_bookings(
        self, project_id: int, shipment_id: int
    ) -> List[dict]:
        """Return positions of the selected shipment."""
        _, shipment = await self.get_shipment_with_project(project_id, shipment_id)
        return await self.formatters_operations.get_project_bookings(
            project_id,
            shipment_id=shipment.id,
            reference_start=shipment.start_date,
            reference_end=shipment.end_date,
        )

    async def get_shipment_bookings_paginated(
        self,
        project_id: int,
        shipment_id: int,
        query: Optional[str] = None,
        category_id: Optional[int] = None,
        date_filter: str = 'all',
    ) -> Any:
        """Return paginatable positions query for the selected shipment."""
        await self.get_shipment_with_project(project_id, shipment_id)
        return await self.query_operations.get_shipment_bookings_paginated(
            project_id=project_id,
            shipment_id=shipment_id,
            query=query,
            category_id=category_id,
            date_filter=date_filter,
        )

    async def apply_acceptance(
        self,
        project_id: int,
        shipment_id: int,
        acceptance_date: datetime,
        accepted_booking_ids: List[int],
        reverted_booking_ids: List[int],
        accepted_booking_dates: Optional[dict[int, datetime]] = None,
    ) -> Dict[str, Any]:
        """Apply an acceptance delta to shipment positions and return detail.

        Args:
            project_id: Project ID
            shipment_id: Shipment ID belonging to the project
            acceptance_date: Date recorded as actual return date
            accepted_booking_ids: Bookings to mark as accepted
            reverted_booking_ids: Bookings whose acceptance to revert
            accepted_booking_dates: Per-booking acceptance dates

        Returns:
            Shipment detail dictionary with the updated positions
        """
        try:
            await self.acceptance_operations.apply_acceptance(
                project_id=project_id,
                shipment_id=shipment_id,
                acceptance_date=acceptance_date,
                accepted_booking_ids=accepted_booking_ids,
                reverted_booking_ids=reverted_booking_ids,
                accepted_booking_dates=accepted_booking_dates,
            )
            # Assemble the response while the transaction is still open so a
            # serialization failure rolls the acceptance back as a whole.
            detail = await self.get_shipment_detail(project_id, shipment_id)
            await self.db_session.commit()
            return detail
        except Exception:
            await self.db_session.rollback()
            raise

    async def create_shipment(
        self,
        project_id: int,
        bookings: List[Dict[str, Any]],
        name: Optional[str] = None,
        contact_client_id: Optional[int] = None,
        start_date: Optional[datetime] = None,
        end_date: Optional[datetime] = None,
        description: Optional[str] = None,
        notes: Optional[str] = None,
    ) -> Shipment:
        """Create a shipment with at least one position atomically.

        The project row is locked, the number is allocated including
        soft-deleted shipments, and any position error rolls back the whole
        scenario.

        Args:
            project_id: Parent project ID
            bookings: Position payloads (equipment_id, start_date, end_date,
                quantity)
            name: Optional shipment name; defaults to «Отгрузка №N»
            contact_client_id: Explicit contact client; defaults to the
                current project main client
            start_date: Requested period start (must be sent with end_date)
            end_date: Requested period end (must be sent with start_date)
            description: Optional shipment description
            notes: Optional shipment notes

        Returns:
            Created shipment ORM instance

        Raises:
            ValidationError: Invalid payload or explicit contact
            DateError: Invalid shipment or position dates
            NotFoundError: Project or equipment not found/deleted
            AvailabilityError: Equipment is unavailable for a position
        """
        log = logger.bind(project_id=project_id, bookings_count=len(bookings))

        raw_bookings = [
            item.model_dump() if hasattr(item, 'model_dump') else item
            for item in bookings
        ]
        if not raw_bookings:
            raise ValidationError(
                'Shipment must contain at least one position',
                details={'project_id': project_id},
            )
        if (start_date is None) != (end_date is None):
            raise DateError(
                'Shipment start_date and end_date must be provided together',
                details={
                    'start_date': start_date.isoformat() if start_date else None,
                    'end_date': end_date.isoformat() if end_date else None,
                },
            )
        if name is not None:
            name = str(name).strip()
            if not name:
                raise ValidationError(
                    'Shipment name cannot be empty',
                    details={'project_id': project_id},
                )

        requested_period: Optional[tuple[datetime, datetime]] = None
        if start_date is not None and end_date is not None:
            requested_start, requested_end = normalize_project_period(
                ensure_timezone_aware(start_date),
                ensure_timezone_aware(end_date),
            )
            requested_start = ensure_timezone_aware(requested_start)
            requested_end = ensure_timezone_aware(requested_end)
            if requested_start >= requested_end:
                raise DateError(
                    'Shipment end date must be after start date',
                    start_date=requested_start,
                    end_date=requested_end,
                )
            requested_period = (requested_start, requested_end)

        normalized_bookings = [
            BookingOperations._validate_booking_item(index, booking_data)
            for index, booking_data in enumerate(raw_bookings)
        ]

        try:
            project = await self.project_repository.get_by_id_for_update(project_id)
            if project is None or project.deleted_at is not None:
                raise NotFoundError(
                    f'Project with ID {project_id} not found',
                    details={'project_id': project_id},
                )

            if contact_client_id is None:
                resolved_contact_id = project.client_id
            else:
                contact_client = await self.client_repository.get(contact_client_id)
                if contact_client is None:
                    raise ValidationError(
                        f'Contact client with ID {contact_client_id} not found',
                        details={
                            'contact_client_id': contact_client_id,
                            'project_id': project_id,
                        },
                    )
                resolved_contact_id = contact_client_id

            if requested_period is not None:
                shipment_start, shipment_end = requested_period
            elif project.start_date is not None and project.end_date is not None:
                shipment_start = ensure_timezone_aware(project.start_date)
                shipment_end = ensure_timezone_aware(project.end_date)
            else:
                shipment_start = min(item['start_date'] for item in normalized_bookings)
                shipment_end = max(item['end_date'] for item in normalized_bookings)

            number = await self.repository.get_next_number(project_id)
            shipment_name = name if name is not None else f'Отгрузка №{number}'
            shipment = Shipment(
                project_id=project.id,
                number=number,
                name=shipment_name,
                contact_client_id=resolved_contact_id,
                start_date=shipment_start,
                end_date=shipment_end,
                status=status_for_period(shipment_start, shipment_end),
                description=description,
                notes=notes,
            )
            await self.repository.create(shipment)

            # Lock every candidate equipment row in ascending id order (AD-7)
            # before creating positions.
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

            await self.db_session.commit()
            await self.db_session.refresh(shipment, ['contact_client'])
            log.info(
                'Shipment created (ID: {}, project ID: {}, number: {})',
                shipment.id,
                project.id,
                number,
            )
            return shipment
        except BusinessError:
            await self.db_session.rollback()
            raise
        except Exception as e:
            await self.db_session.rollback()
            log.error('Failed to create shipment: {}', str(e))
            raise

    async def delete_shipment(self, project_id: int, shipment_id: int) -> bool:
        """Soft delete a shipment and its live positions atomically.

        Locks follow AD-7 (project -> shipment -> bookings ascending). The
        shipment and positions with ``deleted_at IS NULL`` get a new server
        timestamp; earlier ``deleted_at`` values and ``removed_from_shipment_at``
        are left unchanged. The project and other shipments are not touched.
        Repeated deletion of an already deleted shipment is an idempotent
        success without writes.

        Args:
            project_id: Project ID
            shipment_id: Shipment ID belonging to the project

        Returns:
            True on deletion or repeated deletion

        Raises:
            ValidationError: Invalid IDs
            NotFoundError: Project or shipment is missing, deleted or foreign
        """
        log = logger.bind(project_id=project_id, shipment_id=shipment_id)
        if project_id <= 0:
            raise ValidationError(
                'Project ID must be positive', details={'project_id': project_id}
            )
        if shipment_id <= 0:
            raise ValidationError(
                'Shipment ID must be positive', details={'shipment_id': shipment_id}
            )

        try:
            project = await lock_project_row(self.db_session, project_id)
            if project is None or project.deleted_at is not None:
                raise NotFoundError(
                    f'Project with ID {project_id} not found',
                    details={'project_id': project_id},
                )
            shipment = await lock_shipment_row(self.db_session, shipment_id)
            if shipment is None or shipment.project_id != project_id:
                raise NotFoundError(
                    f'Shipment with ID {shipment_id} not found',
                    details={'project_id': project_id, 'shipment_id': shipment_id},
                )
            if shipment.deleted_at is not None:
                log.info('Shipment {} is already deleted (idempotent)', shipment_id)
                await self.db_session.commit()
                return True

            # AD-7: positions are locked after the shipment, ascending by ID.
            await self.booking_repository.get_positions_for_shipment_for_update(
                shipment.id
            )
            await self.repository.soft_delete_shipment(shipment.id)
            positions_count = await self.booking_repository.soft_delete_for_shipment(
                shipment.id
            )
            await self.db_session.commit()
            log.info(
                'Shipment deleted (ID: {}, positions: {})',
                shipment_id,
                positions_count,
            )
            return True
        except BusinessError:
            await self.db_session.rollback()
            raise
        except Exception as e:
            await self.db_session.rollback()
            log.error('Failed to delete shipment: {}', str(e))
            raise

    async def update_shipment(
        self,
        project_id: int,
        shipment_id: int,
        name: Any = UNSET,
        description: Any = UNSET,
        notes: Any = UNSET,
        contact_client_id: Any = UNSET,
        status: Any = UNSET,
        start_date: Any = UNSET,
        end_date: Any = UNSET,
    ) -> Tuple[Shipment, List[Dict[str, Any]]]:
        """Update shipment fields, period and contact in one transaction.

        The project row is locked first, then the shipment row and its
        positions (AD-7). Contact change updates the shipment and every live
        position of this shipment via a set-based UPDATE (including returned
        and completed positions with ``deleted_at`` set). Status is derived
        automatically from the period and positions; a COMPLETED shipment is
        terminal on PATCH (field or period edits never downgrade it, while
        AD-15 still rejects period changes of COMPLETED/CANCELLED shipments,
        including second-level differences). Other non-cancelled statuses are
        recalculated on PATCH. The only manual status transition is CANCELLED
        from BOOKED/ACTIVE/OVERDUE, which applies the booking cascade;
        COMPLETED cannot be cancelled, repeating CANCELLED is an idempotent
        no-op, and other manual statuses are rejected.

        ``start_date``/``end_date`` are accepted only as a non-null pair. A
        pair equal to the current period is a no-op. A changed period is
        applied to unreturned, non-removed, non-deleted positions whose both
        dates matched the previous shipment period at minute precision UTC.
        Positions whose equipment is unavailable for the new period keep their
        dates and are returned as date conflicts with a stable
        ``equipment_unavailable`` reason code. One commit or rollback ends the
        operation.
        """
        log = logger.bind(project_id=project_id, shipment_id=shipment_id)
        date_conflicts: List[Dict[str, Any]] = []
        requested_period: Optional[Tuple[datetime, datetime]] = None
        period_changed = False
        if start_date is not UNSET or end_date is not UNSET:
            if (
                start_date is UNSET
                or end_date is UNSET
                or start_date is None
                or end_date is None
                or not isinstance(start_date, datetime)
                or not isinstance(end_date, datetime)
            ):
                raise DateError(
                    'Shipment start_date and end_date must be provided together',
                    details={
                        'start_date': (
                            start_date.isoformat()
                            if isinstance(start_date, datetime)
                            else start_date
                        ),
                        'end_date': (
                            end_date.isoformat()
                            if isinstance(end_date, datetime)
                            else end_date
                        ),
                    },
                )
            new_start, new_end = normalize_project_period(
                ensure_timezone_aware(start_date),
                ensure_timezone_aware(end_date),
            )
            new_start = ensure_timezone_aware(new_start)
            new_end = ensure_timezone_aware(new_end)
            if new_start >= new_end:
                raise DateError(
                    'Shipment end date must be after start date',
                    start_date=new_start,
                    end_date=new_end,
                )
            duration = new_end - new_start
            if duration < MIN_BOOKING_DURATION:
                min_hours = MIN_BOOKING_DURATION.total_seconds() / 3600
                raise DurationError(
                    'Shipment period duration must be at least '
                    f'{min_hours:.0f} hour(s)',
                    details={
                        'min_hours': min_hours,
                        'actual_hours': duration.total_seconds() / 3600,
                    },
                )
            if duration > MAX_BOOKING_DURATION:
                raise DurationError(
                    'Shipment period duration cannot exceed '
                    f'{MAX_BOOKING_DURATION.days} days',
                    max_days=MAX_BOOKING_DURATION.days,
                    actual_days=duration.days,
                )
            requested_period = (new_start, new_end)
        try:
            project = await self.project_repository.get_by_id_for_update(project_id)
            if project is None or project.deleted_at is not None:
                raise NotFoundError(
                    f'Project with ID {project_id} not found',
                    details={'project_id': project_id},
                )
            shipment = await self.repository.get_by_project_and_id_for_update(
                project_id, shipment_id
            )
            if shipment is None:
                raise NotFoundError(
                    f'Shipment with ID {shipment_id} not found',
                    details={'project_id': project_id, 'shipment_id': shipment_id},
                )

            # AD-7: every position of the shipment is locked after the
            # shipment itself, before any period, contact or status write.
            positions = await lock_bookings_for_shipment(self.db_session, shipment.id)

            if requested_period is not None:
                previous_start = shipment.start_date
                previous_end = shipment.end_date
                new_start, new_end = requested_period
                period_changed = new_start != previous_start or new_end != previous_end
                if period_changed:
                    # AD-15: dates of COMPLETED/CANCELLED shipments are frozen.
                    # Exact comparison closes the seconds-only bypass and an
                    # identical period is a pure no-op below.
                    BookingService.ensure_shipment_writable(shipment)
                    candidates = [
                        booking
                        for booking in positions
                        if booking.deleted_at is None
                        and booking.removed_from_shipment_at is None
                        and booking.actual_return_date is None
                        and booking.booking_status
                        not in (BookingStatus.COMPLETED, BookingStatus.CANCELLED)
                        and same_minute_utc(booking.start_date, previous_start)
                        and same_minute_utc(booking.end_date, previous_end)
                    ]
                    # Lock equipment of all period candidates before checking
                    # availability, so concurrent period updates of two
                    # shipments sharing equipment serialize on equipment rows.
                    await lock_equipment_rows(
                        self.db_session,
                        [booking.equipment_id for booking in candidates],
                    )
                    for booking in candidates:
                        available = await self.equipment_repository.check_availability(
                            booking.equipment_id,
                            new_start,
                            new_end,
                            exclude_booking_id=booking.id,
                        )
                        if not available:
                            date_conflicts.append(
                                {
                                    'booking_id': booking.id,
                                    'equipment_id': booking.equipment_id,
                                    'current_start_date': booking.start_date,
                                    'current_end_date': booking.end_date,
                                    'requested_start_date': new_start,
                                    'requested_end_date': new_end,
                                    'reason': CONFLICT_REASON_EQUIPMENT_UNAVAILABLE,
                                }
                            )
                            continue
                        await self.booking_repository.update_period_for_booking(
                            booking.id, new_start, new_end
                        )
                    shipment.start_date = new_start
                    shipment.end_date = new_end
                    if date_conflicts:
                        log.warning(
                            'Shipment period updated with {} date conflict(s)',
                            len(date_conflicts),
                        )

            if name is not UNSET:
                if name is None:
                    raise ValidationError(
                        'Shipment name cannot be empty',
                        details={
                            'project_id': project_id,
                            'shipment_id': shipment_id,
                        },
                    )
                trimmed_name = str(name).strip()
                if not trimmed_name:
                    raise ValidationError(
                        'Shipment name cannot be empty',
                        details={
                            'project_id': project_id,
                            'shipment_id': shipment_id,
                        },
                    )
                shipment.name = trimmed_name
            if description is not UNSET:
                shipment.description = description
            if notes is not UNSET:
                shipment.notes = notes

            if contact_client_id is not UNSET:
                if contact_client_id is None:
                    raise ValidationError(
                        'Contact client cannot be empty',
                        details={
                            'project_id': project_id,
                            'shipment_id': shipment_id,
                        },
                    )
                contact_client = await self.client_repository.get(contact_client_id)
                if contact_client is None:
                    raise ValidationError(
                        f'Contact client with ID {contact_client_id} not found',
                        details={
                            'contact_client_id': contact_client_id,
                            'project_id': project_id,
                            'shipment_id': shipment_id,
                        },
                    )
                shipment.contact_client_id = contact_client_id
                await self.booking_repository.update_contact_for_shipment(
                    shipment_id, contact_client_id
                )

            manual_cancelled = False
            if status is not UNSET:
                if status is None:
                    raise ValidationError(
                        'Shipment status cannot be empty',
                        details={
                            'project_id': project_id,
                            'shipment_id': shipment_id,
                        },
                    )
                new_status = status
                if not isinstance(new_status, ShipmentStatus):
                    try:
                        new_status = ShipmentStatus(new_status)
                    except ValueError:
                        raise ValidationError(
                            f'Invalid shipment status: {status}',
                            details={
                                'project_id': project_id,
                                'shipment_id': shipment_id,
                            },
                        )
                if new_status != ShipmentStatus.CANCELLED:
                    raise ValidationError(
                        'Shipment status is managed automatically; '
                        'only CANCELLED can be set manually',
                        details={
                            'project_id': project_id,
                            'shipment_id': shipment_id,
                            'requested_status': new_status.value,
                        },
                    )
                if shipment.status == ShipmentStatus.COMPLETED:
                    raise ValidationError(
                        'Shipment in status COMPLETED cannot be cancelled',
                        details={
                            'project_id': project_id,
                            'shipment_id': shipment_id,
                            'current_status': shipment.status.value,
                            'requested_status': new_status.value,
                        },
                    )
                if shipment.status != ShipmentStatus.CANCELLED:
                    shipment.status = ShipmentStatus.CANCELLED
                    await self.booking_repository.apply_completion_cascade(shipment_id)
                    manual_cancelled = True

            if (
                not manual_cancelled
                and shipment.status != ShipmentStatus.CANCELLED
                and shipment.status != ShipmentStatus.COMPLETED
            ):
                await recalculate_shipment_status(self.db_session, shipment)

            await self.db_session.flush()
            if contact_client_id is not UNSET:
                await self.db_session.refresh(shipment, ['contact_client'])
            await self.db_session.commit()
            refreshed = await self.repository.get_by_project_and_id(
                project_id, shipment_id
            )
            log.info(
                'Shipment updated (ID: {}, project ID: {})', shipment_id, project_id
            )
            return refreshed or shipment, date_conflicts
        except BusinessError:
            await self.db_session.rollback()
            raise
        except Exception as e:
            await self.db_session.rollback()
            log.error('Failed to update shipment: {}', str(e))
            raise
