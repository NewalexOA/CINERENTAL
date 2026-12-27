"""Tests for project status parsing in seed data."""

import pytest

from backend.models.project import ProjectStatus
from backend.scripts.seed_data import resolve_project_status


def test_resolve_project_status_maps_legacy_draft_to_tails() -> None:
    """Legacy DRAFT seed values become TAILS."""
    assert resolve_project_status('DRAFT', 'Проект') == ProjectStatus.TAILS
    assert resolve_project_status('draft', 'Проект') == ProjectStatus.TAILS
    assert resolve_project_status('TAILS', 'Проект') == ProjectStatus.TAILS
    assert resolve_project_status('ACTIVE', 'Проект') == ProjectStatus.ACTIVE


def test_resolve_project_status_rejects_unknown_and_missing_values() -> None:
    """Unknown statuses raise a clear error instead of silently becoming ACTIVE."""
    with pytest.raises(ValueError, match="Unknown project status 'OPPEN'"):
        resolve_project_status('OPPEN', 'Проект с опечаткой')
    with pytest.raises(ValueError, match='Unknown project status None'):
        resolve_project_status(None, 'Проект без статуса')
    with pytest.raises(ValueError, match='Unknown project status'):
        resolve_project_status('   ', 'Пустой статус')
