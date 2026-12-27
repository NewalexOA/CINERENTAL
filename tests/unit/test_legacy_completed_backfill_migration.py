"""Tests for the legacy COMPLETED shipments backfill data migration."""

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
    / '20261228_1000_b8d5e3f2c0a4_backfill_legacy_completed_shipments.py'
)


def _load_migration() -> Any:
    """Load the migration module by path."""
    spec = importlib.util.spec_from_file_location(
        'legacy_completed_backfill', MIGRATION_PATH
    )
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _prepare_schema(sync_conn: Any, schema: str) -> None:
    """Create a post-8c4e shipments/bookings slice in an isolated schema."""
    sync_conn.execute(text(f'CREATE SCHEMA {schema}'))
    sync_conn.execute(text(f'SET LOCAL search_path TO {schema}, public'))
    statements = [
        '''
        CREATE TYPE shipmentstatus AS ENUM (
            'BOOKED', 'ACTIVE', 'OVERDUE', 'COMPLETED', 'CANCELLED'
        )
        ''',
        '''
        CREATE TABLE shipments (
            id integer PRIMARY KEY,
            status shipmentstatus NOT NULL,
            start_date timestamptz NOT NULL,
            end_date timestamptz NOT NULL
        )
        ''',
        '''
        CREATE TABLE bookings (
            id integer PRIMARY KEY,
            shipment_id integer NOT NULL,
            actual_return_date timestamptz,
            booking_status varchar(20) NOT NULL DEFAULT 'ACTIVE',
            removed_from_shipment_at timestamptz
        )
        ''',
        '''
        INSERT INTO shipments (id, status, start_date, end_date) VALUES
            (1, 'COMPLETED', CURRENT_TIMESTAMP + interval '1 day',
             CURRENT_TIMESTAMP + interval '3 days'),
            (2, 'COMPLETED', CURRENT_TIMESTAMP - interval '3 days',
             CURRENT_TIMESTAMP - interval '1 day'),
            (3, 'COMPLETED', CURRENT_TIMESTAMP + interval '1 day',
             CURRENT_TIMESTAMP + interval '3 days'),
            (4, 'COMPLETED', CURRENT_TIMESTAMP - interval '1 hour',
             CURRENT_TIMESTAMP + interval '5 hours'),
            (5, 'COMPLETED', CURRENT_TIMESTAMP - interval '2 days',
             CURRENT_TIMESTAMP - interval '1 day'),
            (6, 'COMPLETED', CURRENT_TIMESTAMP - interval '2 days',
             CURRENT_TIMESTAMP - interval '1 day'),
            (7, 'COMPLETED', CURRENT_TIMESTAMP - interval '2 days',
             CURRENT_TIMESTAMP - interval '1 day'),
            (8, 'COMPLETED', CURRENT_TIMESTAMP - interval '2 days',
             CURRENT_TIMESTAMP - interval '1 day'),
            (9, 'ACTIVE', CURRENT_TIMESTAMP - interval '1 hour',
             CURRENT_TIMESTAMP + interval '5 hours'),
            (10, 'BOOKED', CURRENT_TIMESTAMP + interval '1 day',
             CURRENT_TIMESTAMP + interval '3 days'),
            (11, 'CANCELLED', CURRENT_TIMESTAMP + interval '1 day',
             CURRENT_TIMESTAMP + interval '3 days'),
            (12, 'OVERDUE', CURRENT_TIMESTAMP - interval '2 days',
             CURRENT_TIMESTAMP - interval '1 day'),
            (13, 'COMPLETED', CURRENT_TIMESTAMP - interval '2 days',
             CURRENT_TIMESTAMP - interval '1 day')
        ''',
        '''
        INSERT INTO bookings (
            id, shipment_id, actual_return_date, booking_status,
            removed_from_shipment_at
        ) VALUES
            -- Shipment 1: legacy COMPLETED with only a removed position.
            (1, 1, NULL, 'ACTIVE', CURRENT_TIMESTAMP - interval '1 day'),
            -- Shipment 2: legacy COMPLETED with no positions.
            -- Shipment 3: legacy COMPLETED with an open position (future).
            (2, 3, NULL, 'ACTIVE', NULL),
            -- Shipment 4: legacy COMPLETED with an open position (current).
            (3, 4, NULL, 'ACTIVE', NULL),
            -- Shipment 5: legacy COMPLETED with an open position (overdue).
            (4, 5, NULL, 'ACTIVE', NULL),
            -- Shipment 6: valid COMPLETED (all live closed, one returned).
            (5, 6, CURRENT_TIMESTAMP - interval '1 day', 'COMPLETED', NULL),
            (6, 6, NULL, 'CANCELLED', NULL),
            -- Shipment 7: legacy COMPLETED closed without return.
            (7, 7, NULL, 'COMPLETED', NULL),
            -- Shipment 8: valid COMPLETED, non-final booking closed by return.
            (8, 8, CURRENT_TIMESTAMP - interval '1 day', 'ACTIVE', NULL),
            -- Shipment 9: already computed ACTIVE with an open position.
            (9, 9, NULL, 'ACTIVE', NULL),
            -- Shipment 10: already corrected BOOKED with no positions.
            -- Shipment 11: cancelled shipment with an open position.
            (10, 11, NULL, 'ACTIVE', NULL),
            -- Shipment 12: already computed OVERDUE with an open position.
            (11, 12, NULL, 'ACTIVE', NULL),
            -- Shipment 13: legacy COMPLETED with all live positions
            -- CANCELLED without a return (legacy manual completion).
            (12, 13, NULL, 'CANCELLED', NULL),
            (13, 13, NULL, 'CANCELLED', NULL)
        ''',
    ]
    for statement in statements:
        sync_conn.execute(text(statement))


