"""Integration tests for TAILS status, ACTIVE default and completion guard."""

from datetime import datetime, timedelta, timezone
from uuid import uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from backend.models import Client, Equipment, Project, ProjectStatus, Shipment
from backend.models.shipment import ShipmentStatus

COMPLETION_ERROR = 'Нельзя завершить проект: есть незавершённые отгрузки'


async def _make_client(db_session: AsyncSession, name: str) -> Client:
    client = Client(
        name=name,
        phone='+7 900 000-00-00',
        company=f'{name} Company',
        email=f'{uuid4().hex[:8]}@example.com',
    )
    db_session.add(client)
    await db_session.commit()
    await db_session.refresh(client)
    return client


async def _make_project(
    db_session: AsyncSession,
    client: Client,
    name: str,
    *,
    status: ProjectStatus = ProjectStatus.ACTIVE,
) -> Project:
    start_date = datetime.now(timezone.utc) + timedelta(days=1)
    project = Project(
        name=name,
        client_id=client.id,
        start_date=start_date,
        end_date=start_date + timedelta(days=7),
        status=status,
    )
    db_session.add(project)
    await db_session.commit()
    await db_session.refresh(project)
    return project


async def _make_shipment(
    db_session: AsyncSession,
    client: Client,
    project: Project,
    *,
    status: ShipmentStatus = ShipmentStatus.BOOKED,
    deleted: bool = False,
) -> Shipment:
    start_date = datetime.now(timezone.utc) + timedelta(days=1)
    shipment = Shipment(
        project_id=project.id,
        number=1,
        name='Отгрузка №1',
        contact_client_id=client.id,
        start_date=start_date,
        end_date=start_date + timedelta(days=3),
        status=status,
        deleted_at=datetime.now(timezone.utc) if deleted else None,
    )
    db_session.add(shipment)
    await db_session.commit()
    await db_session.refresh(shipment)
    return shipment


@pytest.mark.asyncio
async def test_create_project_defaults_to_active(
    async_client: AsyncClient,
    test_client: Client,
) -> None:
    """New projects are created in ACTIVE without an explicit status."""
    response = await async_client.post(
        '/api/v1/projects/',
        json={'name': 'Project defaults ACTIVE', 'client_id': test_client.id},
    )

    assert response.status_code == 201, response.text
    assert response.json()['status'] == 'ACTIVE'


@pytest.mark.asyncio
async def test_create_project_rejects_removed_draft_status(
    async_client: AsyncClient,
    test_client: Client,
) -> None:
    """The old DRAFT enum value is no longer accepted."""
    response = await async_client.post(
        '/api/v1/projects/',
        json={
            'name': 'Project with DRAFT',
            'client_id': test_client.id,
            'status': 'DRAFT',
        },
    )

    assert response.status_code == 400, response.text


@pytest.mark.asyncio
async def test_create_completed_project_with_bookings_is_rejected(
    async_client: AsyncClient,
    test_client: Client,
    test_equipment: Equipment,
) -> None:
    """Creating COMPLETED with positions would leave an unfinished shipment."""
    start_date = datetime.now(timezone.utc) + timedelta(days=1)
    end_date = start_date + timedelta(days=7)

    response = await async_client.post(
        '/api/v1/projects/',
        json={
            'name': 'Completed with bookings API',
            'client_id': test_client.id,
            'start_date': start_date.isoformat(),
            'end_date': end_date.isoformat(),
            'status': 'COMPLETED',
            'bookings': [
                {
                    'equipment_id': test_equipment.id,
                    'start_date': start_date.isoformat(),
                    'end_date': end_date.isoformat(),
                    'quantity': 1,
                }
            ],
        },
    )

    assert response.status_code == 400, response.text
    assert response.json()['detail'] == COMPLETION_ERROR


@pytest.mark.asyncio
async def test_create_completed_project_without_bookings_is_allowed(
    async_client: AsyncClient,
    test_client: Client,
) -> None:
    """An empty project may be created in COMPLETED."""
    response = await async_client.post(
        '/api/v1/projects/',
        json={
            'name': 'Completed empty API',
            'client_id': test_client.id,
            'status': 'COMPLETED',
        },
    )

    assert response.status_code == 201, response.text
    assert response.json()['status'] == 'COMPLETED'


