"""Projects API routes.

This module contains API endpoints for managing projects.
"""

from datetime import datetime
from typing import Annotated, Any, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, status
from fastapi_pagination import Page, Params
from fastapi_pagination.ext.sqlalchemy import apaginate
from loguru import logger
from sqlalchemy.ext.asyncio import AsyncSession

from backend.api.v1.decorators import (
    typed_delete,
    typed_get,
    typed_patch,
    typed_post,
    typed_put,
)
from backend.core.database import get_db
from backend.exceptions import (
    AvailabilityError,
    BusinessError,
    CaptchaError,
    DateError,
    DurationError,
    NotFoundError,
    ValidationError,
)
from backend.models import ProjectPaymentStatus, ProjectStatus
from backend.schemas import (
    DateFilterType,
    ProjectAcceptanceApply,
    ProjectBookingResponse,
    ProjectCreateWithBookings,
    ProjectPaymentStatusUpdate,
    ProjectResponse,
    ProjectUpdate,
    ProjectWithBookings,
)
from backend.services import ProjectService

projects_router: APIRouter = APIRouter()


def _project_response_from_row(row: Any) -> ProjectResponse:
    """Build a project response from a paginated query row.

    Uses explicitly labelled columns for the joined client name and computed
    summary period, so no lazy ORM relationship load happens in the
    transformer.
    """
    if hasattr(row, '_mapping'):
        mapping = row._mapping
        project = row[0]
        client_name = mapping['client_name'] or ''
        summary_start = mapping['summary_start_date']
        summary_end = mapping['summary_end_date']
    else:
        project = row
        client_name = getattr(project, 'client_name', '') or ''
        summary_start = getattr(project, 'summary_start_date', None)
        summary_end = getattr(project, 'summary_end_date', None)
    return ProjectResponse(
        id=project.id,
        name=project.name,
        description=project.description,
        client_id=project.client_id,
        start_date=project.start_date,
        end_date=project.end_date,
        summary_start_date=summary_start,
        summary_end_date=summary_end,
        status=project.status,
        payment_status=project.payment_status,
        notes=project.notes,
        created_at=project.created_at,
        updated_at=project.updated_at,
        client_name=client_name,
    )


@typed_get(
    projects_router,
    '/',
    response_model=List[ProjectResponse],
    summary='Get all projects',
)
async def get_projects(
    db: Annotated[AsyncSession, Depends(get_db)],
    limit: int = 100,
    offset: int = 0,
    client_id: Optional[int] = None,
    project_status: Optional[ProjectStatus] = None,
    payment_status: Optional[ProjectPaymentStatus] = None,
    start_date: Optional[datetime] = None,
    end_date: Optional[datetime] = None,
    query: Optional[str] = None,
) -> List[ProjectResponse]:
    """Get all projects with pagination and filtering.

    Args:
        db: Database session
        limit: Maximum number of projects to return
        offset: Number of projects to skip
        client_id: Filter by project main client ID or a non-deleted shipment
            contact client ID
        project_status: Filter by project status
        payment_status: Filter by payment status
        start_date: Filter by start date
        end_date: Filter by end date
        query: Search by project name or non-deleted shipment name
            (case-insensitive, wildcard characters are literal)

    Returns:
        List of projects
    """
    log = logger.bind(
        limit=limit,
        offset=offset,
        client_id=client_id,
        status=project_status.value if project_status else None,
        payment_status=payment_status.value if payment_status else None,
        start_date=start_date,
        end_date=end_date,
        query=query,
    )

    service = ProjectService(db)
    try:
        projects, _ = await service.get_projects(
            limit=limit,
            offset=offset,
            client_id=client_id,
            status=project_status,
            payment_status=payment_status,
            start_date=start_date,
            end_date=end_date,
            query=query,
        )

        log.debug('Retrieved {} projects', len(projects))
        return [ProjectResponse.model_validate(project) for project in projects]
    except NotFoundError as e:
        log.error('Not found error: {}', str(e))
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=str(e),
            headers={'X-Error-Details': str(getattr(e, 'details', {}))},
        )
    except ValidationError as e:
        log.error('Validation error: {}', str(e))
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(e),
            headers={'X-Error-Details': str(getattr(e, 'details', {}))},
        )


