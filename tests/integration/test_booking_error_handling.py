"""Integration tests for booking error handling."""

from datetime import datetime, timedelta, timezone
from typing import Any, Dict

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from backend.exceptions import (
    AvailabilityError,
    DateError,
    NotFoundError,
    ValidationError,
)
from backend.models import (
    BookingStatus,
    Client,
    Equipment,
    EquipmentStatus,
    PaymentStatus,
    Project,
    Shipment,
)
from backend.services import BookingService, EquipmentService
from tests.conftest import async_test


@pytest.fixture
def services(
    db_session: AsyncSession,
) -> Dict[str, Any]:
    """Create services for testing."""
    return {
        'booking': BookingService(db_session),
        'equipment': EquipmentService(db_session),
    }


class TestBookingErrorHandling:
    """Test error handling in booking system."""

    @async_test
    async def test_booking_invalid_dates(
        self,
        services: Dict[str, Any],
        test_client: Client,
        test_equipment: Equipment,
        test_project: Project,
        test_shipment: Shipment,
    ) -> None:
        """Test booking with invalid dates."""
        booking_service = services['booking']

        # Test with end date before start date
        start_date = datetime.now(timezone.utc) + timedelta(days=3)
        end_date = datetime.now(timezone.utc) + timedelta(days=1)

        with pytest.raises(DateError):
            await booking_service.create_booking(
                client_id=test_client.id,
                equipment_id=test_equipment.id,
                start_date=start_date,
                end_date=end_date,
                total_amount=300.0,
                deposit_amount=100.0,
                project_id=test_project.id,
                shipment_id=test_shipment.id,
            )

        # Test with start date in the past - now allowed
        start_date = datetime.now(timezone.utc) - timedelta(days=1)
        end_date = datetime.now(timezone.utc) + timedelta(days=3)

        # Past dates are now allowed, so this should succeed
        booking = await booking_service.create_booking(
            client_id=test_client.id,
            equipment_id=test_equipment.id,
            start_date=start_date,
            end_date=end_date,
            total_amount=300.0,
            deposit_amount=100.0,
            project_id=test_project.id,
            shipment_id=test_shipment.id,
        )

        # Verify booking was created successfully
        assert booking is not None
        assert booking.start_date == start_date

    @async_test
    async def test_booking_nonexistent_equipment(
        self,
        services: Dict[str, Any],
        test_client: Client,
        test_project: Project,
        test_shipment: Shipment,
    ) -> None:
        """Test booking with nonexistent equipment."""
        booking_service = services['booking']

        start_date = datetime.now(timezone.utc) + timedelta(days=1)
        end_date = start_date + timedelta(days=3)

        with pytest.raises(NotFoundError):
            await booking_service.create_booking(
                client_id=test_client.id,
                equipment_id=9999,  # Non-existent ID
                start_date=start_date,
                end_date=end_date,
                total_amount=300.0,
                deposit_amount=100.0,
                project_id=test_project.id,
                shipment_id=test_shipment.id,
            )

    @async_test
    async def test_booking_nonexistent_client(
        self,
        services: Dict[str, Any],
        test_equipment: Equipment,
        test_project: Project,
        test_shipment: Shipment,
    ) -> None:
        """client_id that differs from the project main client is rejected."""
        booking_service = services['booking']

        start_date = datetime.now(timezone.utc) + timedelta(days=1)
        end_date = start_date + timedelta(days=3)

        with pytest.raises(ValidationError):
            await booking_service.create_booking(
                client_id=9999,  # Not the project main client
                equipment_id=test_equipment.id,
                start_date=start_date,
                end_date=end_date,
                total_amount=300.0,
                deposit_amount=100.0,
                project_id=test_project.id,
                shipment_id=test_shipment.id,
            )

    @async_test
    async def test_booking_unavailable_equipment(
        self,
        services: Dict[str, Any],
        test_client: Client,
        test_equipment: Equipment,
        test_project: Project,
        test_shipment: Shipment,
    ) -> None:
        """Test booking equipment that is not available."""
        booking_service = services['booking']
        equipment_service = services['equipment']

        # Set equipment to maintenance
        await equipment_service.change_status(
            test_equipment.id,
            EquipmentStatus.MAINTENANCE,
        )

        start_date = datetime.now(timezone.utc) + timedelta(days=1)
        end_date = start_date + timedelta(days=3)

        with pytest.raises(AvailabilityError):
            await booking_service.create_booking(
                client_id=test_client.id,
                equipment_id=test_equipment.id,
                start_date=start_date,
                end_date=end_date,
                total_amount=300.0,
                deposit_amount=100.0,
                project_id=test_project.id,
                shipment_id=test_shipment.id,
            )

        # Set equipment back to available
        await equipment_service.change_status(
            test_equipment.id,
            EquipmentStatus.AVAILABLE,
        )

    @async_test
    async def test_booking_overlapping_dates(
        self,
        services: Dict[str, Any],
        test_client: Client,
        test_equipment: Equipment,
        test_project: Project,
        test_shipment: Shipment,
    ) -> None:
        """Test booking with overlapping dates."""
        booking_service = services['booking']

        # Create first booking
        start_date1 = datetime.now(timezone.utc) + timedelta(days=1)
        end_date1 = start_date1 + timedelta(days=3)
        booking1 = await booking_service.create_booking(
            client_id=test_client.id,
            equipment_id=test_equipment.id,
            start_date=start_date1,
            end_date=end_date1,
            total_amount=300.0,
            deposit_amount=100.0,
            project_id=test_project.id,
            shipment_id=test_shipment.id,
        )

        # Set payment status to PAID to make booking fully active and
        # affect availability
        await booking_service.update_booking(
            booking1.id,
            paid_amount=300.0,  # Full payment
        )
        await booking_service.change_payment_status(
            booking1.id,
            PaymentStatus.PAID,
        )

        # Try to create second booking with overlapping dates
        start_date2 = start_date1 + timedelta(days=1)  # Inside first booking period
        end_date2 = end_date1 + timedelta(days=1)  # Extends beyond first booking

        with pytest.raises(AvailabilityError):
            await booking_service.create_booking(
                client_id=test_client.id,
                equipment_id=test_equipment.id,
                start_date=start_date2,
                end_date=end_date2,
                total_amount=300.0,
                deposit_amount=100.0,
                project_id=test_project.id,
                shipment_id=test_shipment.id,
            )

        # Try another overlapping scenario - make sure start date is in the future
        # Just in the future
        start_date3 = datetime.now(timezone.utc) + timedelta(hours=1)
        # Ends during first booking
        end_date3 = start_date1 + timedelta(days=1)

        with pytest.raises(AvailabilityError):
            await booking_service.create_booking(
                client_id=test_client.id,
                equipment_id=test_equipment.id,
                start_date=start_date3,
                end_date=end_date3,
                total_amount=300.0,
                deposit_amount=100.0,
                project_id=test_project.id,
                shipment_id=test_shipment.id,
            )

    @async_test
    async def test_update_nonexistent_booking(self, services: Dict[str, Any]) -> None:
        """Test updating a nonexistent booking."""
        booking_service = services['booking']

        with pytest.raises(NotFoundError):
            await booking_service.update_booking(
                booking_id=9999,  # Non-existent ID
                notes='Updated notes',
            )

        with pytest.raises(NotFoundError):
            await booking_service.change_status(
                booking_id=9999,  # Non-existent ID
                new_status=BookingStatus.CONFIRMED,
            )

        with pytest.raises(NotFoundError):
            await booking_service.change_payment_status(
                booking_id=9999,  # Non-existent ID
                status=PaymentStatus.PAID,
            )

    @async_test
    async def test_delete_nonexistent_booking(self, services: Dict[str, Any]) -> None:
        """Test deleting a nonexistent booking."""
        booking_service = services['booking']

        with pytest.raises(NotFoundError):
            await booking_service.delete_booking(9999)
