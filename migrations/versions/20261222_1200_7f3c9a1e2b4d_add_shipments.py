"""Add shipments and bind every booking to a project shipment.

The migration runs in a single transaction.  It locks ``projects`` and
``bookings`` for the whole run, validates the source schema and data, creates
one «Отгрузка №1» per project (including soft-deleted projects), backfills
booking links and contact snapshots, verifies the result, and only then turns
the new booking columns into NOT NULL with RESTRICT foreign keys.

Downgrade refuses to merge projects back together: it stops when a project has
more than one shipment, when planned project dates are NULL, when an explicitly
removed position exists, or when a shipment no longer matches its project.
"""

from typing import List, Optional, Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql
from sqlalchemy.engine import Connection

revision = '7f3c9a1e2b4d'
down_revision = 'a2d73ec15b94'
branch_labels = None
depends_on = None

OLD_PROJECT_FK = 'fk_bookings_project_id_projects'
SHIPMENT_PROJECT_FK = 'fk_shipments_project_id_projects'
SHIPMENT_CONTACT_FK = 'fk_shipments_contact_client_id_clients'
BOOKING_SHIPMENT_FK = 'fk_bookings_shipment_id_shipments'
BOOKING_CONTACT_FK = 'fk_bookings_contact_client_id_clients'
BOOKING_PROJECT_SHIPMENT_FK = 'fk_bookings_project_shipment_shipments'

SHIPMENT_TABLE = 'shipments'
SHIPMENT_NUMBER_UNIQUE = 'uq_shipments_project_id_number'
SHIPMENT_PROJECT_ID_UNIQUE = 'uq_shipments_project_id_id'

BOOKING_SNAPSHOT = '_shipments_upgrade_booking_snapshot'
DOCUMENT_SNAPSHOT = '_shipments_upgrade_document_snapshot'

BOOKING_SNAPSHOT_COLUMNS = (
    'id',
    'client_id',
    'equipment_id',
    'quantity',
    'project_id',
    'start_date',
    'end_date',
    'actual_return_date',
    'booking_status',
    'payment_status',
    'total_amount',
    'deposit_amount',
    'paid_amount',
    'notes',
    'created_at',
    'updated_at',
    'deleted_at',
)


def _format_ids(ids: Sequence[int]) -> str:
    """Format a list of row IDs for an error message."""
    return ', '.join(str(value) for value in ids)


def _table_exists(conn: Connection, table_name: str) -> bool:
    """Return True when the table exists in the current schema."""
    return (
        conn.execute(
            sa.text(
                """
                SELECT to_regclass(current_schema() || '.' || :name) IS NOT NULL
                """
            ),
            {'name': table_name},
        ).scalar()
        is True
    )


def _column_type(conn: Connection, table_name: str, column_name: str) -> Optional[str]:
    """Return the PostgreSQL data_type for a column, if it exists."""
    return conn.execute(
        sa.text(
            """
            SELECT data_type
            FROM information_schema.columns
            WHERE table_schema = current_schema()
              AND table_name = :table_name
              AND column_name = :column_name
            """
        ),
        {'table_name': table_name, 'column_name': column_name},
    ).scalar()


def _project_fk_names(conn: Connection) -> List[str]:
    """Return the names of FK constraints from bookings.project_id to projects."""
    return [
        row[0]
        for row in conn.execute(
            sa.text(
                """
                SELECT conname
                FROM pg_constraint
                WHERE conrelid = to_regclass(current_schema() || '.bookings')
                  AND confrelid = to_regclass(current_schema() || '.projects')
                  AND contype = 'f'
                ORDER BY conname
                """
            )
        ).all()
    ]


