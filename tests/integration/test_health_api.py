"""Integration tests for the health endpoint."""

import tomllib
from pathlib import Path
from typing import Any, AsyncGenerator, Callable, Coroutine, cast

import pytest
import pytest_asyncio
from alembic.config import Config
from alembic.script import ScriptDirectory
from httpx import AsyncClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from backend.core.config import settings
from backend.core.database import get_db
from backend.main import app as main_app


def _get_alembic_head() -> str:
    """Return the current Alembic head computed from the project config."""
    config = Config('alembic.ini')
    head = ScriptDirectory.from_config(config).get_current_head()
    assert head is not None
    return cast(str, head)


@pytest.mark.asyncio
async def test_health_reports_project_version(async_client: AsyncClient) -> None:
    """The health response carries the version declared in pyproject.toml."""
    response = await async_client.get('/api/v1/health')

    assert response.status_code == 200
    pyproject = Path(__file__).resolve().parents[2] / 'pyproject.toml'
    with pyproject.open('rb') as handle:
        expected = tomllib.load(handle)['tool']['poetry']['version']
    assert settings.PROJECT_VERSION == expected
    assert response.json() == {
        'status': 'Service is running',
        'version': expected,
    }


@pytest_asyncio.fixture
async def alembic_version_manager(
    db_session: AsyncSession,
) -> AsyncGenerator[
    tuple[
        Callable[..., Coroutine[Any, Any, None]],
        Callable[[], Coroutine[Any, Any, None]],
    ],
    None,
]:
    """Create and drop the alembic_version table explicitly."""

    async def drop() -> None:
        await db_session.rollback()
        await db_session.execute(text('DROP TABLE IF EXISTS alembic_version'))
        await db_session.commit()

    async def create(*revisions: str) -> None:
        await drop()
        await db_session.execute(
            text(
                'CREATE TABLE alembic_version ('
                'version_num VARCHAR(32) NOT NULL PRIMARY KEY)'
            )
        )
        for revision in revisions:
            await db_session.execute(
                text('INSERT INTO alembic_version (version_num) VALUES (:revision)'),
                {'revision': revision},
            )
        await db_session.commit()

    await drop()
    try:
        yield create, drop
    finally:
        await drop()


@pytest.mark.asyncio
async def test_health_ready_reports_matching_revision(
    async_client: AsyncClient,
    alembic_version_manager: tuple[Callable[..., Any], Callable[..., Any]],
) -> None:
    """Ready returns 200 when alembic_version matches the Alembic head."""
    expected_head = _get_alembic_head()
    create, _ = alembic_version_manager
    await create(expected_head)

    response = await async_client.get('/api/v1/health/ready')

    assert response.status_code == 200
    assert response.json() == {
        'status': 'ok',
        'schema_revision': expected_head,
        'expected_revision': expected_head,
    }


@pytest.mark.asyncio
async def test_health_ready_reports_revision_mismatch(
    async_client: AsyncClient,
    alembic_version_manager: tuple[Callable[..., Any], Callable[..., Any]],
) -> None:
    """Ready returns 503 with schema_mismatch when revisions differ."""
    expected_head = _get_alembic_head()
    create, _ = alembic_version_manager
    await create('000000000000')

    response = await async_client.get('/api/v1/health/ready')

    assert response.status_code == 503
    assert response.json() == {
        'status': 'error',
        'reason': 'schema_mismatch',
        'schema_revision': '000000000000',
        'expected_revision': expected_head,
    }


@pytest.mark.asyncio
async def test_health_ready_reports_missing_table(
    async_client: AsyncClient,
    db_session: AsyncSession,
    alembic_version_manager: tuple[Callable[..., Any], Callable[..., Any]],
) -> None:
    """Ready returns 503 schema_unavailable when alembic_version is absent."""
    expected_head = _get_alembic_head()
    _, drop = alembic_version_manager
    await drop()

    response = await async_client.get('/api/v1/health/ready')

    assert response.status_code == 503
    assert response.json() == {
        'status': 'error',
        'reason': 'schema_unavailable',
        'schema_revision': None,
        'expected_revision': expected_head,
    }
    result = await db_session.execute(
        text("SELECT to_regclass('public.alembic_version')")
    )
    assert result.scalar() is None


