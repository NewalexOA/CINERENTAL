"""Tests for the Moscow return-year migration preflight guards."""

import importlib.util
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from tests.conftest import async_test

MIGRATION_PATH = (
    Path(__file__).resolve().parents[2]
    / 'migrations'
    / 'versions'
    / '20261211_moscow_return_year.py'
)


def _load_migration() -> Any:
    """Load the migration module by path (its name is not an identifier)."""
    spec = importlib.util.spec_from_file_location('moscow_return_year', MIGRATION_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class _NoQueryConnection:
    """Connection that fails the test when the guard runs any SQL."""

    def execute(self, *args: Any, **kwargs: Any) -> Any:
        """Fail: offline mode must not query the database."""
        raise AssertionError('offline guard must not query the database')


def test_offline_guard_does_not_query_the_database() -> None:
    """offline=True returns before the guard touches the connection."""
    migration = _load_migration()
    migration._reject_out_of_range(
        _NoQueryConnection(),
        migration.MOSCOW_YEAR,
        'upgrade',
        offline=True,
    )


@async_test
async def test_year_guards_reject_mismatched_dates(engine: AsyncEngine) -> None:
    """Each guard flags the boundary row the other side considers valid."""
    migration = _load_migration()
    async with engine.connect() as conn:
        trans = await conn.begin()
        try:
            await conn.execute(
                text('CREATE TEMP TABLE bookings (actual_return_date timestamptz)')
            )
            # 2019-12-31 21:00Z is 2020-01-01 in Moscow, 2019 in UTC.
            await conn.execute(
                text("INSERT INTO bookings VALUES ('2019-12-31 21:00:00+00')")
            )
            # 2100-12-31 22:00Z is 2101 in Moscow, 2100 in UTC.
            await conn.execute(
                text("INSERT INTO bookings VALUES ('2100-12-31 22:00:00+00')")
            )
            with pytest.raises(RuntimeError, match='1 booking'):
                await conn.run_sync(
                    lambda sync: migration._reject_out_of_range(
                        sync, migration.MOSCOW_YEAR, 'upgrade'
                    )
                )
            with pytest.raises(RuntimeError, match='1 booking'):
                await conn.run_sync(
                    lambda sync: migration._reject_out_of_range(
                        sync, migration.UTC_YEAR, 'downgrade'
                    )
                )
        finally:
            await trans.rollback()


@async_test
async def test_year_guards_accept_valid_dates(engine: AsyncEngine) -> None:
    """Rows inside 2020-2100 on both sides pass both guards."""
    migration = _load_migration()
    async with engine.connect() as conn:
        trans = await conn.begin()
        try:
            await conn.execute(
                text('CREATE TEMP TABLE bookings (actual_return_date timestamptz)')
            )
            await conn.execute(
                text("INSERT INTO bookings VALUES ('2027-02-17 12:00:00+00')")
            )
            await conn.execute(text('INSERT INTO bookings VALUES (NULL)'))
            await conn.run_sync(
                lambda sync: migration._reject_out_of_range(
                    sync, migration.MOSCOW_YEAR, 'upgrade'
                )
            )
            await conn.run_sync(
                lambda sync: migration._reject_out_of_range(
                    sync, migration.UTC_YEAR, 'downgrade'
                )
            )
        finally:
            await trans.rollback()
