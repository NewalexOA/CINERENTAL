"""Health check endpoints module."""

from fastapi import APIRouter
from fastapi.responses import JSONResponse

from backend.api.v1.decorators import typed_get
from backend.core.config import settings

health_router: APIRouter = APIRouter()


@typed_get(
    health_router,
    '',
    response_model=dict[str, str],
    response_class=JSONResponse,
    response_model_exclude_none=True,
)
async def health_check() -> dict[str, str]:
    """Health check endpoint.

    Returns:
        Status message and the application version
    """
    return {'status': 'Service is running', 'version': settings.PROJECT_VERSION}
