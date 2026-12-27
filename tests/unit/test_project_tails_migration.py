"""Tests for the project status DRAFT -> TAILS migration."""

import importlib.util
from pathlib import Path
from typing import Any
from uuid import uuid4

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from tests.conftest import async_test

MIGRATION_PATH = (
    Path(__file__).resolve().parents[2]
    / 'migrations'
    / 'versions'
    / '20261227_2000_a7c4e2f1b9d3_project_status_tails.py'
)


def _load_migration() -> Any:
    """Load the migration module by path."""
    spec = importlib.util.spec_from_file_location(
        'project_status_tails', MIGRATION_PATH
    )
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _prepare_schema(sync_conn: Any, schema: str) -> None:
    """Create a legacy projectstatus enum and projects slice in a schema."""
    sync_conn.execute(text(f'CREATE SCHEMA {schema}'))
    sync_conn.execute(text(f'SET LOCAL search_path TO {schema}, public'))
    sync_conn.execute(
        text(
            '''CREATE TYPE projectstatus AS ENUM
            ('DRAFT', 'ACTIVE', 'COMPLETED', 'CANCELLED')'''
        )
    )
    sync_conn.execute(
        text(
            '''CREATE TABLE projects (
            id integer PRIMARY KEY,
            status projectstatus NOT NULL DEFAULT 'DRAFT'
            )'''
        )
    )
    sync_conn.execute(
        text(
            '''INSERT INTO projects (id, status) VALUES
            (1, 'DRAFT'), (2, 'ACTIVE'), (3, 'COMPLETED')'''
        )
    )


def _run_migration_step(sync_conn: Any, migration: Any, step: str) -> None:
    """Run ``upgrade`` or ``downgrade`` against the isolated schema."""
    from alembic.migration import MigrationContext
    from alembic.operations import Operations

    migration.op = Operations(MigrationContext.configure(sync_conn))
    getattr(migration, step)()


@async_test
async def test_project_status_tails_migration_upgrade_and_downgrade(
    engine: AsyncEngine,
) -> None:
    """Upgrade renames DRAFT to TAILS and defaults ACTIVE; downgrade restores."""
    migration = _load_migration()
    schema = f'mig_project_tails_{uuid4().hex[:8]}'
    async with engine.connect() as conn:
        trans = await conn.begin()
        try:
            await conn.run_sync(lambda sync: _prepare_schema(sync, schema))
            await conn.run_sync(
                lambda sync: _run_migration_step(sync, migration, 'upgrade')
            )

            rows = (
                await conn.execute(
                    text('SELECT id, status::text AS status FROM projects ORDER BY id')
                )
            ).all()
            assert {row[0]: row[1] for row in rows} == {
                1: 'TAILS',
                2: 'ACTIVE',
                3: 'COMPLETED',
            }
            labels = [
                row[0]
                for row in (
                    await conn.execute(
                        text('SELECT unnest(enum_range(NULL::projectstatus))::text')
                    )
                ).all()
            ]
            assert labels == ['TAILS', 'ACTIVE', 'COMPLETED', 'CANCELLED']

            inserted_status = await conn.scalar(
                text('INSERT INTO projects (id) VALUES (4) ' 'RETURNING status::text')
            )
            assert inserted_status == 'ACTIVE'

            await conn.run_sync(
                lambda sync: _run_migration_step(sync, migration, 'downgrade')
            )

            downgraded = (
                await conn.execute(
                    text('SELECT id, status::text AS status FROM projects ORDER BY id')
                )
            ).all()
            assert {row[0]: row[1] for row in downgraded} == {
                1: 'DRAFT',
                2: 'ACTIVE',
                3: 'COMPLETED',
                4: 'ACTIVE',
            }
            downgraded_labels = [
                row[0]
                for row in (
                    await conn.execute(
                        text('SELECT unnest(enum_range(NULL::projectstatus))::text')
                    )
                ).all()
            ]
            assert downgraded_labels == ['DRAFT', 'ACTIVE', 'COMPLETED', 'CANCELLED']

            downgraded_default = await conn.scalar(
                text('INSERT INTO projects (id) VALUES (5) ' 'RETURNING status::text')
            )
            assert downgraded_default == 'DRAFT'
        finally:
            await trans.rollback()