@typed_get(
    projects_router,
    '/paginated',
    response_model=Page[ProjectResponse],
    summary='Get projects with pagination',
)
async def get_projects_paginated(
    db: Annotated[AsyncSession, Depends(get_db)],
    params: Params = Depends(),
    client_id: Optional[int] = None,
    project_status: Optional[ProjectStatus] = None,
    payment_status: Optional[ProjectPaymentStatus] = None,
    start_date: Optional[datetime] = None,
    end_date: Optional[datetime] = None,
    query: Optional[str] = None,
) -> Page[ProjectResponse]:
    """Get projects with pagination.

    Args:
        db: Database session
        params: Pagination parameters
        client_id: Filter by project main client ID or a non-deleted shipment
            contact client ID
        project_status: Filter by project status
        payment_status: Filter by payment status
        start_date: Filter by start date
        end_date: Filter by end date
        query: Search by project name or non-deleted shipment name
            (case-insensitive, wildcard characters are literal)

    Returns:
        Paginated list of projects
    """
    log = logger.bind(
        client_id=client_id,
        status=project_status.value if project_status else None,
        payment_status=payment_status.value if payment_status else None,
        start_date=start_date,
        end_date=end_date,
        query=query,
    )

    try:
        service = ProjectService(db)

        # Get query for pagination
        projects_query = await service.get_projects_list_query(
            client_id=client_id,
            status=project_status,
            payment_status=payment_status,
            start_date=start_date,
            end_date=end_date,
            query=query,
        )

        # Use fastapi-pagination to paginate the query with transformer
        result: Page[ProjectResponse] = await apaginate(
            db,
            projects_query,
            params,
            transformer=lambda rows: [_project_response_from_row(row) for row in rows],
        )

        log.debug('Retrieved {} projects', len(result.items))
        return result
    except NotFoundError as e:
        log.error('Not found error: {}', str(e))
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=str(e),
            headers={'X-Error-Details': str(getattr(e, 'details', {}))},
        )
    except ValidationError as e:
        log.error('Validation error: {}', str(e))
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(e),
            headers={'X-Error-Details': str(getattr(e, 'details', {}))},
        )
    except Exception as e:
        log.error('Unexpected error: {}', str(e))
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f'An unexpected error occurred: {e}',
        )


@typed_get(
    projects_router,
    '/{project_id}',
    response_model=ProjectWithBookings,
    summary='Get project by ID',
)
async def get_project(
    project_id: int,
    db: Annotated[AsyncSession, Depends(get_db)],
) -> ProjectWithBookings:
    """Get project by ID.

    Args:
        project_id: Project ID
        db: Database session

    Returns:
        Project with bookings
    """
    service = ProjectService(db)
    try:
        project_dict = await service.get_project_as_dict(project_id)

        for booking in project_dict.get('bookings', []):
            logger.debug(
                f"API response booking: {booking.get('id')} "
                f"equipment: {booking.get('equipment_name')} "
                f"serial: {booking.get('serial_number')}"
            )

        return ProjectWithBookings.model_validate(project_dict)
    except NotFoundError as e:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(e))


@typed_post(
    projects_router,
    '/',
    response_model=ProjectResponse,
    status_code=status.HTTP_201_CREATED,
    summary='Create new project',
)
async def create_project(
    project: ProjectCreateWithBookings,
    db: Annotated[AsyncSession, Depends(get_db)],
) -> ProjectResponse:
    """Create new project.

    This endpoint creates a new project. If 'bookings' data is provided,
    it will also create bookings for the project. It handles validation of input data
    and returns the created project with a 201 Created status.

    Args:
        project: Project data with optional bookings
        db: Database session

    Returns:
        Created project

    Raises:
        HTTPException: If project creation fails, client not found, or validation
        error occurs
    """
    log = logger.bind(
        project_name=project.name,
        client_id=project.client_id,
        start_date=project.start_date,
        end_date=project.end_date,
        has_bookings=hasattr(project, 'bookings') and bool(project.bookings),
    )

    service = ProjectService(db)
    try:
        log.debug('Project data: {}', project.model_dump())

        # Empty project or project with the first shipment and bookings are
        # created atomically by one service operation.
        bookings = (
            [booking.model_dump() for booking in project.bookings]
            if hasattr(project, 'bookings')
            else []
        )
        created_project = await service.create_project_with_bookings(
            name=project.name,
            client_id=project.client_id,
            start_date=project.start_date,
            end_date=project.end_date,
            description=project.description,
            notes=project.notes,
            bookings=bookings,
        )

        log.info('Project created successfully, ID: {}', created_project.id)

        client = await service.client_repository.get(
            created_project.client_id, include_deleted=True
        )
        created_bookings = getattr(created_project, 'bookings', None) or []
        summary_dates = [
            (booking.start_date, booking.end_date)
            for booking in created_bookings
            if getattr(booking, 'removed_from_shipment_at', None) is None
            and booking.start_date is not None
            and booking.end_date is not None
        ]
        summary_start = min((start for start, _ in summary_dates), default=None)
        summary_end = max((end for _, end in summary_dates), default=None)
        response_data = {
            **created_project.__dict__,
            'client_name': client.name if client is not None else '',
            'summary_start_date': summary_start,
            'summary_end_date': summary_end,
        }

        return ProjectResponse.model_validate(response_data)
    except NotFoundError as e:
        log.error('Not found error: {}', str(e))
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=str(e),
            headers={'X-Error-Details': str(getattr(e, 'details', {}))},
        )
    except AvailabilityError as e:
        log.error('Availability error: {}', str(e))
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=str(e),
            headers={'X-Error-Details': str(getattr(e, 'details', {}))},
        )
    except (ValidationError, DateError, DurationError) as e:
        log.error('Validation error: {}', str(e))
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(e),
            headers={'X-Error-Details': str(getattr(e, 'details', {}))},
        )
    except BusinessError as e:
        log.error('Business error: {}', str(e))
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=str(e),
            headers={'X-Error-Details': str(getattr(e, 'details', {}))},
        )
    except Exception as e:
        log.error('Unexpected error creating project: {}', str(e))
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f'Failed to create project: {str(e)}',
        )


