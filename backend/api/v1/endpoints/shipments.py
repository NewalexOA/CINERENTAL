"""Shipment API routes nested under a project.

Endpoints for listing, creating, viewing, updating and printing project
shipments and their positions.
"""

from datetime import datetime, timezone
from typing import Annotated, Any, Dict, List, Optional
from urllib.parse import quote

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from fastapi.responses import HTMLResponse
from fastapi_pagination import Page, Params
from fastapi_pagination.ext.sqlalchemy import apaginate
from loguru import logger
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import joinedload

from backend.api.v1.decorators import typed_delete, typed_get, typed_patch, typed_post
from backend.core.database import get_db
from backend.core.templates import templates
from backend.core.timezone_utils import same_minute_utc
from backend.exceptions import (
    AvailabilityError,
    BusinessError,
    ConflictError,
    NotFoundError,
    StateError,
)
from backend.models import Booking
from backend.schemas import (
    ClientInfo,
    DateFilterType,
    ProjectAcceptanceApply,
    ShipmentBookingResponse,
    ShipmentCreate,
    ShipmentResponse,
    ShipmentUpdate,
    ShipmentWithBookings,
)
from backend.services import CategoryService, ShipmentService

shipments_router: APIRouter = APIRouter()


def _domain_status_code(exc: BusinessError) -> int:
    """Map a domain exception to an HTTP status per AD-8."""
    if isinstance(exc, NotFoundError):
        return status.HTTP_404_NOT_FOUND
    if isinstance(exc, (AvailabilityError, ConflictError, StateError)):
        return status.HTTP_409_CONFLICT
    return status.HTTP_400_BAD_REQUEST


def _domain_error(exc: BusinessError) -> HTTPException:
    """Build a JSON HTTP error with an ASCII-safe details header."""
    code = _domain_status_code(exc)
    details = str(getattr(exc, 'details', {}))
    headers = {'X-Error-Details': quote(details, safe='')} if details else None
    return HTTPException(
        status_code=code,
        detail=str(exc),
        headers=headers,
    )


@typed_get(
    shipments_router,
    '',
    response_model=List[ShipmentResponse],
    summary='List project shipments',
)
@typed_get(
    shipments_router,
    '/',
    response_model=List[ShipmentResponse],
    summary='List project shipments',
)
async def list_shipments(
    project_id: int,
    db: Annotated[AsyncSession, Depends(get_db)],
) -> List[ShipmentResponse]:
    """Return non-deleted shipments of the project ordered by number."""
    service = ShipmentService(db)
    try:
        shipments = await service.list_shipments(project_id)
        responses = []
        for shipment in shipments:
            shipment_dict = await service.shipment_to_dict(shipment)
            responses.append(ShipmentResponse.model_validate(shipment_dict))
        return responses
    except BusinessError as e:
        raise _domain_error(e)


@typed_post(
    shipments_router,
    '',
    response_model=ShipmentWithBookings,
    status_code=status.HTTP_201_CREATED,
    summary='Create shipment',
)
@typed_post(
    shipments_router,
    '/',
    response_model=ShipmentWithBookings,
    status_code=status.HTTP_201_CREATED,
    summary='Create shipment',
)
async def create_shipment(
    project_id: int,
    payload: ShipmentCreate,
    db: Annotated[AsyncSession, Depends(get_db)],
) -> ShipmentWithBookings:
    """Create a shipment with at least one position atomically."""
    log = logger.bind(
        project_id=project_id,
        bookings_count=len(payload.bookings),
    )
    service = ShipmentService(db)
    try:
        bookings = [booking.model_dump() for booking in payload.bookings]
        shipment = await service.create_shipment(
            project_id=project_id,
            bookings=bookings,
            name=payload.name,
            contact_client_id=payload.contact_client_id,
            start_date=payload.start_date,
            end_date=payload.end_date,
            description=payload.description,
            notes=payload.notes,
        )
        detail = await service.get_shipment_detail(project_id, shipment.id)
        log.info('Shipment created (ID: {})', shipment.id)
        return ShipmentWithBookings.model_validate(detail)
    except BusinessError as e:
        log.error('Error creating shipment: {}', str(e))
        raise _domain_error(e)
    except Exception as e:
        log.error('Unexpected error creating shipment: {}', str(e))
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f'Failed to create shipment: {e}',
        )


