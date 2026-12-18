"""Integration tests for the health endpoint."""

import tomllib
from pathlib import Path

import pytest
from httpx import AsyncClient

from backend.core.config import settings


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