async def _timeout_ms(conn: Any, setting: str) -> int:
    """Return a PostgreSQL timeout setting as an integer number of ms."""
    row = (
        await conn.execute(
            text(
                '''SELECT setting::bigint * CASE unit
                   WHEN 'ms' THEN 1 WHEN 's' THEN 1000
                   WHEN 'min' THEN 60000 WHEN 'h' THEN 3600000 ELSE 1 END
                   FROM pg_settings WHERE name = :name'''
            ),
            {'name': setting},
        )
    ).one()
    return int(row[0])


async def _assert_migration_timeouts(conn: Any) -> None:
    """The migration sets both protection timeouts for its UPDATE."""
    assert await _timeout_ms(conn, 'statement_timeout') == 60_000
    assert await _timeout_ms(conn, 'lock_timeout') == 10_000


def _run_migration_step(sync_conn: Any, migration: Any, step: str) -> None:
    """Run ``upgrade`` or ``downgrade`` against the isolated schema."""
    from alembic.migration import MigrationContext
    from alembic.operations import Operations

    migration.op = Operations(MigrationContext.configure(sync_conn))
    getattr(migration, step)()


@async_test
async def test_legacy_completed_backfill_is_idempotent_and_downgrade_is_noop(
    engine: AsyncEngine,
) -> None:
    """Legacy invalid COMPLETED rows are recalculated; valid values stay."""
    migration = _load_migration()
    schema = f'mig_legacy_completed_{uuid4().hex[:8]}'
    async with engine.connect() as conn:
        trans = await conn.begin()
        try:
            await conn.run_sync(lambda sync: _prepare_schema(sync, schema))
            await conn.run_sync(
                lambda sync: _run_migration_step(sync, migration, 'upgrade')
            )

            expected = {
                1: 'BOOKED',  # no live positions
                2: 'BOOKED',  # no positions at all
                3: 'BOOKED',  # open position, future period
                4: 'ACTIVE',  # open position, current period
                5: 'OVERDUE',  # open position, overdue period
                6: 'COMPLETED',  # all live closed with a return
                7: 'COMPLETED',  # legacy COMPLETED closed without return
                8: 'COMPLETED',  # closed by actual_return_date
                9: 'ACTIVE',  # already corrected value untouched
                10: 'BOOKED',  # already corrected value untouched
                11: 'CANCELLED',  # sticky cancellation untouched
                12: 'OVERDUE',  # already corrected value untouched
                13: 'COMPLETED',  # legacy COMPLETED, all live CANCELLED without return
            }
            rows = (
                await conn.execute(
                    text('SELECT id, status::text AS status FROM shipments ORDER BY id')
                )
            ).all()
            assert {row[0]: row[1] for row in rows} == expected
            await _assert_migration_timeouts(conn)

            # Running upgrade again changes nothing and is idempotent.
            await conn.execute(text("SET LOCAL statement_timeout = '0'"))
            await conn.execute(text("SET LOCAL lock_timeout = '0'"))
            await conn.run_sync(
                lambda sync: _run_migration_step(sync, migration, 'upgrade')
            )
            rows = (
                await conn.execute(
                    text('SELECT id, status::text AS status FROM shipments ORDER BY id')
                )
            ).all()
            assert {row[0]: row[1] for row in rows} == expected
            await _assert_migration_timeouts(conn)

            # Downgrade is an intentional no-op: statuses stay recalculated.
            await conn.execute(text("SET LOCAL statement_timeout = '0'"))
            await conn.execute(text("SET LOCAL lock_timeout = '0'"))
            await conn.run_sync(
                lambda sync: _run_migration_step(sync, migration, 'downgrade')
            )
            await _assert_migration_timeouts(conn)
            downgraded = (
                await conn.execute(
                    text('SELECT id, status::text AS status FROM shipments ORDER BY id')
                )
            ).all()
            assert {row[0]: row[1] for row in downgraded} == expected
        finally:
            await trans.rollback()