@typed_get(
    shipments_router,
    '/{shipment_id}',
    response_model=ShipmentWithBookings,
    summary='Get shipment by ID',
)
async def get_shipment(
    project_id: int,
    shipment_id: int,
    db: Annotated[AsyncSession, Depends(get_db)],
) -> ShipmentWithBookings:
    """Return shipment details with its positions."""
    service = ShipmentService(db)
    try:
        detail = await service.get_shipment_detail(project_id, shipment_id)
        return ShipmentWithBookings.model_validate(detail)
    except BusinessError as e:
        raise _domain_error(e)
    except Exception as e:
        logger.error('Unexpected error getting shipment: {}', str(e))
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f'Error retrieving shipment: {e}',
        )


@typed_delete(
    shipments_router,
    '/{shipment_id}',
    response_model=bool,
    summary='Delete shipment',
)
async def delete_shipment(
    project_id: int,
    shipment_id: int,
    db: Annotated[AsyncSession, Depends(get_db)],
) -> bool:
    """Soft delete a shipment together with its live positions.

    Repeated deletion of an already deleted shipment returns 200 without
    writes; a missing or foreign shipment returns 404.
    """
    service = ShipmentService(db)
    try:
        return await service.delete_shipment(project_id, shipment_id)
    except BusinessError as e:
        raise _domain_error(e)
    except Exception:
        logger.exception('Unexpected error deleting shipment')
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail='Error deleting shipment',
        )


@typed_patch(
    shipments_router,
    '/{shipment_id}',
    response_model=ShipmentWithBookings,
    summary='Update shipment',
)
async def update_shipment(
    project_id: int,
    shipment_id: int,
    payload: ShipmentUpdate,
    db: Annotated[AsyncSession, Depends(get_db)],
) -> ShipmentWithBookings:
    """Update shipment fields, period, contact and status.

    Returns ``date_conflicts`` for positions kept at their current dates
    because equipment is unavailable for the requested period.
    """
    service = ShipmentService(db)
    try:
        update_data = payload.model_dump(exclude_unset=True)
        kwargs = {}
        for field in (
            'name',
            'description',
            'notes',
            'status',
            'contact_client_id',
            'start_date',
            'end_date',
        ):
            if field in update_data:
                kwargs[field] = update_data[field]
        _, date_conflicts = await service.update_shipment(
            project_id, shipment_id, **kwargs
        )
        detail = await service.get_shipment_detail(project_id, shipment_id)
        detail['date_conflicts'] = date_conflicts
        return ShipmentWithBookings.model_validate(detail)
    except BusinessError as e:
        raise _domain_error(e)
    except Exception as e:
        logger.error('Unexpected error updating shipment: {}', str(e))
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f'Error updating shipment: {e}',
        )


@typed_get(
    shipments_router,
    '/{shipment_id}/bookings',
    response_model=List[dict],
    summary='Get shipment bookings',
)
async def get_shipment_bookings(
    project_id: int,
    shipment_id: int,
    db: Annotated[AsyncSession, Depends(get_db)],
) -> List[dict]:
    """Return positions of the selected shipment."""
    service = ShipmentService(db)
    try:
        return await service.get_shipment_bookings(project_id, shipment_id)
    except BusinessError as e:
        raise _domain_error(e)


