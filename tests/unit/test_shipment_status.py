"""Unit tests for derived shipment status rules."""

from datetime import datetime, timedelta, timezone
from typing import Optional

import pytest

from backend.models import Booking, BookingStatus, Shipment, ShipmentStatus
from backend.services.shipment_status import (
    compute_shipment_status,
    is_position_closed,
    live_positions,
    status_for_period,
)

NOW = datetime(2026, 12, 24, 12, 0, tzinfo=timezone.utc)


def _shipment(
    *,
    status: ShipmentStatus = ShipmentStatus.ACTIVE,
    start_offset_hours: int = -24,
    end_offset_hours: int = 24,
) -> Shipment:
    return Shipment(
        id=1,
        project_id=1,
        number=1,
        name='Отгрузка №1',
        contact_client_id=1,
        start_date=NOW + timedelta(hours=start_offset_hours),
        end_date=NOW + timedelta(hours=end_offset_hours),
        status=status,
    )


def _position(
    *,
    status: BookingStatus = BookingStatus.ACTIVE,
    actual_return_date: Optional[datetime] = None,
    removed_from_shipment_at: Optional[datetime] = None,
) -> Booking:
    return Booking(
        id=1,
        project_id=1,
        shipment_id=1,
        client_id=1,
        equipment_id=1,
        start_date=NOW - timedelta(hours=24),
        end_date=NOW + timedelta(hours=24),
        booking_status=status,
        actual_return_date=actual_return_date,
        removed_from_shipment_at=removed_from_shipment_at,
    )


class TestStatusForPeriod:
    """Period-only status derivation and its boundaries."""

    def test_before_start_is_booked(self) -> None:
        """A period that has not started yet is BOOKED."""
        start = NOW + timedelta(hours=1)
        end = NOW + timedelta(hours=5)
        assert status_for_period(start, end, NOW) == ShipmentStatus.BOOKED

    def test_at_start_is_active(self) -> None:
        """The exact start instant is already ACTIVE."""
        assert (
            status_for_period(NOW, NOW + timedelta(hours=4), NOW)
            == ShipmentStatus.ACTIVE
        )

    def test_inside_period_is_active(self) -> None:
        """A moment strictly inside the period is ACTIVE."""
        assert (
            status_for_period(NOW - timedelta(hours=1), NOW + timedelta(hours=1), NOW)
            == ShipmentStatus.ACTIVE
        )

    def test_at_end_is_overdue(self) -> None:
        """The exact end instant is already OVERDUE."""
        assert (
            status_for_period(NOW - timedelta(hours=4), NOW, NOW)
            == ShipmentStatus.OVERDUE
        )

    def test_after_end_is_overdue(self) -> None:
        """A moment after the end is OVERDUE."""
        assert (
            status_for_period(NOW - timedelta(hours=5), NOW - timedelta(hours=1), NOW)
            == ShipmentStatus.OVERDUE
        )

    def test_uses_current_time_when_now_is_omitted(self) -> None:
        """Omitting now uses the current UTC clock."""
        real_now = datetime.now(timezone.utc)
        future = real_now + timedelta(days=1)
        assert (
            status_for_period(future, future + timedelta(days=1))
            == ShipmentStatus.BOOKED
        )
        past = real_now - timedelta(days=2)
        assert (
            status_for_period(past, real_now - timedelta(days=1))
            == ShipmentStatus.OVERDUE
        )


class TestLivePositionsAndClosure:
    """Live position filtering and closed-position predicate."""

    def test_excludes_removed_positions(self) -> None:
        """Positions with removed_from_shipment_at are not live."""
        live = _position()
        removed = _position(removed_from_shipment_at=NOW)
        assert live_positions([live, removed]) == [live]

    def test_closed_by_actual_return(self) -> None:
        """An actual return date closes a position."""
        assert is_position_closed(_position(actual_return_date=NOW)) is True

    def test_closed_by_completed_or_cancelled_booking_status(self) -> None:
        """COMPLETED and CANCELLED booking statuses close a position."""
        assert is_position_closed(_position(status=BookingStatus.COMPLETED))
        assert is_position_closed(_position(status=BookingStatus.CANCELLED))

    @pytest.mark.parametrize(
        'status',
        [
            BookingStatus.PENDING,
            BookingStatus.CONFIRMED,
            BookingStatus.ACTIVE,
            BookingStatus.OVERDUE,
        ],
    )
    def test_open_non_final_status_without_return(self, status: BookingStatus) -> None:
        """Non-final statuses without a return date stay open."""
        assert is_position_closed(_position(status=status)) is False


