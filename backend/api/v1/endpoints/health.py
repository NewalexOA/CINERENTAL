"""Health check endpoints module."""

from typing import Any

from alembic.config import Config
from alembic.script import ScriptDirectory
from fastapi import APIRouter, Depends
from fastapi.responses import JSONResponse
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from backend.api.v1.decorators import typed_get
from backend.core.config import settings
from backend.core.database import get_db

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


def _get_expected_revision() -> str | None:
    """Compute the expected schema revision from Alembic configuration."""
    try:
        config = Config('alembic.ini')
        revision: str | None = ScriptDirectory.from_config(config).get_current_head()
        return revision
    except Exception:
        return None


@typed_get(
    health_router,
    '/ready',
    response_model=dict[str, Any],
    response_class=JSONResponse,
    response_model_exclude_none=False,
)
async def health_ready(
    session: AsyncSession = Depends(get_db),
) -> JSONResponse:
    """Readiness check comparing the database schema revision with Alembic head."""
    expected_revision = _get_expected_revision()
    if expected_revision is None:
        return JSONResponse(
            status_code=503,
            content={
                'status': 'error',
                'reason': 'schema_unavailable',
                'schema_revision': None,
                'expected_revision': None,
            },
        )

    try:
        result = await session.execute(text('SELECT version_num FROM alembic_version'))
        revisions = [row[0] for row in result.fetchall()]
    except Exception:
        try:
            await session.rollback()
        except Exception:
            pass
        return JSONResponse(
            status_code=503,
            content={
                'status': 'error',
                'reason': 'schema_unavailable',
                'schema_revision': None,
                'expected_revision': expected_revision,
            },
        )

    if len(revisions) != 1:
        return JSONResponse(
            status_code=503,
            content={
                'status': 'error',
                'reason': 'schema_unavailable',
                'schema_revision': None,
                'expected_revision': expected_revision,
            },
        )

    schema_revision = revisions[0]
    if schema_revision != expected_revision:
        return JSONResponse(
            status_code=503,
            content={
                'status': 'error',
                'reason': 'schema_mismatch',
                'schema_revision': schema_revision,
                'expected_revision': expected_revision,
            },
        )

    return JSONResponse(
        status_code=200,
        content={
            'status': 'ok',
            'schema_revision': schema_revision,
            'expected_revision': expected_revision,
        },
    )
