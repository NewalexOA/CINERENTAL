"""Rename project status DRAFT to TAILS and default projects to ACTIVE.

The ``projectstatus`` enum value ``DRAFT`` is renamed in place so existing
projects keep their data and become ``TAILS`` («Хвосты»). The column default
changes from ``DRAFT`` to ``ACTIVE``; downgrade restores both the value name
and the old default.
"""

from alembic import op

revision = 'a7c4e2f1b9d3'
down_revision = '8c4e1f2a9b7d'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '10s'")
    op.execute("SET LOCAL statement_timeout = '60s'")
    op.execute("ALTER TYPE projectstatus RENAME VALUE 'DRAFT' TO 'TAILS'")
    op.execute(
        "ALTER TABLE projects ALTER COLUMN status SET DEFAULT 'ACTIVE'::projectstatus"
    )


def downgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '10s'")
    op.execute("SET LOCAL statement_timeout = '60s'")
    op.execute("ALTER TYPE projectstatus RENAME VALUE 'TAILS' TO 'DRAFT'")
    op.execute(
        "ALTER TABLE projects ALTER COLUMN status SET DEFAULT 'DRAFT'::projectstatus"
    )