def precheck_upgrade(conn: Connection) -> None:
    """Validate the expected source schema and booking membership.

    Raises:
        RuntimeError: When the source schema is unexpected or any booking has
            no project; the message lists all offending booking IDs.
    """
    for table in ('projects', 'bookings'):
        if not _table_exists(conn, table):
            raise RuntimeError(f'Expected table "{table}" is missing.')

    for column in ('start_date', 'end_date'):
        data_type = _column_type(conn, 'projects', column)
        if data_type != 'timestamp with time zone':
            raise RuntimeError(
                f'projects.{column} must be timestamptz, got {data_type!r}.'
            )
        null_count = conn.execute(
            sa.text(f'SELECT COUNT(*) FROM projects WHERE {column} IS NULL')
        ).scalar()
        if null_count:
            raise RuntimeError(
                f'{null_count} project(s) have NULL {column}; '
                'correct them manually before upgrading.'
            )

    if _column_type(conn, 'bookings', 'project_id') != 'integer':
        raise RuntimeError('bookings.project_id must be an integer column.')

    if not _project_fk_names(conn):
        raise RuntimeError(
            'Expected a foreign key from bookings.project_id to projects is missing.'
        )

    orphan_ids = [
        row[0]
        for row in conn.execute(
            sa.text(
                """
                SELECT b.id
                FROM bookings b
                LEFT JOIN projects p ON p.id = b.project_id
                WHERE b.project_id IS NULL OR p.id IS NULL
                ORDER BY b.id
                """
            )
        ).all()
    ]
    if orphan_ids:
        raise RuntimeError(
            'Bookings without an existing project: '
            f'{_format_ids(orphan_ids)}. Correct them manually before upgrading.'
        )


def _snapshot_before_backfill(conn: Connection) -> None:
    """Snapshot booking and document rows for the post-check comparison."""
    conn.execute(
        sa.text(
            'CREATE TEMP TABLE '
            f'{BOOKING_SNAPSHOT} ON COMMIT DROP AS '
            'SELECT ' + ', '.join(BOOKING_SNAPSHOT_COLUMNS) + ' FROM bookings'
        )
    )
    if _table_exists(conn, 'documents'):
        conn.execute(
            sa.text(
                f'CREATE TEMP TABLE {DOCUMENT_SNAPSHOT} ON COMMIT DROP AS '
                'SELECT id, booking_id FROM documents'
            )
        )


def postcheck_upgrade(conn: Connection) -> None:
    """Verify the backfill result before NOT NULL and composite FKs."""
    projects_count = conn.execute(sa.text('SELECT COUNT(*) FROM projects')).scalar()
    shipments_count = conn.execute(sa.text('SELECT COUNT(*) FROM shipments')).scalar()
    if shipments_count != projects_count:
        raise RuntimeError(
            f'Shipment count {shipments_count} does not match project count '
            f'{projects_count}.'
        )

    bad_project_counts = [
        row[0]
        for row in conn.execute(
            sa.text(
                """
                SELECT project_id
                FROM shipments
                GROUP BY project_id
                HAVING COUNT(*) <> 1
                ORDER BY project_id
                """
            )
        ).all()
    ]
    if bad_project_counts:
        raise RuntimeError(
            'Projects without exactly one shipment: '
            f'{_format_ids(bad_project_counts)}.'
        )

    bad_names = conn.execute(
        sa.text(
            """
            SELECT COUNT(*)
            FROM shipments
            WHERE number <> 1 OR name <> 'Отгрузка №1'
            """
        )
    ).scalar()
    if bad_names:
        raise RuntimeError(
            f'{bad_names} shipment(s) do not match number 1 / «Отгрузка №1».'
        )

    missing_links = conn.execute(
        sa.text(
            """
            SELECT COUNT(*)
            FROM bookings
            WHERE project_id IS NULL
               OR shipment_id IS NULL
               OR contact_client_id IS NULL
            """
        )
    ).scalar()
    if missing_links:
        raise RuntimeError(
            f'{missing_links} booking(s) still have NULL project/shipment/contact.'
        )

    mismatched_projects = conn.execute(
        sa.text(
            """
            SELECT COUNT(*)
            FROM bookings b
            JOIN shipments s ON s.id = b.shipment_id
            WHERE s.project_id <> b.project_id
            """
        )
    ).scalar()
    if mismatched_projects:
        raise RuntimeError(
            f'{mismatched_projects} booking(s) reference a shipment of another project.'
        )

    mismatched_contacts = conn.execute(
        sa.text(
            """
            SELECT COUNT(*)
            FROM bookings b
            JOIN projects p ON p.id = b.project_id
            JOIN shipments s ON s.id = b.shipment_id
            WHERE b.contact_client_id <> p.client_id
               OR s.contact_client_id <> p.client_id
            """
        )
    ).scalar()
    if mismatched_contacts:
        raise RuntimeError(
            f'{mismatched_contacts} booking/shipment row(s) have a contact that '
            'differs from the project client at migration time.'
        )

    removed_positions = conn.execute(
        sa.text(
            """
            SELECT COUNT(*)
            FROM bookings
            WHERE removed_from_shipment_at IS NOT NULL
            """
        )
    ).scalar()
    if removed_positions:
        raise RuntimeError(
            f'{removed_positions} migrated booking(s) have removed_from_shipment_at set.'
        )

    snapshot_diff = conn.execute(
        sa.text(
            f"""
            SELECT COUNT(*) FROM (
                (SELECT {', '.join(BOOKING_SNAPSHOT_COLUMNS)} FROM {BOOKING_SNAPSHOT}
                 EXCEPT
                 SELECT {', '.join(BOOKING_SNAPSHOT_COLUMNS)} FROM bookings)
                UNION ALL
                (SELECT {', '.join(BOOKING_SNAPSHOT_COLUMNS)} FROM bookings
                 EXCEPT
                 SELECT {', '.join(BOOKING_SNAPSHOT_COLUMNS)} FROM {BOOKING_SNAPSHOT})
            ) diff
            """
        )
    ).scalar()
    if snapshot_diff:
        raise RuntimeError(
            f'{snapshot_diff} booking field(s) changed during migration.'
        )

    if _table_exists(conn, 'documents'):
        document_diff = conn.execute(
            sa.text(
                f"""
                SELECT COUNT(*) FROM (
                    (SELECT id, booking_id FROM {DOCUMENT_SNAPSHOT}
                     EXCEPT
                     SELECT id, booking_id FROM documents)
                    UNION ALL
                    (SELECT id, booking_id FROM documents
                     EXCEPT
                     SELECT id, booking_id FROM {DOCUMENT_SNAPSHOT})
                ) diff
                """
            )
        ).scalar()
        if document_diff:
            raise RuntimeError(
                f'{document_diff} document link(s) changed during migration.'
            )


