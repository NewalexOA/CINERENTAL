"""Use the Moscow business day for the return date year constraint.

The upgrade and downgrade refuse to run while rows violate the target
constraint: Moscow days are the source of truth, so out-of-range dates are
reported for manual correction instead of being changed silently.
The row check runs only in online mode; ``--sql`` generation has no data to
inspect and emits the DDL alone.
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.engine import Connection

revision = 'a2d73ec15b94'
down_revision = 'c4f1a7d92e60'
branch_labels = None
depends_on = None

NAME = 'bookings_actual_return_date_year_chk'

MOSCOW_YEAR = "EXTRACT(YEAR FROM actual_return_date AT TIME ZONE 'Europe/Moscow')"
UTC_YEAR = 'EXTRACT(YEAR FROM actual_return_date)'


def _reject_out_of_range(
    conn: Connection,
    year_expression: str,
    hint: str,
    offline: bool = False,
) -> None:
    """Abort the migration when rows violate the 2020-2100 year window.

    In offline (``--sql``) mode there is no query result to inspect, so the
    guard returns immediately and only DDL is generated.
    """
    if offline:
        return
    row = conn.execute(
        sa.text(
            f"""
            SELECT COUNT(*) AS row_count,
                   MIN(actual_return_date) AS min_date,
                   MAX(actual_return_date) AS max_date
            FROM bookings
            WHERE actual_return_date IS NOT NULL
              AND NOT ({year_expression} BETWEEN 2020 AND 2100)
            """
        )
    ).one()
    if row.row_count:
        raise RuntimeError(
            f'{row.row_count} booking(s) have actual_return_date outside '
            f'2020-2100 ({row.min_date} .. {row.max_date}). {hint}'
        )


def upgrade() -> None:
    conn = op.get_bind()
    conn.execute(sa.text("SET LOCAL lock_timeout = '10s'"))
    _reject_out_of_range(
        conn,
        MOSCOW_YEAR,
        'Correct these rows manually before upgrading.',
        offline=op.get_context().as_sql,
    )
    op.drop_constraint(NAME, 'bookings', type_='check')
    op.create_check_constraint(
        NAME,
        'bookings',
        "EXTRACT(YEAR FROM actual_return_date AT TIME ZONE 'Europe/Moscow') BETWEEN 2020 AND 2100",
    )


def downgrade() -> None:
    conn = op.get_bind()
    conn.execute(sa.text("SET LOCAL lock_timeout = '10s'"))
    _reject_out_of_range(
        conn,
        UTC_YEAR,
        'The schema cannot be rolled back until these dates are corrected '
        'manually; the previous application would have rejected them.',
        offline=op.get_context().as_sql,
    )
    op.drop_constraint(NAME, 'bookings', type_='check')
    op.create_check_constraint(
        NAME, 'bookings', 'EXTRACT(YEAR FROM actual_return_date) BETWEEN 2020 AND 2100'
    )