def _shipment_booking_response(item: Any) -> ShipmentBookingResponse:
    """Build a paginated shipment position schema from a row."""
    return ShipmentBookingResponse(
        id=item.id,
        project_id=item.project_id,
        project_name=item.project_name or '',
        shipment_id=item.shipment_id,
        shipment_name=item.shipment_name or '',
        contact_client_id=item.contact_client_id,
        contact_client_name=item.contact_client_name,
        equipment_id=item.equipment_id,
        equipment_name=item.equipment_name,
        equipment_description=item.equipment_description,
        serial_number=item.serial_number,
        barcode=item.barcode,
        category_name=item.category_name,
        category_id=item.category_id,
        start_date=item.start_date,
        end_date=item.end_date,
        actual_return_date=item.actual_return_date,
        booking_status=(
            item.booking_status.value
            if hasattr(item.booking_status, 'value')
            else str(item.booking_status)
        ),
        payment_status=(
            item.payment_status.value
            if hasattr(item.payment_status, 'value')
            else str(item.payment_status)
        ),
        quantity=item.quantity,
        has_different_dates=bool(item.has_different_dates),
    )


@typed_get(
    shipments_router,
    '/{shipment_id}/bookings/paginated',
    response_model=Page[ShipmentBookingResponse],
    summary='Get paginated shipment bookings with filtering',
)
async def get_shipment_bookings_paginated(
    project_id: int,
    shipment_id: int,
    db: Annotated[AsyncSession, Depends(get_db)],
    params: Params = Depends(),
    query: Optional[str] = Query(
        None,
        description=(
            'Search by equipment name, description, serial number, or barcode'
        ),
    ),
    category_id: Optional[int] = Query(None, description='Filter by category ID'),
    date_filter: DateFilterType = Query(
        DateFilterType.ALL,
        description='Filter by date comparison with shipment dates',
    ),
) -> Page[ShipmentBookingResponse]:
    """Return paginated positions of the selected shipment."""
    service = ShipmentService(db)
    try:
        query_obj = await service.get_shipment_bookings_paginated(
            project_id=project_id,
            shipment_id=shipment_id,
            query=query,
            category_id=category_id,
            date_filter=date_filter.value,
        )
        result: Page[ShipmentBookingResponse] = await apaginate(
            db,
            query_obj,
            params,
            transformer=lambda items: [
                _shipment_booking_response(item) for item in items
            ],
        )
        return result
    except BusinessError as e:
        raise _domain_error(e)
    except Exception as e:
        logger.error('Error getting paginated shipment bookings: {}', str(e))
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f'Error retrieving paginated shipment bookings: {e}',
        )


@typed_post(
    shipments_router,
    '/{shipment_id}/acceptance',
    response_model=ShipmentWithBookings,
    summary='Apply shipment equipment acceptance',
)
async def apply_shipment_acceptance(
    project_id: int,
    shipment_id: int,
    payload: ProjectAcceptanceApply,
    db: Annotated[AsyncSession, Depends(get_db)],
) -> ShipmentWithBookings:
    """Apply acceptance delta to positions of one shipment atomically."""
    service = ShipmentService(db)
    try:
        detail = await service.apply_acceptance(
            project_id=project_id,
            shipment_id=shipment_id,
            acceptance_date=payload.acceptance_date,
            accepted_booking_ids=payload.accepted_booking_ids,
            reverted_booking_ids=payload.reverted_booking_ids,
            accepted_booking_dates=payload.accepted_booking_dates,
        )
        return ShipmentWithBookings.model_validate(detail)
    except BusinessError as e:
        raise _domain_error(e)
    except Exception as e:
        logger.error('Unexpected error applying shipment acceptance: {}', str(e))
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f'Error applying shipment acceptance: {e}',
        )


