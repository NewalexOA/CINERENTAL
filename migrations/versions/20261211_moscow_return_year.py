"""Use the Moscow business day for the return date year constraint."""

import sqlalchemy as sa
from alembic import op

revision = 'a2d73ec15b94'
down_revision = 'c4f1a7d92e60'
branch_labels = None
depends_on = None

NAME = 'bookings_actual_return_date_year_chk'


def upgrade() -> None:
    conn = op.get_bind()
    conn.execute(sa.text("SET LOCAL lock_timeout = '10s'"))
    op.drop_constraint(NAME, 'bookings', type_='check')
    op.create_check_constraint(
        NAME,
        'bookings',
        "EXTRACT(YEAR FROM actual_return_date AT TIME ZONE 'Europe/Moscow') BETWEEN 2020 AND 2100",
    )


def downgrade() -> None:
    conn = op.get_bind()
    conn.execute(sa.text("SET LOCAL lock_timeout = '10s'"))
    op.drop_constraint(NAME, 'bookings', type_='check')
    op.create_check_constraint(
        NAME, 'bookings', 'EXTRACT(YEAR FROM actual_return_date) BETWEEN 2020 AND 2100'
    )
