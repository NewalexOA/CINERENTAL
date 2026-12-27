"""Integration tests for the server-rendered web routes.

These pages are rendered with Jinja2 through Starlette templating rather than
returned as JSON, so they exercise a code path no API test touches. Without
them a change to the templating call signature can break every page in the
application while the whole API suite still passes.
"""

import re
from datetime import datetime, timedelta, timezone

import pytest
from fastapi import status
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from backend.models import Client, Project, ProjectStatus, Shipment, ShipmentStatus

pytestmark = pytest.mark.asyncio

LIST_PAGES = [
    '/',
    '/equipment/',
    '/categories/',
    '/clients/',
    '/bookings/',
    '/scanner/',
    '/projects/',
    '/projects/new',
]


@pytest.mark.parametrize('path', LIST_PAGES)
async def test_page_renders(async_client: AsyncClient, path: str) -> None:
    """Test that each list page renders as HTML."""
    response = await async_client.get(path)

    assert (
        response.status_code == status.HTTP_200_OK
    ), f'{path} returned {response.status_code}'
    assert response.headers['content-type'].startswith('text/html')
    assert response.text.strip(), f'{path} rendered an empty body'


async def test_project_detail_page_renders(
    async_client: AsyncClient,
    test_project: Project,
) -> None:
    """Test that the project detail page renders with the project name."""
    response = await async_client.get(f'/projects/{test_project.id}')

    assert response.status_code == status.HTTP_200_OK
    assert response.headers['content-type'].startswith('text/html')
    assert test_project.name in response.text
    # Legacy card print button opened the removed project print route.
    assert 'printProjectBtn' not in response.text
    assert f'/projects/{test_project.id}/print' not in response.text


async def test_project_print_page_removed(
    async_client: AsyncClient,
    test_project: Project,
) -> None:
    """Old project-level printable page is removed in story 2."""
    response = await async_client.get(f'/projects/{test_project.id}/print')
    assert response.status_code == status.HTTP_404_NOT_FOUND


async def _create_legacy_project(
    db_session: AsyncSession,
    client: Client,
    *,
    project_status: ProjectStatus = ProjectStatus.ACTIVE,
    shipment_statuses: list[ShipmentStatus] | None = None,
) -> Project:
    """Create a project with the given shipment statuses for legacy pages."""
    start_date = datetime.now(timezone.utc) + timedelta(days=1)
    project = Project(
        name='Legacy status project',
        client_id=client.id,
        start_date=start_date,
        end_date=start_date + timedelta(days=7),
        status=project_status,
    )
    db_session.add(project)
    await db_session.commit()
    await db_session.refresh(project)
    for index, shipment_status in enumerate(shipment_statuses or [], start=1):
        db_session.add(
            Shipment(
                project_id=project.id,
                number=index,
                name=f'Отгрузка №{index}',
                contact_client_id=client.id,
                start_date=start_date,
                end_date=start_date + timedelta(days=3),
                status=shipment_status,
            )
        )
    if shipment_statuses:
        await db_session.commit()
    await db_session.refresh(project)
    return project


def _completed_option(html: str) -> tuple[str, str]:
    """Return the attributes and text of the COMPLETED option tag."""
    match = re.search(
        r'<option value="COMPLETED"([^>]*)>(.*?)</option>', html, re.DOTALL
    )
    assert match is not None, 'COMPLETED option not found'
    return match.group(1), match.group(2)


async def test_project_detail_legacy_badge_shows_tails_label_and_warning(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
) -> None:
    """The server-rendered project badge uses «Хвосты» and bg-warning."""
    project = await _create_legacy_project(
        db_session, test_client, project_status=ProjectStatus.TAILS
    )
    response = await async_client.get(f'/projects/{project.id}')
    assert response.status_code == status.HTTP_200_OK
    html = response.text
    match = re.search(
        r'<span id="project-status-badge" class="([^"]+)">\s*(.*?)\s*</span>',
        html,
        re.DOTALL,
    )
    assert match is not None
    assert 'bg-warning' in match.group(1).split()
    assert match.group(1).strip() == 'badge bg-warning fs-6'
    assert match.group(2).strip() == 'Хвосты'
    assert 'bg-tails' not in html


@pytest.mark.parametrize(
    'shipment_statuses,expected_disabled',
    [
        ([ShipmentStatus.BOOKED], True),
        ([ShipmentStatus.ACTIVE], True),
        ([ShipmentStatus.OVERDUE], True),
        ([ShipmentStatus.ACTIVE, ShipmentStatus.COMPLETED], True),
        ([ShipmentStatus.COMPLETED], False),
        ([ShipmentStatus.CANCELLED], False),
        ([ShipmentStatus.COMPLETED, ShipmentStatus.CANCELLED], False),
        ([], False),
    ],
    ids=[
        'booked-blocks',
        'active-blocks',
        'overdue-blocks',
        'mixed-blocks',
        'completed-allows',
        'cancelled-allows',
        'closed-shipments-allow',
        'no-shipments-allow',
    ],
)
async def test_project_detail_legacy_completed_option_blocked_by_unfinished_shipments(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
    shipment_statuses: list[ShipmentStatus],
    expected_disabled: bool,
) -> None:
    """The legacy select disables COMPLETED like the React page."""
    project = await _create_legacy_project(
        db_session, test_client, shipment_statuses=shipment_statuses
    )
    response = await async_client.get(f'/projects/{project.id}')
    assert response.status_code == status.HTTP_200_OK
    attributes, text = _completed_option(response.text)
    if expected_disabled:
        assert ' disabled' in attributes
        assert (
            'title="Нельзя завершить проект: есть незавершённые отгрузки"' in attributes
        )
        assert 'есть незавершённые отгрузки' in text
    else:
        assert 'disabled' not in attributes
        assert 'title=' not in attributes
        assert text.strip() == 'Завершен'
    for other in ('TAILS', 'ACTIVE', 'CANCELLED'):
        other_match = re.search(rf'<option value="{other}"([^>]*)>', response.text)
        assert other_match is not None
        assert 'disabled' not in other_match.group(1)


async def test_project_detail_legacy_completed_option_allows_resaving_completed_project(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_client: Client,
) -> None:
    """An already COMPLETED project with a live shipment may be saved again."""
    project = await _create_legacy_project(
        db_session,
        test_client,
        project_status=ProjectStatus.COMPLETED,
        shipment_statuses=[ShipmentStatus.ACTIVE],
    )
    response = await async_client.get(f'/projects/{project.id}')
    assert response.status_code == status.HTTP_200_OK
    attributes, text = _completed_option(response.text)
    assert 'disabled' not in attributes
    assert 'selected' in attributes
    assert text.strip() == 'Завершен'


async def test_projects_list_legacy_tails_group_uses_warning_header(
    async_client: AsyncClient,
) -> None:
    """The legacy card-view group header for «Хвосты» uses the warning tone."""
    response = await async_client.get('/projects/')
    assert response.status_code == status.HTTP_200_OK
    match = re.search(
        r'<div class="card mb-3" id="draftProjects">\s*'
        r'<div class="card-header ([^"]+)">',
        response.text,
    )
    assert match is not None
    classes = match.group(1).split()
    assert 'bg-warning' in classes
    assert 'bg-secondary' not in classes


# A missing project id is not covered: its error branch cannot render, which
# predates this change and belongs to the legacy frontend being replaced.