@shipments_router.get(
    '/{shipment_id}/print',
    response_class=HTMLResponse,
    summary='Print shipment',
)
async def print_shipment(
    request: Request,
    project_id: int,
    shipment_id: int,
    db: Annotated[AsyncSession, Depends(get_db)],
) -> HTMLResponse:
    """Render the printable form for the selected shipment."""
    log = logger.bind(project_id=project_id, shipment_id=shipment_id)
    service = ShipmentService(db)
    category_service = CategoryService(db)
    try:
        project, shipment = await service.get_shipment_with_project(
            project_id, shipment_id
        )
        contact_client = await service.get_contact_client(shipment)
        client_info = ClientInfo(
            id=(
                contact_client.id
                if contact_client is not None
                else shipment.contact_client_id
            ),
            name=contact_client.name if contact_client is not None else '',
            company=(
                (contact_client.company or '') if contact_client is not None else ''
            ),
            phone=(contact_client.phone or '') if contact_client is not None else '',
        )

        rows = await db.execute(
            select(Booking)
            .where(
                Booking.shipment_id == shipment.id,
                Booking.project_id == project.id,
                Booking.removed_from_shipment_at.is_(None),
            )
            .options(joinedload(Booking.equipment))
            .order_by(Booking.id)
        )
        bookings = rows.unique().scalars().all()

        equipment_items_data: List[Dict[str, Any]] = []
        total_liability = 0.0
        show_dates_column = False

        for booking in bookings:
            equipment = booking.equipment
            if not equipment:
                log.warning('Booking ID {} has no equipment. Skipping.', booking.id)
                continue

            serial_number = getattr(equipment, 'serial_number', None) or ''
            replacement_cost = getattr(equipment, 'replacement_cost', 0) or 0.0
            quantity = getattr(booking, 'quantity', 1) or 1
            booking_liability = replacement_cost * quantity

            has_different_dates = not (
                same_minute_utc(booking.start_date, shipment.start_date)
                and same_minute_utc(booking.end_date, shipment.end_date)
            )
            if has_different_dates:
                show_dates_column = True

            original_direct_category_id = getattr(equipment, 'category_id', None)
            sort_path, printable_categories = (
                await category_service.get_print_hierarchy_and_sort_path(
                    original_direct_category_id
                )
            )
            equipment_items_data.append(
                {
                    'id': equipment.id,
                    'name': equipment.name,
                    'description': getattr(equipment, 'description', None),
                    'serial_number': serial_number,
                    'liability_amount': replacement_cost,
                    'quantity': quantity,
                    'printable_categories': [
                        category.model_dump() for category in printable_categories
                    ],
                    'start_date': booking.start_date,
                    'end_date': booking.end_date,
                    'has_different_dates': has_different_dates,
                    'sort_path': sort_path,
                }
            )
            total_liability += booking_liability

        equipment_items_data.sort(key=lambda item: item.get('name', '').lower())

        def serial_sort_key_desc(serial_value: Optional[str]) -> tuple[int, str]:
            if serial_value is None or serial_value == '':
                return (1, ' ')
            return (0, serial_value.lower())

        equipment_items_data.sort(
            key=lambda item: serial_sort_key_desc(item.get('serial_number')),
            reverse=True,
        )
        equipment_items_data.sort(key=lambda item: item.get('sort_path', []))

        project_data = {
            'id': project.id,
            'name': project.name,
            'description': project.description,
            'notes': project.notes,
            'start_date': project.start_date,
            'end_date': project.end_date,
            'client_id': project.client_id,
            'status': project.status.value if project.status else None,
        }
        shipment_data = await service.shipment_to_dict(
            shipment, project_name=project.name
        )
        print_data = {
            'project': project_data,
            'shipment': shipment_data,
            'client': client_info.model_dump(),
            'equipment': equipment_items_data,
            'total_items': len(equipment_items_data),
            'total_liability': total_liability,
            'generated_at': datetime.now(timezone.utc),
            'show_dates_column': show_dates_column,
        }
        return templates.TemplateResponse(
            request,
            'print/project.html',
            {'request': request, **print_data},
        )
    except BusinessError as e:
        log.error('Error printing shipment: {}', str(e))
        return templates.TemplateResponse(
            request,
            'print/error.html',
            {'request': request, 'error': str(e)},
            status_code=_domain_status_code(e),
        )
    except Exception as e:
        log.error('Unexpected error printing shipment: {}', str(e))
        return templates.TemplateResponse(
            request,
            'print/error.html',
            {'request': request, 'error': str(e)},
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
        )
