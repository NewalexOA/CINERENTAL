"""Concurrency tests for the project completion guard (AD-7).

``update_project`` must lock the project row before checking unfinished
shipments, so a concurrent shipment creation that takes the same project lock
serializes with the completion check.
"""

import asyncio
from contextlib import suppress
from datetime import datetime, timedelta, timezone
from typing import AsyncGenerator, Callable, Optional

import pytest
from httpx import AsyncClient, Response
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from backend.core.database import get_db
from backend.exceptions.messages import ProjectErrorMessages
from backend.main import app
from backend.models import Client, Project, ProjectStatus, Shipment, ShipmentStatus

LOCK_WAITERS = text(
    'SELECT count(*) FROM pg_locks '
    "WHERE NOT granted AND locktype = 'transactionid' "
    'AND transactionid = :locker_xid'
)


def requests_override(
    sessions: async_sessionmaker[AsyncSession],
) -> Callable[[], AsyncGenerator[AsyncSession, None]]:
    """Yield one independent session per request."""

    async def override() -> AsyncGenerator[AsyncSession, None]:
        async with sessions() as session:
            yield session

    return override


async def wait_for_lock_waiter(
    session: AsyncSession, locker_xid: int, timeout: float = 10.0
) -> None:
    """Wait until a backend blocks on the locker transaction's row lock."""
    deadline = asyncio.get_running_loop().time() + timeout
    while True:
        waiters = await session.scalar(LOCK_WAITERS, {'locker_xid': locker_xid})
        if waiters:
            return
        if asyncio.get_running_loop().time() >= deadline:
            raise AssertionError('no backend ever waited for the locked project row')
        await asyncio.sleep(0.02)


@pytest.mark.asyncio
async def test_completion_waits_for_project_lock_and_sees_concurrent_shipment(
    async_client: AsyncClient,
    db_session: AsyncSession,
    engine: AsyncEngine,
    test_client: Client,
) -> None:
    """A shipment committed while PATCH waits on the project lock blocks COMPLETED."""
    start_date = datetime.now(timezone.utc) + timedelta(days=1)
    project = Project(
        name='Проект гонки завершения',
        client_id=test_client.id,
        start_date=start_date,
        end_date=start_date + timedelta(days=7),
        status=ProjectStatus.ACTIVE,
    )
    db_session.add(project)
    await db_session.commit()
    await db_session.refresh(project)

    sessions = async_sessionmaker(engine, expire_on_commit=False, autoflush=False)
    previous_override = app.dependency_overrides.get(get_db)
    app.dependency_overrides[get_db] = requests_override(sessions)
    locker = sessions()
    patch_task: Optional[asyncio.Task[Response]] = None
    try:
        try:
            await locker.execute(
                select(Project.id).where(Project.id == project.id).with_for_update()
            )
            locker_xid = await locker.scalar(text('SELECT txid_current()'))
            locker.add(
                Shipment(
                    project_id=project.id,
                    number=1,
                    name='Отгрузка №1',
                    contact_client_id=test_client.id,
                    start_date=start_date,
                    end_date=start_date + timedelta(days=3),
                    status=ShipmentStatus.BOOKED,
                )
            )
            await locker.flush()

            patch_task = asyncio.create_task(
                async_client.patch(
                    f'/api/v1/projects/{project.id}',
                    json={'status': 'COMPLETED'},
                )
            )

            await wait_for_lock_waiter(db_session, locker_xid)
            await locker.commit()
            response = await asyncio.wait_for(patch_task, timeout=15)
        finally:
            if patch_task is not None and not patch_task.done():
                patch_task.cancel()
                with suppress(asyncio.CancelledError):
                    await patch_task
            if locker.in_transaction():
                await locker.rollback()
            await locker.close()
    finally:
        if previous_override is not None:
            app.dependency_overrides[get_db] = previous_override
        else:
            app.dependency_overrides.pop(get_db, None)

    assert response.status_code == 400, response.text
    assert response.json()['detail'] == ProjectErrorMessages.PROJECT_COMPLETION_BLOCKED

    async with sessions() as check:
        stored_status = await check.scalar(
            select(Project.status).where(Project.id == project.id)
        )
        shipment_count = await check.scalar(
            text(
                'SELECT count(*) FROM shipments '
                'WHERE project_id = :project_id AND deleted_at IS NULL'
            ),
            {'project_id': project.id},
        )
    assert stored_status == ProjectStatus.ACTIVE
    assert shipment_count == 1