def _guard_downgrade(conn: Connection) -> None:
    """Refuse downgrade unless the data can be represented without shipments."""
    multiple = [
        row[0]
        for row in conn.execute(
            sa.text(
                """
                SELECT project_id
                FROM shipments
                GROUP BY project_id
                HAVING COUNT(*) > 1
                ORDER BY project_id
                """
            )
        ).all()
    ]
    if multiple:
        raise RuntimeError(
            'Cannot downgrade: projects have more than one shipment: '
            f'{_format_ids(multiple)}. Restore from a backup instead.'
        )

    null_dates = [
        row[0]
        for row in conn.execute(
            sa.text(
                """
                SELECT id
                FROM projects
                WHERE start_date IS NULL OR end_date IS NULL
                ORDER BY id
                """
            )
        ).all()
    ]
    if null_dates:
        raise RuntimeError(
            'Cannot downgrade: projects with NULL planned dates: '
            f'{_format_ids(null_dates)}.'
        )

    removed = [
        row[0]
        for row in conn.execute(
            sa.text(
                """
                SELECT id
                FROM bookings
                WHERE removed_from_shipment_at IS NOT NULL
                ORDER BY id
                """
            )
        ).all()
    ]
    if removed:
        raise RuntimeError(
            'Cannot downgrade: explicitly removed bookings: ' f'{_format_ids(removed)}.'
        )

    changed = [
        row[0]
        for row in conn.execute(
            sa.text(
                """
                SELECT s.id
                FROM shipments s
                LEFT JOIN projects p ON p.id = s.project_id
                WHERE p.id IS NULL
                   OR s.number <> 1
                   OR s.name <> 'Отгрузка №1'
                   OR s.contact_client_id <> p.client_id
                   OR s.start_date <> p.start_date
                   OR s.end_date <> p.end_date
                   OR s.status::text <> p.status::text
                   OR s.description IS DISTINCT FROM p.description
                   OR s.notes IS DISTINCT FROM p.notes
                   OR s.deleted_at IS DISTINCT FROM p.deleted_at
                ORDER BY s.id
                """
            )
        ).all()
    ]
    if changed:
        raise RuntimeError(
            'Cannot downgrade: shipments differ from their migrated project '
            f'state: {_format_ids(changed)}.'
        )


