"""Backfill legacy COMPLETED shipments after the lifecycle migration.

The ``8c4e1f2a9b7d`` migration was edited in place to stop keeping a legacy
``COMPLETED`` shipment with open or missing live positions. Environments that
applied its earlier version may still hold such rows, so this data migration
recalculates them idempotently: a shipment with no live positions becomes
``BOOKED``; a shipment with at least one open live position follows its period
(``BOOKED``/``ACTIVE``/``OVERDUE``). A ``COMPLETED`` shipment whose live
positions are all closed stays ``COMPLETED`` (legacy manual completion),
including when all live positions are ``CANCELLED`` without an
``actual_return_date``; every other status is left untouched, so on a fresh
database the migration changes nothing.

Downgrade is an intentional no-op: the previous values were the incorrect
legacy ``COMPLETED`` rows and cannot be reconstructed safely.
"""

from alembic import op

revision = 'b8d5e3f2c0a4'
down_revision = 'a7c4e2f1b9d3'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '10s'")
    op.execute("SET LOCAL statement_timeout = '60s'")
    op.execute(
        """
        UPDATE shipments s
        SET status = (
            CASE
                WHEN NOT EXISTS (
                    SELECT 1 FROM bookings b
                    WHERE b.shipment_id = s.id
                      AND b.removed_from_shipment_at IS NULL
                ) THEN 'BOOKED'
                WHEN CURRENT_TIMESTAMP < s.start_date THEN 'BOOKED'
                WHEN CURRENT_TIMESTAMP >= s.end_date THEN 'OVERDUE'
                ELSE 'ACTIVE'
            END
        )::shipmentstatus
        WHERE s.status = 'COMPLETED'
          AND (
              NOT EXISTS (
                  SELECT 1 FROM bookings b
                  WHERE b.shipment_id = s.id
                    AND b.removed_from_shipment_at IS NULL
              )
              OR EXISTS (
                  SELECT 1 FROM bookings b
                  WHERE b.shipment_id = s.id
                    AND b.removed_from_shipment_at IS NULL
                    AND b.actual_return_date IS NULL
                    AND b.booking_status NOT IN ('COMPLETED', 'CANCELLED')
              )
          )
        """
    )


def downgrade() -> None:
    # Data backfill is irreversible by design: the recalculated statuses must
    # not revert to the incorrect legacy COMPLETED values. Keep timeouts
    # symmetric with upgrade for consistency with neighbouring migrations.
    op.execute("SET LOCAL lock_timeout = '10s'")
    op.execute("SET LOCAL statement_timeout = '60s'")
