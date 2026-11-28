"""Restore bookings.actual_return_date and backfill completed projects

Re-adds the nullable bookings.actual_return_date column that was dropped in
migration 00b8019900d4 (March 2025) and backfills it for bookings of
already-completed projects.

Backfill rule:
- Bookings of projects with status COMPLETED receive
  actual_return_date = projects.end_date, even when the booking's own
  end_date differs.
- Only bookings whose booking_status is COMPLETED are touched. CANCELLED
  bookings are skipped because their equipment was never handed out.
- Soft-deleted bookings are included on purpose: completing a project
  soft-deletes its bookings (crud_operations.py), so filtering on
  deleted_at IS NULL would leave the backfill with nothing to update.
- Cancelled projects (status CANCELLED) are excluded, as required by
  SPEC CAP-8: their bookings were never accepted back.
- Soft-deleted projects are included deliberately: soft delete preserves
  history, so a deleted COMPLETED project still defines the acceptance
  date of its bookings.
- Bookings with project_id NULL are untouched, because there is no
  project end_date to copy.
- Bookings still ACTIVE in a completed project (added after the project
  was completed) are not dated, because only COMPLETED bookings were
  accepted back.
- The column is populated for live acceptance flows by follow-up
  stories 2 and 3.
- Idempotent via actual_return_date IS NULL: a repeat run updates 0 rows
  and never overwrites a date recorded at equipment acceptance.
- The restored column is guarded by bookings_actual_return_date_year_chk
  (year 2020..2100), matching the sibling project and booking date
  columns added in migration b9c3e4f2a6d8.

Revision ID: c4f1a7d92e60
Revises: b9c3e4f2a6d8
Create Date: 2026-11-28 15:08:00.000000+00:00

"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = 'c4f1a7d92e60'
down_revision: Union[str, None] = 'b9c3e4f2a6d8'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


BACKFILL_SQL = """
    UPDATE bookings AS b
    SET actual_return_date = p.end_date
    FROM projects AS p
    WHERE b.project_id = p.id
      AND p.status = 'COMPLETED'
      AND b.booking_status = 'COMPLETED'
      AND b.actual_return_date IS NULL
"""


def upgrade() -> None:
    conn = op.get_bind()
    conn.execute(sa.text("SET LOCAL lock_timeout = '10s'"))

    op.add_column(
        'bookings',
        sa.Column(
            'actual_return_date',
            sa.DateTime(timezone=True),
            nullable=True,
        ),
    )

    # DDL above is covered by the 10s lock budget; the backfill must not
    # inherit it, so wait for row locks indefinitely and bound the scan
    # with a statement budget instead.
    conn.execute(sa.text("SET LOCAL lock_timeout = '0'"))
    conn.execute(sa.text("SET LOCAL statement_timeout = '60s'"))

    op.execute(BACKFILL_SQL)

    op.execute(
        'ALTER TABLE bookings ADD CONSTRAINT '
        'bookings_actual_return_date_year_chk '
        'CHECK (EXTRACT(YEAR FROM actual_return_date) BETWEEN 2020 AND 2100)'
    )


def downgrade() -> None:
    op.drop_constraint(
        'bookings_actual_return_date_year_chk',
        'bookings',
        type_='check',
    )
    op.drop_column('bookings', 'actual_return_date')