@pytest.mark.asyncio
@pytest.mark.parametrize('method', ['put', 'patch'])
@pytest.mark.parametrize(
    'shipment_status',
    [ShipmentStatus.BOOKED, ShipmentStatus.ACTIVE, ShipmentStatus.OVERDUE],
)
async def test_completion_blocked_by_unfinished_shipment(
    async_client: AsyncClient,
    db_session: AsyncSession,
    method: str,
    shipment_status: ShipmentStatus,
) -> None:
    """BOOKED, ACTIVE and OVERDUE live shipments block completion."""
    owner = await _make_client(db_session, f'Unfinished {shipment_status.value}')
    project = await _make_project(db_session, owner, 'Проект с незавершённой отгрузкой')
    await _make_shipment(db_session, owner, project, status=shipment_status)
    project_id = project.id

    response = await getattr(async_client, method)(
        f'/api/v1/projects/{project_id}',
        json={'status': 'COMPLETED'},
    )

    assert response.status_code == 400, response.text
    assert response.json()['detail'] == COMPLETION_ERROR

    stored = await async_client.get(f'/api/v1/projects/{project_id}')
    assert stored.status_code == 200
    assert stored.json()['status'] == 'ACTIVE'


@pytest.mark.asyncio
@pytest.mark.parametrize(
    'shipment_status,deleted',
    [
        (ShipmentStatus.COMPLETED, False),
        (ShipmentStatus.CANCELLED, False),
        (ShipmentStatus.BOOKED, True),
        (ShipmentStatus.ACTIVE, True),
        (ShipmentStatus.OVERDUE, True),
    ],
)
async def test_completion_allowed_for_closed_and_deleted_shipments(
    async_client: AsyncClient,
    db_session: AsyncSession,
    shipment_status: ShipmentStatus,
    deleted: bool,
) -> None:
    """Completed/cancelled and deleted shipments do not block completion."""
    owner = await _make_client(db_session, f'Closed {shipment_status.value}')
    project = await _make_project(db_session, owner, 'Проект без блокировок')
    await _make_shipment(
        db_session,
        owner,
        project,
        status=shipment_status,
        deleted=deleted,
    )

    response = await async_client.patch(
        f'/api/v1/projects/{project.id}',
        json={'status': 'COMPLETED'},
    )

    assert response.status_code == 200, response.text
    assert response.json()['status'] == 'COMPLETED'


@pytest.mark.asyncio
async def test_resaving_completed_project_is_allowed(
    async_client: AsyncClient,
    db_session: AsyncSession,
) -> None:
    """Saving COMPLETED on an already completed project raises no false error."""
    owner = await _make_client(db_session, 'Already completed')
    project = await _make_project(
        db_session, owner, 'Уже завершённый', status=ProjectStatus.COMPLETED
    )
    await _make_shipment(db_session, owner, project, status=ShipmentStatus.ACTIVE)

    response = await async_client.patch(
        f'/api/v1/projects/{project.id}',
        json={'status': 'COMPLETED'},
    )

    assert response.status_code == 200, response.text
    assert response.json()['status'] == 'COMPLETED'


@pytest.mark.asyncio
async def test_manual_transition_to_tails_and_back(
    async_client: AsyncClient,
    db_session: AsyncSession,
) -> None:
    """TAILS is manually selectable and reversible with unfinished shipments."""
    owner = await _make_client(db_session, 'Tails manual')
    project = await _make_project(db_session, owner, 'Ручные хвосты')
    await _make_shipment(db_session, owner, project, status=ShipmentStatus.BOOKED)

    to_tails = await async_client.patch(
        f'/api/v1/projects/{project.id}',
        json={'status': 'TAILS'},
    )
    assert to_tails.status_code == 200, to_tails.text
    assert to_tails.json()['status'] == 'TAILS'

    filtered = await async_client.get(
        '/api/v1/projects/', params={'project_status': 'TAILS'}
    )
    assert filtered.status_code == 200, filtered.text
    assert any(item['id'] == project.id for item in filtered.json())

    back_to_active = await async_client.put(
        f'/api/v1/projects/{project.id}',
        json={'status': 'ACTIVE'},
    )
    assert back_to_active.status_code == 200, back_to_active.text
    assert back_to_active.json()['status'] == 'ACTIVE'