@typed_put(
    projects_router,
    '/{project_id}',
    response_model=ProjectResponse,
    summary='Update project',
)
async def update_project(
    project_id: int,
    project: ProjectUpdate,
    db: Annotated[AsyncSession, Depends(get_db)],
) -> ProjectResponse:
    """Update project.

    Args:
        project_id: Project ID
        project: Project data
        db: Database session

    Returns:
        Updated project
    """
    service = ProjectService(db)
    try:
        update_data = project.model_dump(exclude_unset=True)
        updated_project = await service.update_project(
            project_id=project_id, **update_data
        )
        summary_start, summary_end = await service.get_project_summary(project_id)
        setattr(updated_project, 'summary_start_date', summary_start)
        setattr(updated_project, 'summary_end_date', summary_end)
        return ProjectResponse.model_validate(updated_project)
    except NotFoundError as e:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(e))
    except (ValidationError, DateError) as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e))


@typed_delete(
    projects_router,
    '/{project_id}',
    response_model=bool,
    summary='Delete project',
)
async def delete_project(
    project_id: int,
    db: Annotated[AsyncSession, Depends(get_db)],
) -> bool:
    """Delete project.

    Args:
        project_id: Project ID
        db: Database session

    Returns:
        True if project was deleted, False otherwise
    """
    service = ProjectService(db)
    try:
        return await service.delete_project(project_id)
    except NotFoundError as e:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(e))


@typed_post(
    projects_router,
    '/{project_id}/acceptance',
    response_model=ProjectWithBookings,
    summary='Apply project equipment acceptance',
)
async def apply_project_acceptance(
    project_id: int,
    payload: ProjectAcceptanceApply,
    db: Annotated[AsyncSession, Depends(get_db)],
) -> ProjectWithBookings:
    """Apply acceptance delta to project bookings in one transaction.

    Args:
        project_id: Project ID
        payload: Acceptance date and booking ID groups to accept/revert
        db: Database session

    Returns:
        Project with bookings and shipments
    """
    service = ProjectService(db)
    try:
        await service.apply_acceptance(
            project_id=project_id,
            acceptance_date=payload.acceptance_date,
            accepted_booking_ids=payload.accepted_booking_ids,
            reverted_booking_ids=payload.reverted_booking_ids,
            accepted_booking_dates=payload.accepted_booking_dates,
        )
        project_dict = await service.get_project_as_dict(project_id)
        return ProjectWithBookings.model_validate(project_dict)
    except NotFoundError as e:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(e))
    except ValidationError as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e))


@typed_get(
    projects_router,
    '/{project_id}/bookings',
    response_model=List[dict],
    summary='Get project bookings',
)
async def get_project_bookings(
    project_id: int,
    db: Annotated[AsyncSession, Depends(get_db)],
) -> List[dict]:
    """Get bookings for a project.

    Args:
        project_id: Project ID
        db: Database session

    Returns:
        List of bookings
    """
    service = ProjectService(db)
    try:
        bookings = await service.get_project_bookings(project_id)
        return bookings
    except NotFoundError as e:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(e))
    except ValidationError as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e))


