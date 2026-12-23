"""Formatters operations for project service.

This module contains methods for formatting and transforming project data.
"""

from datetime import datetime
from typing import List, Optional

from loguru import logger
from sqlalchemy.ext.asyncio import AsyncSession

from backend.constants.log_messages import BookingLogMessages, ProjectLogMessages
from backend.core.timezone_utils import same_minute_utc
from backend.exceptions import NotFoundError
from backend.exceptions.messages import ProjectErrorMessages
from backend.repositories import ClientRepository, ProjectRepository, ShipmentRepository
from backend.repositories.equipment import EquipmentRepository
from backend.services.category import CategoryService


class FormattersOperations:
    """Formatters operations for project service."""

    def __init__(self, db_session: AsyncSession) -> None:
        """Initialize formatters operations.

        Args:
            db_session: Database session
        """
        self.db_session = db_session
        self.repository = ProjectRepository(db_session)
        self.client_repository = ClientRepository(db_session)
        self.shipment_repository = ShipmentRepository(db_session)

    async def get_project_bookings(
        self,
        project_id: int,
        shipment_id: Optional[int] = None,
        reference_start: Optional[datetime] = None,
        reference_end: Optional[datetime] = None,
    ) -> List[dict]:
        """Get bookings for project or for one of its shipments.

        Args:
            project_id: Project ID
            shipment_id: When set, only positions of this shipment that are not
                explicitly removed are returned.
            reference_start: Period start used for ``has_different_dates``.
            reference_end: Period end used for ``has_different_dates``.

        Returns:
            List of bookings with equipment information

        Raises:
            NotFoundError: If project not found
        """
        log = logger.bind(project_id=project_id, shipment_id=shipment_id)

        # Check if project exists
        project = await self.repository.get_by_id(project_id)
        if project is None:
            log.warning(ProjectLogMessages.PROJECT_NOT_FOUND, project_id)
            raise NotFoundError(
                ProjectErrorMessages.PROJECT_NOT_FOUND.format(project_id),
                details={'project_id': project_id},
            )

        # Get project with bookings
        project_with_bookings = await self.repository.get_by_id_with_bookings(
            project_id
        )
        if not project_with_bookings or not project_with_bookings.bookings:
            log.debug('No bookings found for project')
            return []

        bookings = list(project_with_bookings.bookings)
        use_minute_comparison = shipment_id is not None
        if shipment_id is not None:
            # Shipment positions keep completed/cancelled rows (deleted_at)
            # and hide only explicitly removed positions (AD-14 in_shipment).
            bookings = [
                booking
                for booking in bookings
                if booking.shipment_id == shipment_id
                and getattr(booking, 'removed_from_shipment_at', None) is None
            ]
        else:
            # Project-level representation hides removed/deleted positions
            # and positions of deleted shipments.
            live_shipments = await self.shipment_repository.get_by_project(project_id)
            live_shipment_ids = {shipment.id for shipment in live_shipments}
            bookings = [
                booking
                for booking in bookings
                if getattr(booking, 'removed_from_shipment_at', None) is None
                and booking.deleted_at is None
                and booking.shipment_id in live_shipment_ids
            ]
        if not bookings:
            log.debug('No bookings found for shipment')
            return []

        # Format bookings with additional information
        result = []
        bookings_count = len(bookings)
        log.debug(BookingLogMessages.BOOKING_FORMATTING, bookings_count)

        # Prepare equipment repository for direct lookup
        equipment_repo = EquipmentRepository(self.db_session)

        if reference_start is None or reference_end is None:
            if shipment_id is not None:
                shipment = await self.shipment_repository.get_by_project_and_id(
                    project_id, shipment_id
                )
                if shipment is not None:
                    reference_start = shipment.start_date
                    reference_end = shipment.end_date
            else:
                reference_start = project.start_date
                reference_end = project.end_date
                # When planned dates are absent, compare positions with the
                # first shipment period (same fallback as the print endpoints).
                if reference_start is None or reference_end is None:
                    first_shipment = (
                        await self.shipment_repository.get_first_by_project(project_id)
                    )
                    if first_shipment is not None:
                        reference_start = first_shipment.start_date
                        reference_end = first_shipment.end_date

        # Ancestry paths let clients reproduce the print form ordering.
        # Resolved once per request rather than per booking.
        category_service = CategoryService(self.db_session)
        sort_path_map = await category_service.get_sort_path_map()

        for booking in bookings:
            # Get equipment information
            equipment = None
            if booking.equipment_id:
                equipment = await equipment_repo.get(booking.equipment_id)

            # Process equipment data
            equipment_data = {}
            equipment_name = 'Неизвестно'
            serial_number = None
            quantity = booking.quantity or 1
            sort_path: List[int] = []

            if equipment:
                equipment_name = equipment.name
                serial_number = equipment.serial_number
                barcode = equipment.barcode

                # Get category information
                category_name = 'Не указана'
                category_id = None

                if hasattr(equipment, 'category') and equipment.category:
                    category_name = equipment.category.name
                    category_id = equipment.category.id
                    sort_path = sort_path_map.get(category_id, [])

                # Convert Decimal to float for JSON serialization
                replacement_cost_value = 0
                if equipment.replacement_cost:
                    replacement_cost_value = equipment.replacement_cost

                equipment_data = {
                    'id': equipment.id,
                    'name': equipment.name,
                    'category_id': category_id,
                    'category': category_name,
                    'replacement_cost': replacement_cost_value,
                    'serial_number': equipment.serial_number,
                }
            else:
                barcode = None
                category_name = 'Не указана'

            # Get booking status
            booking_status = None
            if hasattr(booking, 'booking_status') and booking.booking_status:
                booking_status = booking.booking_status.value
            elif hasattr(booking, 'status') and booking.status:
                booking_status = booking.status.value
            else:
                booking_status = 'DRAFT'

            # Convert dates to ISO format for JSON serialization
            has_start = booking.start_date is not None
            has_end = booking.end_date is not None
            start_iso = booking.start_date.isoformat() if has_start else None
            end_iso = booking.end_date.isoformat() if has_end else None
            actual_return = getattr(booking, 'actual_return_date', None)
            actual_return_iso = (
                actual_return.isoformat() if actual_return is not None else None
            )

            # Get payment status
            payment_status = 'PENDING'
            if hasattr(booking, 'payment_status') and booking.payment_status:
                payment_status = booking.payment_status.value

            # Compare booking dates with the reference period (ignoring time)
            has_different_dates = False
            if (
                booking.start_date
                and booking.end_date
                and reference_start
                and reference_end
            ):
                if use_minute_comparison:
                    has_different_dates = not (
                        same_minute_utc(booking.start_date, reference_start)
                        and same_minute_utc(booking.end_date, reference_end)
                    )
                else:
                    booking_start_date = booking.start_date.date()
                    booking_end_date = booking.end_date.date()
                    reference_start_date = reference_start.date()
                    reference_end_date = reference_end.date()

                    has_different_dates = (
                        booking_start_date != reference_start_date
                        or booking_end_date != reference_end_date
                    )

            # Create booking dictionary with all required data
            booking_dict = {
                'id': booking.id,
                'project_id': booking.project_id,
                'shipment_id': booking.shipment_id,
                'contact_client_id': booking.contact_client_id,
                'start_date': start_iso,
                'end_date': end_iso,
                'actual_return_date': actual_return_iso,
                'booking_status': booking_status,
                'status': booking_status,
                'equipment': equipment_data,
                'equipment_name': equipment_name,
                'equipment_id': booking.equipment_id,
                'serial_number': serial_number,
                'barcode': barcode,
                'category_name': category_name,
                'sort_path': sort_path,
                'quantity': quantity,
                'payment_status': payment_status,
                'has_different_dates': has_different_dates,
            }
            result.append(booking_dict)

        log.debug('Returning {} formatted bookings', len(result))
        return result

    async def get_project_as_dict(self, project_id: int) -> dict:
        """Get project by ID and return as dictionary.

        Args:
            project_id: Project ID

        Returns:
            Project data as dictionary

        Raises:
            NotFoundError: If project not found
        """
        log = logger.bind(project_id=project_id)
        log.debug('Getting project as dictionary')

        # Get project with repository
        project = await self.repository.get_by_id(project_id)

        # Check if project exists
        if project is None:
            log.warning(ProjectLogMessages.PROJECT_NOT_FOUND, project_id)
            raise NotFoundError(
                ProjectErrorMessages.PROJECT_NOT_FOUND.format(project_id),
                details={'project_id': project_id},
            )

        # Get client name for response (soft-deleted client still counts for
        # responses about already applied mutations, e.g. acceptance)
        client = await self.client_repository.get(
            project.client_id, include_deleted=True
        )
        client_name = client.name if client else 'Unknown Client'

        # Prepare client object for response
        client_data = None
        if client:
            client_data = {
                'id': client.id,
                'name': client.name,
                'email': client.email if hasattr(client, 'email') else None,
                'phone': client.phone if hasattr(client, 'phone') else None,
            }

        log.debug('Found client for project: {}', client_name)

        summary_start, summary_end = await self.repository.get_summary_period(
            project_id
        )

        # Convert to dictionary with basic project data
        project_dict = {
            'id': project.id,
            'name': project.name,
            'client_id': project.client_id,
            'client_name': client_name,
            'client': client_data,  # Add client object
            'start_date': (
                project.start_date.isoformat() if project.start_date else None
            ),
            'end_date': (project.end_date.isoformat() if project.end_date else None),
            'summary_start_date': (
                summary_start.isoformat() if summary_start else None
            ),
            'summary_end_date': summary_end.isoformat() if summary_end else None,
            'status': project.status.value if project.status else None,
            'payment_status': (
                project.payment_status.value if project.payment_status else 'UNPAID'
            ),
            'description': project.description,
            'notes': project.notes,
            'created_at': (
                project.created_at.isoformat() if project.created_at else None
            ),
            'updated_at': (
                project.updated_at.isoformat() if project.updated_at else None
            ),
        }

        # Get bookings separately to avoid serialization issues
        bookings_data = await self.get_project_bookings(project_id)
        project_dict['bookings'] = bookings_data

        # Shipments of the project ordered by their fixed number
        shipments = await self.shipment_repository.get_by_project(project_id)
        project_dict['shipments'] = [
            {
                'id': shipment.id,
                'number': shipment.number,
                'name': shipment.name,
                'contact_client_id': shipment.contact_client_id,
                'contact_client_name': (
                    shipment.contact_client.name if shipment.contact_client else ''
                ),
                'start_date': (
                    shipment.start_date.isoformat() if shipment.start_date else None
                ),
                'end_date': (
                    shipment.end_date.isoformat() if shipment.end_date else None
                ),
                'status': shipment.status.value if shipment.status else None,
            }
            for shipment in shipments
        ]
        project_dict['next_shipment_number'] = (
            await self.shipment_repository.get_next_number(project_id)
        )

        log.debug(
            ProjectLogMessages.PROJECT_DICT_CONVERSION, project_id, len(bookings_data)
        )

        return project_dict
