"""Tests for the shipments migration guards."""

import importlib.util
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from uuid import uuid4

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from tests.conftest import async_test

MIGRATION_PATH = (
    Path(__file__).resolve().parents[2]
    / 'migrations'
    / 'versions'
    / '20261222_1200_7f3c9a1e2b4d_add_shipments.py'
)


def _load_migration() -> Any:
    """Load the migration module by path."""
    spec = importlib.util.spec_from_file_location('add_shipments', MIGRATION_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@async_test
async def test_migration_precheck_rejects_null_project_dates(
    engine: AsyncEngine,
) -> None:
    """Upgrade precheck refuses projects without planned dates."""
    migration = _load_migration()
    async with engine.connect() as conn:
        trans = await conn.begin()
        try:
            await conn.execute(
                text(
                    "INSERT INTO clients (name, status) VALUES ('Mig client', 'ACTIVE')"
                )
            )
            client_id = await conn.scalar(text('SELECT MAX(id) FROM clients'))
            await conn.execute(
                text(
                    '''
                    INSERT INTO projects (
                        name, client_id, start_date, end_date, status, payment_status
                    )
                    VALUES (
                        'Mig project', :client_id, NULL, NULL, 'DRAFT', 'UNPAID'
                    )
                    '''
                ),
                {'client_id': client_id},
            )
            with pytest.raises(RuntimeError, match='NULL start_date'):
                await conn.run_sync(lambda sync: migration.precheck_upgrade(sync))
        finally:
            await trans.rollback()


@async_test
async def test_downgrade_guards_reject_unsafe_state(engine: AsyncEngine) -> None:
    """Downgrade refuses multiple shipments, null dates, removals and edits."""
    migration = _load_migration()
    async with engine.connect() as conn:
        trans = await conn.begin()
        try:
            client_id = await conn.scalar(
                text(
                    'INSERT INTO clients (name, status) VALUES '
                    "('Mig client', 'ACTIVE') RETURNING id"
                )
            )
            category_id = await conn.scalar(
                text(
                    "INSERT INTO categories (name) VALUES ('Mig category') RETURNING id"
                )
            )
            equipment_id = await conn.scalar(
                text(
                    '''
                    INSERT INTO equipment (
                        name, barcode, category_id, status, replacement_cost
                    ) VALUES (
                        'Mig camera', '55555555501',
                        :category_id, 'AVAILABLE', 1000
                    )
                    RETURNING id
                    '''
                ),
                {'category_id': category_id},
            )
            project_id = await conn.scalar(
                text(
                    '''
                    INSERT INTO projects (
                        name, client_id, start_date, end_date, status, payment_status
                    )
                    VALUES (
                        'Mig project', :client_id,
                        '2026-12-01T00:00:00Z', '2026-12-05T00:00:00Z',
                        'ACTIVE', 'UNPAID'
                    )
                    RETURNING id
                    '''
                ),
                {'client_id': client_id},
            )
            shipment_id = await conn.scalar(
                text(
                    '''
                    INSERT INTO shipments (
                        project_id, number, name, contact_client_id,
                        start_date, end_date, status
                    ) VALUES (
                        :project_id, 1, 'Отгрузка №1', :client_id,
                        '2026-12-01T00:00:00Z', '2026-12-05T00:00:00Z', 'ACTIVE'
                    )
                    RETURNING id
                    '''
                ),
                {'project_id': project_id, 'client_id': client_id},
            )
            booking_id = await conn.scalar(
                text(
                    '''
                    INSERT INTO bookings (
                        client_id, contact_client_id, equipment_id, project_id,
                        shipment_id, quantity, start_date, end_date, booking_status,
                        payment_status, total_amount, deposit_amount, paid_amount
                    ) VALUES (
                        :client_id, :client_id, :equipment_id, :project_id,
                        :shipment_id, 1, '2026-12-01T00:00:00Z', '2026-12-05T00:00:00Z',
                        'ACTIVE', 'PENDING', 0, 0, 0
                    )
                    RETURNING id
                    '''
                ),
                {
                    'client_id': client_id,
                    'equipment_id': equipment_id,
                    'project_id': project_id,
                    'shipment_id': shipment_id,
                },
            )

            # Unchanged migrated state passes the guard.
            await conn.run_sync(lambda sync: migration._guard_downgrade(sync))

            # Two shipments for one project (including deleted rows)
            await conn.execute(
                text(
                    '''
                    INSERT INTO shipments (
                        project_id, number, name, contact_client_id,
                        start_date, end_date, status, deleted_at
                    ) VALUES (
                        :project_id, 2, 'Удалённая', :client_id,
                        '2026-12-01T00:00:00Z', '2026-12-05T00:00:00Z', 'BOOKED', now()
                    )
                    '''
                ),
                {'project_id': project_id, 'client_id': client_id},
            )
            with pytest.raises(RuntimeError, match='more than one shipment'):
                await conn.run_sync(lambda sync: migration._guard_downgrade(sync))
            await conn.execute(
                text('DELETE FROM shipments WHERE project_id = :p AND number = 2'),
                {'p': project_id},
            )

            # NULL planned dates cannot be restored to NOT NULL
            await conn.execute(
                text('UPDATE projects SET start_date = NULL WHERE id = :p'),
                {'p': project_id},
            )
            with pytest.raises(RuntimeError, match='NULL planned dates'):
                await conn.run_sync(lambda sync: migration._guard_downgrade(sync))
            await conn.execute(
                text(
                    "UPDATE projects SET start_date = '2026-12-01T00:00:00Z' "
                    'WHERE id = :p'
                ),
                {'p': project_id},
            )

            # Explicitly removed positions block downgrade
            await conn.execute(
                text(
                    'UPDATE bookings SET removed_from_shipment_at = now() WHERE id = :b'
                ),
                {'b': booking_id},
            )
            with pytest.raises(RuntimeError, match='explicitly removed'):
                await conn.run_sync(lambda sync: migration._guard_downgrade(sync))
            await conn.execute(
                text(
                    'UPDATE bookings SET removed_from_shipment_at = NULL WHERE id = :b'
                ),
                {'b': booking_id},
            )

            # A changed shipment blocks downgrade
            await conn.execute(
                text("UPDATE shipments SET name = 'Камера 1' WHERE id = :s"),
                {'s': shipment_id},
            )
            with pytest.raises(RuntimeError, match='shipments differ'):
                await conn.run_sync(lambda sync: migration._guard_downgrade(sync))
        finally:
            await trans.rollback()


def _create_postcheck_schema(sync_conn: Any, schema: str) -> None:
    """Create an isolated schema with tables shaped for postcheck_upgrade."""
    sync_conn.execute(text(f'CREATE SCHEMA {schema}'))
    sync_conn.execute(text(f'SET LOCAL search_path TO {schema}, public'))
    statements = [
        '''
        CREATE TABLE projects (
            id integer PRIMARY KEY,
            client_id integer NOT NULL,
            start_date timestamptz,
            end_date timestamptz,
            status text NOT NULL,
            description text,
            notes text,
            deleted_at timestamptz
        )
        ''',
        '''
        CREATE TABLE shipments (
            id integer PRIMARY KEY,
            project_id integer NOT NULL,
            number integer NOT NULL,
            name varchar(255) NOT NULL,
            contact_client_id integer NOT NULL,
            start_date timestamptz,
            end_date timestamptz,
            status text NOT NULL,
            description text,
            notes text,
            deleted_at timestamptz
        )
        ''',
        '''
        CREATE TABLE bookings (
            id integer PRIMARY KEY,
            client_id integer,
            equipment_id integer,
            quantity integer,
            project_id integer,
            shipment_id integer,
            contact_client_id integer,
            start_date timestamptz,
            end_date timestamptz,
            actual_return_date timestamptz,
            booking_status text,
            payment_status text,
            total_amount numeric,
            deposit_amount numeric,
            paid_amount numeric,
            notes text,
            created_at timestamptz,
            updated_at timestamptz,
            deleted_at timestamptz,
            removed_from_shipment_at timestamptz
        )
        ''',
        '''
        CREATE TABLE documents (
            id integer PRIMARY KEY,
            booking_id integer
        )
        ''',
    ]
    for statement in statements:
        sync_conn.execute(text(statement))


def _prepare_postcheck_baseline(sync_conn: Any, schema: str) -> None:
    """Insert a valid migrated project + shipment + booking + document."""
    _create_postcheck_schema(sync_conn, schema)
    sync_conn.execute(
        text(
            '''
            INSERT INTO projects (
                id, client_id, start_date, end_date, status,
                description, notes, deleted_at
            ) VALUES (
                1, 5, '2026-12-01T00:00:00Z', '2026-12-05T00:00:00Z',
                'ACTIVE', 'desc', 'note', NULL
            )
            '''
        )
    )
    sync_conn.execute(
        text(
            '''
            INSERT INTO shipments (
                id, project_id, number, name, contact_client_id,
                start_date, end_date, status, description, notes, deleted_at
            ) VALUES (
                1, 1, 1, 'Отгрузка №1', 5,
                '2026-12-01T00:00:00Z', '2026-12-05T00:00:00Z',
                'ACTIVE', 'desc', 'note', NULL
            )
            '''
        )
    )
    sync_conn.execute(
        text(
            '''
            INSERT INTO bookings (
                id, client_id, equipment_id, quantity, project_id, shipment_id,
                contact_client_id, start_date, end_date, actual_return_date,
                booking_status, payment_status, total_amount, deposit_amount,
                paid_amount, notes, created_at, updated_at, deleted_at,
                removed_from_shipment_at
            ) VALUES (
                1, 7, 10, 2, 1, 1, 5,
                '2026-12-01T00:00:00Z', '2026-12-05T00:00:00Z', NULL,
                'ACTIVE', 'PENDING', 100, 20, 0, 'note',
                '2026-11-01T00:00:00Z', '2026-11-01T00:00:00Z', NULL, NULL
            )
            '''
        )
    )
    sync_conn.execute(text('INSERT INTO documents (id, booking_id) VALUES (1, 1)'))


@async_test
async def test_postcheck_upgrade_accepts_valid_migrated_state(
    engine: AsyncEngine,
) -> None:
    """A correctly backfilled project/shipment/booking passes postcheck."""
    migration = _load_migration()
    schema = f'mig_postcheck_ok_{uuid4().hex[:8]}'
    async with engine.connect() as conn:
        trans = await conn.begin()
        try:
            await conn.run_sync(lambda sync: _prepare_postcheck_baseline(sync, schema))
            await conn.run_sync(lambda sync: migration._snapshot_before_backfill(sync))
            await conn.run_sync(lambda sync: migration.postcheck_upgrade(sync))
        finally:
            await trans.rollback()


POSTCHECK_INVALID_CASES = [
    pytest.param(
        ['DELETE FROM shipments'],
        'does not match project count',
        id='missing_shipment',
    ),
    pytest.param(
        ["UPDATE shipments SET name = 'Камера 1'"],
        'do not match number 1',
        id='wrong_name',
    ),
    pytest.param(
        ['UPDATE bookings SET contact_client_id = NULL'],
        'NULL project/shipment/contact',
        id='null_contact_link',
    ),
    pytest.param(
        ['UPDATE bookings SET shipment_id = NULL'],
        'NULL project/shipment/contact',
        id='null_shipment_link',
    ),
    pytest.param(
        [
            "INSERT INTO projects (id, client_id, status) VALUES (2, 6, 'DRAFT')",
            '''
            INSERT INTO shipments (
                id, project_id, number, name, contact_client_id, status
            ) VALUES (2, 2, 1, 'Отгрузка №1', 6, 'DRAFT')
            ''',
            'UPDATE bookings SET shipment_id = 2',
        ],
        'another project',
        id='mismatched_project',
    ),
    pytest.param(
        ['UPDATE bookings SET contact_client_id = 99'],
        'contact',
        id='mismatched_contact',
    ),
    pytest.param(
        ['UPDATE bookings SET removed_from_shipment_at = now()'],
        'removed_from_shipment_at',
        id='removed_position',
    ),
    pytest.param(
        ['UPDATE bookings SET quantity = 5'],
        'booking field',
        id='booking_field_changed',
    ),
]


@async_test
@pytest.mark.parametrize(
    'mutations,error',
    [(case.values[0], case.values[1]) for case in POSTCHECK_INVALID_CASES],
    ids=[case.id for case in POSTCHECK_INVALID_CASES],
)
async def test_postcheck_upgrade_rejects_invalid_state(
    engine: AsyncEngine,
    mutations: list[str],
    error: str,
) -> None:
    """Post-check rejects missing/wrong shipments and broken booking links."""
    migration = _load_migration()
    schema = f'mig_postcheck_bad_{uuid4().hex[:8]}'
    async with engine.connect() as conn:
        trans = await conn.begin()
        try:
            await conn.run_sync(lambda sync: _prepare_postcheck_baseline(sync, schema))
            await conn.run_sync(lambda sync: migration._snapshot_before_backfill(sync))
            for statement in mutations:
                await conn.execute(text(statement))
            with pytest.raises(RuntimeError, match=error):
                await conn.run_sync(lambda sync: migration.postcheck_upgrade(sync))
        finally:
            await trans.rollback()


def _prepare_old_schema_for_upgrade(sync_conn: Any, schema: str) -> None:
    """Create an old-schema slice with active and deleted projects/bookings."""
    sync_conn.execute(text(f'CREATE SCHEMA {schema}'))
    sync_conn.execute(text(f'SET LOCAL search_path TO {schema}, public'))
    statements = [
        '''
        CREATE TABLE clients (
            id integer PRIMARY KEY,
            name varchar(255) NOT NULL
        )
        ''',
        '''
        CREATE TABLE projects (
            id integer PRIMARY KEY,
            name varchar(255) NOT NULL,
            description varchar(1000),
            client_id integer NOT NULL REFERENCES clients(id),
            start_date timestamptz NOT NULL,
            end_date timestamptz NOT NULL,
            status varchar(20) NOT NULL DEFAULT 'DRAFT',
            notes varchar(1000),
            created_at timestamptz NOT NULL DEFAULT now(),
            updated_at timestamptz NOT NULL DEFAULT now(),
            deleted_at timestamptz,
            payment_status varchar(30) NOT NULL DEFAULT 'UNPAID'
        )
        ''',
        '''
        CREATE TABLE bookings (
            id integer PRIMARY KEY,
            client_id integer NOT NULL,
            equipment_id integer NOT NULL,
            quantity integer NOT NULL DEFAULT 1,
            project_id integer,
            start_date timestamptz NOT NULL,
            end_date timestamptz NOT NULL,
            actual_return_date timestamptz,
            booking_status varchar(20) NOT NULL DEFAULT 'ACTIVE',
            payment_status varchar(20) NOT NULL DEFAULT 'PENDING',
            total_amount numeric(10, 2) NOT NULL DEFAULT 0,
            deposit_amount numeric(10, 2) NOT NULL DEFAULT 0,
            paid_amount numeric(10, 2) NOT NULL DEFAULT 0,
            notes varchar(1000),
            created_at timestamptz NOT NULL DEFAULT now(),
            updated_at timestamptz NOT NULL DEFAULT now(),
            deleted_at timestamptz,
            CONSTRAINT fk_bookings_project_id_projects
                FOREIGN KEY (project_id) REFERENCES projects(id)
                ON DELETE CASCADE
        )
        ''',
        '''
        CREATE TABLE documents (
            id integer PRIMARY KEY,
            booking_id integer
        )
        ''',
    ]
    for statement in statements:
        sync_conn.execute(text(statement))

    sync_conn.execute(
        text("INSERT INTO clients (id, name) VALUES (1, 'Ivan'), (2, 'Anna')")
    )
    sync_conn.execute(
        text(
            '''
            INSERT INTO projects (
                id, name, description, client_id, start_date, end_date,
                status, notes, deleted_at
            ) VALUES
                (
                    1, 'Active project', 'desc', 1,
                    '2026-12-01T00:00:00Z', '2026-12-12T00:00:00Z',
                    'ACTIVE', 'note', NULL
                ),
                (
                    2, 'Deleted project', NULL, 2,
                    '2026-11-01T00:00:00Z', '2026-11-05T00:00:00Z',
                    'CANCELLED', NULL, '2026-11-06T00:00:00Z'
                )
            '''
        )
    )
    sync_conn.execute(
        text(
            '''
            INSERT INTO bookings (
                id, client_id, equipment_id, quantity, project_id,
                start_date, end_date, actual_return_date, booking_status,
                payment_status, total_amount, deposit_amount, paid_amount,
                notes, created_at, updated_at, deleted_at
            ) VALUES
                (
                    1, 2, 10, 2, 1,
                    '2026-12-01T00:00:00Z', '2026-12-05T00:00:00Z',
                    '2026-12-05T12:00:00Z', 'COMPLETED',
                    'PAID', 100, 20, 100,
                    'booking note', '2026-11-01T00:00:00Z',
                    '2026-11-01T00:00:00Z', '2026-12-06T00:00:00Z'
                ),
                (
                    2, 1, 10, 1, 1,
                    '2026-12-06T00:00:00Z', '2026-12-08T00:00:00Z',
                    NULL, 'CANCELLED',
                    'PENDING', 50, 10, 0,
                    NULL, '2026-11-02T00:00:00Z',
                    '2026-11-02T00:00:00Z', '2026-12-06T00:00:00Z'
                ),
                (
                    3, 2, 11, 3, 2,
                    '2026-11-01T00:00:00Z', '2026-11-03T00:00:00Z',
                    NULL, 'ACTIVE',
                    'PENDING', 30, 5, 0,
                    NULL, '2026-10-01T00:00:00Z',
                    '2026-10-01T00:00:00Z', '2026-11-06T00:00:00Z'
                )
            '''
        )
    )
    sync_conn.execute(
        text('INSERT INTO documents (id, booking_id) VALUES (1, 1), (2, 3)')
    )


def _run_upgrade_with_operations(sync_conn: Any, migration: Any) -> None:
    """Run migration.upgrade() against the isolated transaction/schema."""
    from alembic.migration import MigrationContext
    from alembic.operations import Operations

    migration.op = Operations(MigrationContext.configure(sync_conn))
    migration.upgrade()


@async_test
async def test_upgrade_backfill_preserves_deleted_projects_and_removed_marker(
    engine: AsyncEngine,
) -> None:
    """The real backfill SQL migrates deleted projects and leaves the marker NULL."""
    migration = _load_migration()
    schema = f'mig_upgrade_{uuid4().hex[:8]}'
    async with engine.connect() as conn:
        trans = await conn.begin()
        try:
            await conn.run_sync(
                lambda sync: _prepare_old_schema_for_upgrade(sync, schema)
            )
            await conn.run_sync(
                lambda sync: _run_upgrade_with_operations(sync, migration)
            )

            shipments = (
                (
                    await conn.execute(
                        text(
                            '''
                        SELECT id, project_id, number, name, contact_client_id,
                               start_date, end_date, status::text AS status,
                               description, notes, deleted_at
                        FROM shipments
                        ORDER BY project_id
                        '''
                        )
                    )
                )
                .mappings()
                .all()
            )
            assert len(shipments) == 2
            by_project = {row['project_id']: row for row in shipments}
            active_shipment = by_project[1]
            deleted_shipment = by_project[2]

            assert active_shipment['number'] == 1
            assert active_shipment['name'] == 'Отгрузка №1'
            assert active_shipment['contact_client_id'] == 1
            assert active_shipment['status'] == 'ACTIVE'
            assert active_shipment['description'] == 'desc'
            assert active_shipment['notes'] == 'note'
            assert active_shipment['deleted_at'] is None
            assert active_shipment['start_date'] == datetime(
                2026, 12, 1, tzinfo=timezone.utc
            )
            assert active_shipment['end_date'] == datetime(
                2026, 12, 12, tzinfo=timezone.utc
            )

            assert deleted_shipment['number'] == 1
            assert deleted_shipment['name'] == 'Отгрузка №1'
            assert deleted_shipment['contact_client_id'] == 2
            assert deleted_shipment['status'] == 'CANCELLED'
            assert deleted_shipment['description'] is None
            assert deleted_shipment['notes'] is None
            assert deleted_shipment['deleted_at'] == datetime(
                2026, 11, 6, tzinfo=timezone.utc
            )
            assert deleted_shipment['start_date'] == datetime(
                2026, 11, 1, tzinfo=timezone.utc
            )
            assert deleted_shipment['end_date'] == datetime(
                2026, 11, 5, tzinfo=timezone.utc
            )

            bookings = (
                (
                    await conn.execute(
                        text(
                            '''
                        SELECT id, project_id, shipment_id, client_id,
                               contact_client_id, quantity, actual_return_date,
                               deleted_at, removed_from_shipment_at
                        FROM bookings
                        ORDER BY id
                        '''
                        )
                    )
                )
                .mappings()
                .all()
            )
            assert len(bookings) == 3
            by_booking = {row['id']: row for row in bookings}

            assert by_booking[1]['project_id'] == 1
            assert by_booking[1]['shipment_id'] == active_shipment['id']
            assert by_booking[1]['client_id'] == 2
            assert by_booking[1]['contact_client_id'] == 1
            assert by_booking[1]['quantity'] == 2
            assert by_booking[1]['actual_return_date'] == datetime(
                2026, 12, 5, 12, tzinfo=timezone.utc
            )
            assert by_booking[1]['deleted_at'] == datetime(
                2026, 12, 6, tzinfo=timezone.utc
            )

            assert by_booking[2]['shipment_id'] == active_shipment['id']
            assert by_booking[2]['client_id'] == 1
            assert by_booking[2]['contact_client_id'] == 1
            assert by_booking[2]['deleted_at'] == datetime(
                2026, 12, 6, tzinfo=timezone.utc
            )

            assert by_booking[3]['project_id'] == 2
            assert by_booking[3]['shipment_id'] == deleted_shipment['id']
            assert by_booking[3]['client_id'] == 2
            assert by_booking[3]['contact_client_id'] == 2
            assert by_booking[3]['quantity'] == 3
            assert by_booking[3]['deleted_at'] == datetime(
                2026, 11, 6, tzinfo=timezone.utc
            )

            assert all(row['removed_from_shipment_at'] is None for row in bookings)

            documents = (
                await conn.execute(
                    text('SELECT id, booking_id FROM documents ORDER BY id')
                )
            ).all()
            assert documents == [(1, 1), (2, 3)]
        finally:
            await trans.rollback()


def _prepare_precheck_schema(
    sync_conn: Any,
    schema: str,
    *,
    bookings_sql: list[str],
    project_deleted: bool = False,
) -> None:
    """Create a minimal source schema for precheck_upgrade tests."""
    sync_conn.execute(text(f'CREATE SCHEMA {schema}'))
    sync_conn.execute(text(f'SET LOCAL search_path TO {schema}, public'))
    sync_conn.execute(
        text(
            '''
            CREATE TABLE projects (
                id integer PRIMARY KEY,
                client_id integer NOT NULL,
                start_date timestamptz NOT NULL,
                end_date timestamptz NOT NULL,
                status text NOT NULL,
                deleted_at timestamptz
            )
            '''
        )
    )
    sync_conn.execute(
        text('CREATE TABLE bookings (id integer PRIMARY KEY, project_id integer)')
    )
    sync_conn.execute(
        text(
            '''
            INSERT INTO projects (
                id, client_id, start_date, end_date, status, deleted_at
            ) VALUES (
                1, 1, '2026-12-01T00:00:00Z', '2026-12-05T00:00:00Z',
                'CANCELLED',
                :deleted_at
            )
            '''
        ),
        {
            'deleted_at': (
                datetime(2026, 11, 6, tzinfo=timezone.utc) if project_deleted else None
            )
        },
    )
    for statement in bookings_sql:
        sync_conn.execute(text(statement))


@async_test
async def test_precheck_reports_null_and_missing_project_booking_ids(
    engine: AsyncEngine,
) -> None:
    """Precheck lists booking IDs without a project and performs no DDL."""
    migration = _load_migration()
    schema = f'mig_precheck_bad_{uuid4().hex[:8]}'
    async with engine.connect() as conn:
        trans = await conn.begin()
        try:
            await conn.run_sync(
                lambda sync: _prepare_precheck_schema(
                    sync,
                    schema,
                    bookings_sql=[
                        'INSERT INTO bookings (id, project_id) VALUES (1, NULL)',
                        'INSERT INTO bookings (id, project_id) VALUES (2, 999)',
                        '''
                        ALTER TABLE bookings
                            ADD CONSTRAINT fk_bookings_project_id_projects
                            FOREIGN KEY (project_id) REFERENCES projects(id)
                            NOT VALID
                        ''',
                    ],
                )
            )
            with pytest.raises(
                RuntimeError, match=r'Bookings without an existing project: 1, 2'
            ):
                await conn.run_sync(lambda sync: migration.precheck_upgrade(sync))

            shipped = await conn.scalar(
                text('SELECT to_regclass(:name)'),
                {'name': f'{schema}.shipments'},
            )
            assert shipped is None
            rows = (
                await conn.execute(
                    text('SELECT id, project_id FROM bookings ORDER BY id')
                )
            ).all()
            assert rows == [(1, None), (2, 999)]
        finally:
            await trans.rollback()


@async_test
async def test_precheck_accepts_soft_deleted_project(engine: AsyncEngine) -> None:
    """A soft-deleted project with its linked booking passes precheck."""
    migration = _load_migration()
    schema = f'mig_precheck_deleted_{uuid4().hex[:8]}'
    async with engine.connect() as conn:
        trans = await conn.begin()
        try:
            await conn.run_sync(
                lambda sync: _prepare_precheck_schema(
                    sync,
                    schema,
                    project_deleted=True,
                    bookings_sql=[
                        'INSERT INTO bookings (id, project_id) VALUES (1, 1)',
                        '''
                        ALTER TABLE bookings
                            ADD CONSTRAINT fk_bookings_project_id_projects
                            FOREIGN KEY (project_id) REFERENCES projects(id)
                        ''',
                    ],
                )
            )
            await conn.run_sync(lambda sync: migration.precheck_upgrade(sync))

            shipped = await conn.scalar(
                text('SELECT to_regclass(:name)'),
                {'name': f'{schema}.shipments'},
            )
            assert shipped is None
        finally:
            await trans.rollback()


STATUS_LIFECYCLE_MIGRATION_PATH = (
    Path(__file__).resolve().parents[2]
    / 'migrations'
    / 'versions'
    / '20261224_2100_8c4e1f2a9b7d_shipment_status_lifecycle.py'
)


def _load_status_lifecycle_migration() -> Any:
    """Load the shipment status lifecycle migration module by path."""
    spec = importlib.util.spec_from_file_location(
        'shipment_status_lifecycle', STATUS_LIFECYCLE_MIGRATION_PATH
    )
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _prepare_status_lifecycle_schema(sync_conn: Any, schema: str) -> None:
    """Create a legacy shipments/bookings slice with the old status enum."""
    sync_conn.execute(text(f'CREATE SCHEMA {schema}'))
    sync_conn.execute(text(f'SET LOCAL search_path TO {schema}, public'))
    statements = [
        '''
        CREATE TYPE shipmentstatus AS ENUM (
            'DRAFT', 'ACTIVE', 'COMPLETED', 'CANCELLED'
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
            start_date timestamptz,
            end_date timestamptz,
            actual_return_date timestamptz,
            booking_status varchar(20) NOT NULL DEFAULT 'ACTIVE',
            removed_from_shipment_at timestamptz
        )
        ''',
        '''
        INSERT INTO shipments (id, status, start_date, end_date) VALUES
            (1, 'DRAFT', CURRENT_TIMESTAMP + interval '1 day',
             CURRENT_TIMESTAMP + interval '3 days'),
            (2, 'COMPLETED', CURRENT_TIMESTAMP - interval '5 days',
             CURRENT_TIMESTAMP - interval '1 day'),
            (3, 'ACTIVE', CURRENT_TIMESTAMP + interval '1 day',
             CURRENT_TIMESTAMP + interval '3 days'),
            (4, 'ACTIVE', CURRENT_TIMESTAMP + interval '2 days',
             CURRENT_TIMESTAMP + interval '4 days'),
            (5, 'ACTIVE', CURRENT_TIMESTAMP - interval '1 hour',
             CURRENT_TIMESTAMP + interval '5 hours'),
            (6, 'ACTIVE', CURRENT_TIMESTAMP - interval '2 days',
             CURRENT_TIMESTAMP - interval '1 day'),
            (7, 'CANCELLED', CURRENT_TIMESTAMP + interval '2 days',
             CURRENT_TIMESTAMP + interval '4 days'),
            (8, 'ACTIVE', CURRENT_TIMESTAMP - interval '2 days',
             CURRENT_TIMESTAMP - interval '1 day'),
            (9, 'ACTIVE', CURRENT_TIMESTAMP - interval '1 hour',
             CURRENT_TIMESTAMP + interval '5 hours'),
            (10, 'COMPLETED', CURRENT_TIMESTAMP - interval '1 hour',
             CURRENT_TIMESTAMP + interval '5 hours'),
            (11, 'COMPLETED', CURRENT_TIMESTAMP - interval '1 hour',
             CURRENT_TIMESTAMP + interval '5 hours')
        ''',
        '''
        INSERT INTO bookings (
            id, shipment_id, actual_return_date, booking_status,
            removed_from_shipment_at
        ) VALUES
            -- Shipment 2: legacy manual COMPLETED, closed without return.
            (1, 2, NULL, 'COMPLETED', NULL),
            -- Shipment 3: all live closed, at least one returned.
            (2, 3, CURRENT_TIMESTAMP - interval '2 days', 'COMPLETED', NULL),
            (3, 3, NULL, 'CANCELLED', NULL),
            -- Shipment 4: open position, future period.
            (4, 4, NULL, 'ACTIVE', NULL),
            -- Shipment 5: open position, current period.
            (5, 5, NULL, 'ACTIVE', NULL),
            -- Shipment 6: open position, overdue period.
            (6, 6, NULL, 'ACTIVE', NULL),
            -- Shipment 7: cancelled shipment with an open position.
            (7, 7, NULL, 'ACTIVE', NULL),
            -- Shipment 8: only a removed position -> no live positions.
            (8, 8, NULL, 'ACTIVE', CURRENT_TIMESTAMP - interval '1 day'),
            -- Shipment 9: all live closed without any return -> not COMPLETED.
            (9, 9, NULL, 'COMPLETED', NULL),
            (10, 9, NULL, 'CANCELLED', NULL),
            -- Shipment 10: legacy COMPLETED with an open live position.
            (11, 10, NULL, 'ACTIVE', NULL),
            -- Shipment 11: legacy COMPLETED with only a removed position.
            (12, 11, NULL, 'ACTIVE', CURRENT_TIMESTAMP - interval '1 day')
        ''',
    ]
    for statement in statements:
        sync_conn.execute(text(statement))


def _run_migration_step(sync_conn: Any, migration: Any, step: str) -> None:
    """Run ``upgrade`` or ``downgrade`` against the isolated schema."""
    from alembic.migration import MigrationContext
    from alembic.operations import Operations

    migration.op = Operations(MigrationContext.configure(sync_conn))
    getattr(migration, step)()


@async_test
async def test_status_lifecycle_migration_backfills_upgrade_and_downgrade(
    engine: AsyncEngine,
) -> None:
    """Upgrade backfills every CASE branch; downgrade maps back losslessly."""
    migration = _load_status_lifecycle_migration()
    schema = f'mig_status_{uuid4().hex[:8]}'
    async with engine.connect() as conn:
        trans = await conn.begin()
        try:
            await conn.run_sync(
                lambda sync: _prepare_status_lifecycle_schema(sync, schema)
            )
            await conn.run_sync(
                lambda sync: _run_migration_step(sync, migration, 'upgrade')
            )

            rows = (
                await conn.execute(
                    text('SELECT id, status::text AS status FROM shipments ORDER BY id')
                )
            ).all()
            assert {row[0]: row[1] for row in rows} == {
                1: 'BOOKED',  # DRAFT + no live positions
                2: 'COMPLETED',  # legacy COMPLETED, live closed without return
                3: 'COMPLETED',  # all live closed and at least one returned
                4: 'BOOKED',  # future period
                5: 'ACTIVE',  # current period
                6: 'OVERDUE',  # expired period
                7: 'CANCELLED',  # sticky manual cancellation
                8: 'BOOKED',  # removed positions do not count as live
                9: 'ACTIVE',  # all closed without return is not COMPLETED
                10: 'ACTIVE',  # legacy COMPLETED with an open live position
                11: 'BOOKED',  # legacy COMPLETED with no live positions
            }
            assert (await conn.scalar(text('SHOW statement_timeout'))) == '1min'

            await conn.execute(text("SET LOCAL statement_timeout = '0'"))
            await conn.run_sync(
                lambda sync: _run_migration_step(sync, migration, 'downgrade')
            )
            assert (await conn.scalar(text('SHOW statement_timeout'))) == '1min'
            downgraded = (
                await conn.execute(
                    text('SELECT id, status::text AS status FROM shipments ORDER BY id')
                )
            ).all()
            assert {row[0]: row[1] for row in downgraded} == {
                1: 'DRAFT',
                2: 'COMPLETED',
                3: 'COMPLETED',
                4: 'DRAFT',
                5: 'ACTIVE',
                6: 'ACTIVE',
                7: 'CANCELLED',
                8: 'DRAFT',
                9: 'ACTIVE',
                10: 'ACTIVE',
                11: 'DRAFT',
            }
        finally:
            await trans.rollback()