@typed_get(
    projects_router,
    '/{project_id}/bookings/paginated',
    response_model=Page[ProjectBookingResponse],
    summary='Get paginated project bookings with filtering',
)
async def get_project_bookings_paginated(
    project_id: int,
    db: Annotated[AsyncSession, Depends(get_db)],
    params: Params = Depends(),
    query: Optional[str] = Query(
        None, description='Search by equipment name, serial number, or barcode'
    ),
    category_id: Optional[int] = Query(None, description='Filter by category ID'),
    date_filter: DateFilterType = Query(
        DateFilterType.ALL, description='Filter by date comparison with project dates'
    ),
) -> Page[ProjectBookingResponse]:
    """Get paginated project bookings with advanced filtering.

    Args:
        project_id: Project ID
        db: Database session
        params: Pagination parameters
        query: Search query for equipment name, serial number, or barcode
        category_id: Filter by category ID
        date_filter: Filter by date comparison (all/different/matching)

    Returns:
        Paginated list of project bookings

    Raises:
        HTTPException: If project not found or other error occurs
    """
    log = logger.bind(project_id=project_id)
    log.debug('Getting paginated project bookings')

    service = ProjectService(db)
    try:
        query_obj = await service.get_project_bookings_paginated(
            project_id=project_id,
            query=query,
            category_id=category_id,
            date_filter=date_filter.value,
        )

        result: Page[ProjectBookingResponse] = await apaginate(
            db,
            query_obj,
            params,
            transformer=lambda items: [
                ProjectBookingResponse(
                    id=item.id,
                    equipment_id=item.equipment_id,
                    equipment_name=item.equipment_name,
                    serial_number=item.serial_number,
                    barcode=item.barcode,
                    category_name=item.category_name,
                    category_id=item.category_id,
                    start_date=item.start_date,
                    end_date=item.end_date,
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
                for item in items
            ],
        )

        return result

    except NotFoundError as e:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(e))
    except ValidationError as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e))
    except Exception as e:
        log.error('Error getting paginated project bookings: {}', str(e))
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f'Error retrieving paginated project bookings: {str(e)}',
        )


@typed_patch(
    projects_router,
    '/{project_id}',
    response_model=ProjectWithBookings,
    summary='Partially update project',
)
async def patch_project(
    project_id: int,
    project: ProjectUpdate,
    db: Annotated[AsyncSession, Depends(get_db)],
) -> ProjectWithBookings:
    """Partially update project.

    Args:
        project_id: Project ID
        project: Project data for update
        db: Database session

    Returns:
        Updated project

    Raises:
        HTTPException: If project not found or validation fails
    """
    service = ProjectService(db)
    try:
        update_data = project.model_dump(exclude_unset=True)
        await service.update_project(project_id=project_id, **update_data)
        project_dict = await service.get_project_as_dict(project_id)
        return ProjectWithBookings.model_validate(project_dict)
    except NotFoundError as e:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=str(e),
        )
    except ValidationError as e:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(e),
        )
    except BusinessError as e:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=str(e),
        )


@typed_patch(
    projects_router,
    '/{project_id}/payment-status',
    response_model=ProjectResponse,
    summary='Update project payment status',
)
async def update_project_payment_status(
    project_id: int,
    payment_update: ProjectPaymentStatusUpdate,
    db: Annotated[AsyncSession, Depends(get_db)],
) -> ProjectResponse:
    """Update project payment status with captcha validation.

    This endpoint updates the payment status of a project. A valid captcha code
    is required for security purposes.

    Args:
        project_id: Project ID
        payment_update: Payment status update data with captcha code
        db: Database session

    Returns:
        Updated project

    Raises:
        HTTPException: 400 if captcha is invalid, 404 if project not found
    """
    log = logger.bind(
        project_id=project_id,
        payment_status=payment_update.payment_status.value,
    )

    service = ProjectService(db)
    try:
        updated_project = await service.update_payment_status(
            project_id=project_id,
            payment_status=payment_update.payment_status,
            captcha_code=payment_update.captcha_code,
        )
        summary_start, summary_end = await service.get_project_summary(project_id)
        setattr(updated_project, 'summary_start_date', summary_start)
        setattr(updated_project, 'summary_end_date', summary_end)
        log.info('Payment status updated successfully')
        return ProjectResponse.model_validate(updated_project)
    except CaptchaError as e:
        log.warning('Captcha validation failed: {}', str(e))
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(e),
            headers={'X-Error-Type': 'CAPTCHA_ERROR'},
        )
    except NotFoundError as e:
        log.error('Project not found: {}', str(e))
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=str(e),
        )
    except ValidationError as e:
        log.error('Validation error: {}', str(e))
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(e),
        )