@pytest.mark.asyncio
async def test_health_ready_reports_empty_table(
    async_client: AsyncClient,
    alembic_version_manager: tuple[Callable[..., Any], Callable[..., Any]],
) -> None:
    """Ready returns 503 schema_unavailable when alembic_version is empty."""
    expected_head = _get_alembic_head()
    create, _ = alembic_version_manager
    await create()

    response = await async_client.get('/api/v1/health/ready')

    assert response.status_code == 503
    assert response.json() == {
        'status': 'error',
        'reason': 'schema_unavailable',
        'schema_revision': None,
        'expected_revision': expected_head,
    }


@pytest.mark.asyncio
async def test_health_ready_reports_multiple_rows(
    async_client: AsyncClient,
    alembic_version_manager: tuple[Callable[..., Any], Callable[..., Any]],
) -> None:
    """Ready returns 503 schema_unavailable for more than one version row."""
    expected_head = _get_alembic_head()
    create, _ = alembic_version_manager
    await create('000000000000', expected_head)

    response = await async_client.get('/api/v1/health/ready')

    assert response.status_code == 503
    assert response.json() == {
        'status': 'error',
        'reason': 'schema_unavailable',
        'schema_revision': None,
        'expected_revision': expected_head,
    }


@pytest.mark.asyncio
async def test_health_ready_reports_unavailable_expected_head(
    async_client: AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Ready returns 503 schema_unavailable when the Alembic head is unreadable."""

    def raising_config(*args: Any, **kwargs: Any) -> Any:
        raise RuntimeError('alembic configuration is unavailable')

    monkeypatch.setattr('backend.api.v1.endpoints.health.Config', raising_config)

    response = await async_client.get('/api/v1/health/ready')

    assert response.status_code == 503
    assert response.json() == {
        'status': 'error',
        'reason': 'schema_unavailable',
        'schema_revision': None,
        'expected_revision': None,
    }


class _FailingSession:
    """Stand-in session whose query always fails."""

    def __init__(self, *, rollback_raises: bool = False) -> None:
        self.rollback_called = False
        self._rollback_raises = rollback_raises

    async def execute(self, *args: Any, **kwargs: Any) -> Any:
        raise RuntimeError('database is unavailable')

    async def rollback(self) -> None:
        self.rollback_called = True
        if self._rollback_raises:
            raise RuntimeError('rollback failed')


@pytest.mark.asyncio
async def test_health_ready_reports_database_error(
    async_client: AsyncClient,
) -> None:
    """Ready returns 503 schema_unavailable when the DB query raises."""
    expected_head = _get_alembic_head()
    failing_session = _FailingSession()

    async def failing_get_db() -> AsyncGenerator[_FailingSession, None]:
        yield failing_session

    main_app.dependency_overrides[get_db] = failing_get_db
    try:
        response = await async_client.get('/api/v1/health/ready')
    finally:
        main_app.dependency_overrides.clear()

    assert failing_session.rollback_called is True
    assert response.status_code == 503
    assert response.json() == {
        'status': 'error',
        'reason': 'schema_unavailable',
        'schema_revision': None,
        'expected_revision': expected_head,
    }


@pytest.mark.asyncio
async def test_health_ready_handles_rollback_failure(
    async_client: AsyncClient,
) -> None:
    """Ready still returns 503 when rollback after a query error also fails."""
    expected_head = _get_alembic_head()
    failing_session = _FailingSession(rollback_raises=True)

    async def failing_get_db() -> AsyncGenerator[_FailingSession, None]:
        yield failing_session

    main_app.dependency_overrides[get_db] = failing_get_db
    try:
        response = await async_client.get('/api/v1/health/ready')
    finally:
        main_app.dependency_overrides.clear()

    assert failing_session.rollback_called is True
    assert response.status_code == 503
    assert response.json() == {
        'status': 'error',
        'reason': 'schema_unavailable',
        'schema_revision': None,
        'expected_revision': expected_head,
    }