def upgrade() -> None:
    conn = op.get_bind()
    offline = op.get_context().as_sql

    if not offline:
        conn.execute(sa.text("SET LOCAL lock_timeout = '10s'"))
        conn.execute(sa.text('LOCK TABLE projects, bookings IN ACCESS EXCLUSIVE MODE'))
        precheck_upgrade(conn)
        _snapshot_before_backfill(conn)

    op.execute(
        "CREATE TYPE shipmentstatus AS ENUM "
        "('DRAFT', 'ACTIVE', 'COMPLETED', 'CANCELLED')"
    )

    op.create_table(
        SHIPMENT_TABLE,
        sa.Column('id', sa.Integer(), nullable=False),
        sa.Column('project_id', sa.Integer(), nullable=False),
        sa.Column('number', sa.Integer(), nullable=False),
        sa.Column('name', sa.String(length=255), nullable=False),
        sa.Column('contact_client_id', sa.Integer(), nullable=False),
        sa.Column('start_date', sa.DateTime(timezone=True), nullable=False),
        sa.Column('end_date', sa.DateTime(timezone=True), nullable=False),
        sa.Column(
            'status',
            postgresql.ENUM(
                'DRAFT',
                'ACTIVE',
                'COMPLETED',
                'CANCELLED',
                name='shipmentstatus',
                create_type=False,
            ),
            nullable=False,
        ),
        sa.Column('description', sa.String(length=1000), nullable=True),
        sa.Column('notes', sa.String(length=1000), nullable=True),
        sa.Column(
            'created_at',
            sa.DateTime(timezone=True),
            server_default=sa.text('now()'),
            nullable=False,
        ),
        sa.Column(
            'updated_at',
            sa.DateTime(timezone=True),
            server_default=sa.text('now()'),
            nullable=False,
        ),
        sa.Column('deleted_at', sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(
            ['project_id'],
            ['projects.id'],
            name=SHIPMENT_PROJECT_FK,
            ondelete='RESTRICT',
        ),
        sa.ForeignKeyConstraint(
            ['contact_client_id'],
            ['clients.id'],
            name=SHIPMENT_CONTACT_FK,
            ondelete='RESTRICT',
        ),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('project_id', 'number', name=SHIPMENT_NUMBER_UNIQUE),
        sa.UniqueConstraint('project_id', 'id', name=SHIPMENT_PROJECT_ID_UNIQUE),
    )
    for index_name, columns in (
        ('ix_shipments_project_id', ['project_id']),
        ('ix_shipments_contact_client_id', ['contact_client_id']),
        ('ix_shipments_deleted_at', ['deleted_at']),
        ('ix_shipments_created_at', ['created_at']),
        ('ix_shipments_updated_at', ['updated_at']),
    ):
        op.create_index(index_name, SHIPMENT_TABLE, columns, unique=False)

    op.alter_column(
        'projects',
        'start_date',
        existing_type=sa.DateTime(timezone=True),
        nullable=True,
    )
    op.alter_column(
        'projects', 'end_date', existing_type=sa.DateTime(timezone=True), nullable=True
    )

    op.add_column('bookings', sa.Column('shipment_id', sa.Integer(), nullable=True))
    op.add_column(
        'bookings', sa.Column('contact_client_id', sa.Integer(), nullable=True)
    )
    op.add_column(
        'bookings',
        sa.Column(
            'removed_from_shipment_at', sa.DateTime(timezone=True), nullable=True
        ),
    )

    if offline:
        fk_names = [OLD_PROJECT_FK]
    else:
        fk_names = _project_fk_names(conn)
    for fk_name in fk_names:
        op.drop_constraint(fk_name, 'bookings', type_='foreignkey')
    op.create_foreign_key(
        OLD_PROJECT_FK,
        'bookings',
        'projects',
        ['project_id'],
        ['id'],
        ondelete='RESTRICT',
    )

    # Backfill: one «Отгрузка №1» per project (soft-deleted projects too).
    op.execute(
        """
        INSERT INTO shipments (
            project_id, number, name, contact_client_id,
            start_date, end_date, status, description, notes,
            created_at, updated_at, deleted_at
        )
        SELECT
            p.id,
            1,
            'Отгрузка №1',
            p.client_id,
            p.start_date,
            p.end_date,
            p.status::text::shipmentstatus,
            p.description,
            p.notes,
            now(),
            now(),
            p.deleted_at
        FROM projects p
        """
    )
    op.execute(
        """
        UPDATE bookings b
        SET shipment_id = s.id,
            contact_client_id = p.client_id
        FROM projects p
        JOIN shipments s ON s.project_id = p.id AND s.number = 1
        WHERE b.project_id = p.id
        """
    )

    if not offline:
        postcheck_upgrade(conn)

    op.alter_column('bookings', 'project_id', nullable=False)
    op.alter_column('bookings', 'shipment_id', nullable=False)
    op.alter_column('bookings', 'contact_client_id', nullable=False)

    op.create_foreign_key(
        BOOKING_SHIPMENT_FK,
        'bookings',
        'shipments',
        ['shipment_id'],
        ['id'],
        ondelete='RESTRICT',
    )
    op.create_foreign_key(
        BOOKING_CONTACT_FK,
        'bookings',
        'clients',
        ['contact_client_id'],
        ['id'],
        ondelete='RESTRICT',
    )
    op.create_foreign_key(
        BOOKING_PROJECT_SHIPMENT_FK,
        'bookings',
        'shipments',
        ['project_id', 'shipment_id'],
        ['project_id', 'id'],
        ondelete='RESTRICT',
        onupdate='RESTRICT',
    )
    op.create_index('ix_bookings_shipment_id', 'bookings', ['shipment_id'])
    op.create_index('ix_bookings_contact_client_id', 'bookings', ['contact_client_id'])
    op.create_index(
        'ix_bookings_project_shipment_id', 'bookings', ['project_id', 'shipment_id']
    )


def downgrade() -> None:
    conn = op.get_bind()
    offline = op.get_context().as_sql

    if not offline:
        conn.execute(sa.text("SET LOCAL lock_timeout = '10s'"))
        conn.execute(
            sa.text('LOCK TABLE projects, bookings, shipments IN ACCESS EXCLUSIVE MODE')
        )
        _guard_downgrade(conn)

    op.drop_index('ix_bookings_project_shipment_id', table_name='bookings')
    op.drop_index('ix_bookings_contact_client_id', table_name='bookings')
    op.drop_index('ix_bookings_shipment_id', table_name='bookings')
    op.drop_constraint(BOOKING_PROJECT_SHIPMENT_FK, 'bookings', type_='foreignkey')
    op.drop_constraint(BOOKING_CONTACT_FK, 'bookings', type_='foreignkey')
    op.drop_constraint(BOOKING_SHIPMENT_FK, 'bookings', type_='foreignkey')
    op.drop_column('bookings', 'removed_from_shipment_at')
    op.drop_column('bookings', 'contact_client_id')
    op.drop_column('bookings', 'shipment_id')

    op.drop_constraint(OLD_PROJECT_FK, 'bookings', type_='foreignkey')
    op.alter_column('bookings', 'project_id', nullable=True)
    op.create_foreign_key(
        OLD_PROJECT_FK,
        'bookings',
        'projects',
        ['project_id'],
        ['id'],
        ondelete='CASCADE',
    )

    op.alter_column(
        'projects',
        'start_date',
        existing_type=sa.DateTime(timezone=True),
        nullable=False,
    )
    op.alter_column(
        'projects',
        'end_date',
        existing_type=sa.DateTime(timezone=True),
        nullable=False,
    )

    for index_name in (
        'ix_shipments_updated_at',
        'ix_shipments_created_at',
        'ix_shipments_deleted_at',
        'ix_shipments_contact_client_id',
        'ix_shipments_project_id',
    ):
        op.drop_index(index_name, table_name=SHIPMENT_TABLE)
    op.drop_table(SHIPMENT_TABLE)
    op.execute('DROP TYPE IF EXISTS shipmentstatus')