class TestComputeShipmentStatus:
    """Full status derivation from dates and live positions."""

    @pytest.mark.parametrize(
        ('start_offset', 'end_offset'),
        [(-48, -24), (-24, 24), (24, 48)],
    )
    def test_cancelled_is_sticky_for_any_period_and_positions(
        self, start_offset: int, end_offset: int
    ) -> None:
        """CANCELLED is never recalculated for any period or positions."""
        shipment = _shipment(
            status=ShipmentStatus.CANCELLED,
            start_offset_hours=start_offset,
            end_offset_hours=end_offset,
        )
        positions = [
            _position(
                status=BookingStatus.COMPLETED,
                actual_return_date=NOW,
            )
        ]
        assert (
            compute_shipment_status(shipment, positions, NOW)
            == ShipmentStatus.CANCELLED
        )

    @pytest.mark.parametrize(
        ('start_offset', 'end_offset'),
        [(-48, -24), (-24, 24), (24, 48)],
    )
    def test_no_live_positions_is_booked(
        self, start_offset: int, end_offset: int
    ) -> None:
        """An empty live set (including only removed positions) is BOOKED."""
        shipment = _shipment(
            status=ShipmentStatus.ACTIVE,
            start_offset_hours=start_offset,
            end_offset_hours=end_offset,
        )
        removed_returned = _position(
            status=BookingStatus.COMPLETED,
            actual_return_date=NOW,
            removed_from_shipment_at=NOW,
        )
        assert (
            compute_shipment_status(shipment, [removed_returned], NOW)
            == ShipmentStatus.BOOKED
        )
        assert compute_shipment_status(shipment, [], NOW) == ShipmentStatus.BOOKED

    def test_all_closed_without_return_follows_period(self) -> None:
        """Closed positions without any return fall back to the period status."""
        future = _shipment(start_offset_hours=24, end_offset_hours=48)
        current = _shipment(start_offset_hours=-24, end_offset_hours=24)
        past = _shipment(start_offset_hours=-48, end_offset_hours=-24)
        closed = [
            _position(status=BookingStatus.COMPLETED),
            _position(status=BookingStatus.CANCELLED),
        ]
        assert compute_shipment_status(future, closed, NOW) == ShipmentStatus.BOOKED
        assert compute_shipment_status(current, closed, NOW) == ShipmentStatus.ACTIVE
        assert compute_shipment_status(past, closed, NOW) == ShipmentStatus.OVERDUE

    @pytest.mark.parametrize(
        ('start_offset', 'end_offset', 'expected'),
        [
            (24, 48, ShipmentStatus.COMPLETED),
            (-24, 24, ShipmentStatus.COMPLETED),
            (-48, -24, ShipmentStatus.COMPLETED),
        ],
    )
    def test_all_closed_with_return_is_completed_regardless_of_dates(
        self, start_offset: int, end_offset: int, expected: ShipmentStatus
    ) -> None:
        """All closed with at least one return is COMPLETED for any dates."""
        shipment = _shipment(
            status=ShipmentStatus.ACTIVE,
            start_offset_hours=start_offset,
            end_offset_hours=end_offset,
        )
        returned = _position(
            status=BookingStatus.ACTIVE,
            actual_return_date=NOW,
        )
        cancelled = _position(status=BookingStatus.CANCELLED)
        assert compute_shipment_status(shipment, [returned, cancelled], NOW) == expected

    def test_booked_with_closed_returned_positions_is_completed(self) -> None:
        """A BOOKED shipment with closed returned positions is COMPLETED."""
        shipment = _shipment(
            status=ShipmentStatus.BOOKED,
            start_offset_hours=24,
            end_offset_hours=48,
        )
        returned = _position(status=BookingStatus.ACTIVE, actual_return_date=NOW)
        assert (
            compute_shipment_status(shipment, [returned], NOW)
            == ShipmentStatus.COMPLETED
        )

    def test_returned_non_final_position_counts_as_closed(self) -> None:
        """A non-final position with actual_return_date counts as closed."""
        shipment = _shipment(
            status=ShipmentStatus.ACTIVE,
            start_offset_hours=24,
            end_offset_hours=48,
        )
        returned = _position(
            status=BookingStatus.ACTIVE,
            actual_return_date=NOW,
        )
        assert (
            compute_shipment_status(shipment, [returned], NOW)
            == ShipmentStatus.COMPLETED
        )

    def test_open_live_position_keeps_date_based_status(self) -> None:
        """A single open live position prevents COMPLETED."""
        current = _shipment(
            status=ShipmentStatus.ACTIVE,
            start_offset_hours=-24,
            end_offset_hours=24,
        )
        positions = [
            _position(status=BookingStatus.ACTIVE, actual_return_date=NOW),
            _position(status=BookingStatus.CONFIRMED),
        ]
        assert compute_shipment_status(current, positions, NOW) == ShipmentStatus.ACTIVE

    def test_removed_open_position_does_not_block_completion(self) -> None:
        """A removed open position is ignored by the completion check."""
        shipment = _shipment(
            status=ShipmentStatus.ACTIVE,
            start_offset_hours=24,
            end_offset_hours=48,
        )
        returned = _position(
            status=BookingStatus.ACTIVE,
            actual_return_date=NOW,
        )
        removed_open = _position(
            status=BookingStatus.ACTIVE,
            removed_from_shipment_at=NOW,
        )
        assert (
            compute_shipment_status(shipment, [returned, removed_open], NOW)
            == ShipmentStatus.COMPLETED
        )
