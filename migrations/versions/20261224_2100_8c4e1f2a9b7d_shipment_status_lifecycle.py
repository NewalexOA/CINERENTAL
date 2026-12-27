"""Replace DRAFT shipment status with BOOKED and add OVERDUE.

Recreates the ``shipmentstatus`` enum with the lifecycle values
BOOKED/ACTIVE/OVERDUE/COMPLETED/CANCELLED, then recalculates every
non-cancelled shipment status from its dates and live positions using the
current time. A legacy COMPLETED shipment keeps COMPLETED only when it still
has live positions and all of them are closed without an
``actual_return_date`` (legacy manual completion); shipments with open live
positions follow their period and shipments without live positions become
BOOKED. Downgrade maps BOOKED back to DRAFT and OVERDUE to ACTIVE.
"""

from alembic import op

revision = '8c4e1f2a9b7d'
down_revision = '7f3c9a1e2b4d'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '10s'")
    op.execute("SET LOCAL statement_timeout = '60s'")
    op.execute(
        "CREATE TYPE shipmentstatus_lifecycle AS ENUM "
        "('BOOKED', 'ACTIVE', 'OVERDUE', 'COMPLETED', 'CANCELLED')"
    )
    op.execute(
        """
        ALTER TABLE shipments
        ALTER COLUMN status TYPE shipmentstatus_lifecycle
        USING (
            CASE status::text
                WHEN 'DRAFT' THEN 'BOOKED'
                ELSE status::text
            END
        )::shipmentstatus_lifecycle
        """
    )
    op.execute('DROP TYPE shipmentstatus')
    op.execute('ALTER TYPE shipmentstatus_lifecycle RENAME TO shipmentstatus')

    op.execute(
        """
        UPDATE shipments s
        SET status = (
            CASE
                WHEN s.status = 'COMPLETED'
                AND EXISTS (
                    SELECT 1 FROM bookings b
                    WHERE b.shipment_id = s.id
                      AND b.removed_from_shipment_at IS NULL
                )
                AND NOT EXISTS (
                    SELECT 1 FROM bookings b
                    WHERE b.shipment_id = s.id
                      AND b.removed_from_shipment_at IS NULL
                      AND b.actual_return_date IS NULL
                      AND b.booking_status NOT IN ('COMPLETED', 'CANCELLED')
                ) THEN 'COMPLETED'
                WHEN NOT EXISTS (
                    SELECT 1 FROM bookings b
                    WHERE b.shipment_id = s.id
                      AND b.removed_from_shipment_at IS NULL
                ) THEN 'BOOKED'
                WHEN EXISTS (
                    SELECT 1 FROM bookings b
                    WHERE b.shipment_id = s.id
                      AND b.removed_from_shipment_at IS NULL
                      AND b.actual_return_date IS NOT NULL
                ) AND NOT EXISTS (
                    SELECT 1 FROM bookings b
                    WHERE b.shipment_id = s.id
                      AND b.removed_from_shipment_at IS NULL
                      AND b.actual_return_date IS NULL
                      AND b.booking_status NOT IN ('COMPLETED', 'CANCELLED')
                ) THEN 'COMPLETED'
                WHEN CURRENT_TIMESTAMP < s.start_date THEN 'BOOKED'
                WHEN CURRENT_TIMESTAMP >= s.end_date THEN 'OVERDUE'
                ELSE 'ACTIVE'
            END
        )::shipmentstatus
        WHERE s.status <> 'CANCELLED'
        """
    )


def downgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '10s'")
    op.execute("SET LOCAL statement_timeout = '60s'")
    op.execute(
        "CREATE TYPE shipmentstatus_legacy AS ENUM "
        "('DRAFT', 'ACTIVE', 'COMPLETED', 'CANCELLED')"
    )
    op.execute(
        """
        ALTER TABLE shipments
        ALTER COLUMN status TYPE shipmentstatus_legacy
        USING (
            CASE status::text
                WHEN 'BOOKED' THEN 'DRAFT'
                WHEN 'OVERDUE' THEN 'ACTIVE'
                ELSE status::text
            END
        )::shipmentstatus_legacy
        """
    )
    op.execute('DROP TYPE shipmentstatus')
    op.execute('ALTER TYPE shipmentstatus_legacy RENAME TO shipmentstatus')
