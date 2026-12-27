"""Unit tests for ProjectService."""

from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from backend.exceptions import DateError, NotFoundError, ValidationError
from backend.models.client import Client
from backend.models.equipment import Equipment
from backend.models.project import Project, ProjectStatus
from backend.models.shipment import Shipment, ShipmentStatus
from backend.services.project import ProjectService


class TestProjectServiceCreateProject:
    """Test cases for ProjectService.create_project method."""

    @pytest.mark.asyncio
    async def test_create_project_success(
        self,
        db_session: AsyncSession,
        project_service: ProjectService,
        test_client: Client,
    ) -> None:
        """Test successful project creation."""
        # Arrange
        start_date = datetime.now(timezone.utc) + timedelta(days=1)
        end_date = start_date + timedelta(days=7)

        # Act
        result = await project_service.create_project(
            name='Test Project',
            client_id=test_client.id,
            start_date=start_date,
            end_date=end_date,
            description='Test description',
            notes='Test notes',
        )

        # Assert
        assert result is not None
        assert result.name == 'Test Project'
        assert result.client_id == test_client.id
        assert result.start_date == start_date
        assert result.end_date == end_date
        assert result.description == 'Test description'
        assert result.notes == 'Test notes'
        assert result.status == ProjectStatus.ACTIVE

    @pytest.mark.asyncio
    async def test_create_project_invalid_dates(
        self,
        db_session: AsyncSession,
        project_service: ProjectService,
        test_client: Client,
    ) -> None:
        """Test project creation with invalid dates (end_date before start_date)."""
        # Arrange
        start_date = datetime.now(timezone.utc) + timedelta(days=7)
        end_date = start_date - timedelta(days=1)  # Invalid: end before start

        # Act & Assert
        with pytest.raises(DateError):
            await project_service.create_project(
                name='Test Project',
                client_id=test_client.id,
                start_date=start_date,
                end_date=end_date,
            )

    @pytest.mark.asyncio
    async def test_create_project_client_not_found(
        self, db_session: AsyncSession, project_service: ProjectService
    ) -> None:
        """Test project creation with nonexistent client."""
        # Arrange
        start_date = datetime.now(timezone.utc) + timedelta(days=1)
        end_date = start_date + timedelta(days=7)

        # Act & Assert
        with pytest.raises(NotFoundError):
            await project_service.create_project(
                name='Test Project',
                client_id=99999,  # Nonexistent client
                start_date=start_date,
                end_date=end_date,
            )

    @pytest.mark.asyncio
    async def test_create_project_minimal_data(
        self,
        db_session: AsyncSession,
        project_service: ProjectService,
        test_client: Client,
    ) -> None:
        """Test project creation with minimal required data."""
        # Arrange
        start_date = datetime.now(timezone.utc) + timedelta(days=1)
        end_date = start_date + timedelta(days=7)

        # Act
        result = await project_service.create_project(
            name='Minimal Project',
            client_id=test_client.id,
            start_date=start_date,
            end_date=end_date,
        )

        # Assert
        assert result is not None
        assert result.name == 'Minimal Project'
        assert result.description is None
        assert result.notes is None
        assert result.status == ProjectStatus.ACTIVE


class TestProjectServiceCreateProjectWithBookings:
    """Test cases for ProjectService.create_project_with_bookings method."""

    @pytest.mark.asyncio
    async def test_create_project_with_bookings_success(
        self,
        db_session: AsyncSession,
        project_service: ProjectService,
        test_client: Client,
        test_equipment: Equipment,
    ) -> None:
        """Test successful project creation with bookings."""
        # Arrange
        start_date = datetime.now(timezone.utc) + timedelta(days=1)
        end_date = start_date + timedelta(days=7)

        bookings_data = [
            {
                'equipment_id': test_equipment.id,
                'start_date': start_date,
                'end_date': end_date,
                'quantity': 1,
            }
        ]

        # Act
        result = await project_service.create_project_with_bookings(
            name='Project with Bookings',
            client_id=test_client.id,
            start_date=start_date,
            end_date=end_date,
            bookings=bookings_data,
            description='Test project with bookings',
        )

        # Assert
        assert result is not None
        assert result.name == 'Project with Bookings'
        assert result.client_id == test_client.id
        assert result.status == ProjectStatus.ACTIVE
        assert len(result.bookings) >= 1

        # Verify booking details
        booking = result.bookings[0]
        assert booking.equipment_id == test_equipment.id
        assert booking.project_id == result.id

    @pytest.mark.asyncio
    async def test_create_project_with_bookings_no_bookings(
        self,
        db_session: AsyncSession,
        project_service: ProjectService,
        test_client: Client,
    ) -> None:
        """Test project creation with empty bookings list."""
        # Arrange
        start_date = datetime.now(timezone.utc) + timedelta(days=1)
        end_date = start_date + timedelta(days=7)

        # Act
        result = await project_service.create_project_with_bookings(
            name='Project with No Bookings',
            client_id=test_client.id,
            start_date=start_date,
            end_date=end_date,
            bookings=[],
        )

        # Assert
        assert result is not None
        assert result.name == 'Project with No Bookings'
        assert result.status == ProjectStatus.ACTIVE
        assert len(result.bookings) == 0

    @pytest.mark.asyncio
    async def test_create_project_with_bookings_invalid_equipment(
        self,
        db_session: AsyncSession,
        project_service: ProjectService,
        test_client: Client,
    ) -> None:
        """Unknown equipment rolls back the whole project creation."""
        # Arrange
        start_date = datetime.now(timezone.utc) + timedelta(days=1)
        end_date = start_date + timedelta(days=7)

        bookings_data = [
            {
                'equipment_id': 99999,  # Nonexistent equipment
                'start_date': start_date,
                'end_date': end_date,
            }
        ]

        # Act & Assert
        with pytest.raises(NotFoundError):
            await project_service.create_project_with_bookings(
                name='Project with Invalid Equipment',
                client_id=test_client.id,
                start_date=start_date,
                end_date=end_date,
                bookings=bookings_data,
            )

        projects, _ = await project_service.get_projects(
            query='Project with Invalid Equipment'
        )
        assert projects == []

    @pytest.mark.asyncio
    async def test_create_project_with_bookings_mixed_success_failure(
        self,
        db_session: AsyncSession,
        project_service: ProjectService,
        test_client: Client,
        test_equipment: Equipment,
    ) -> None:
        """Any position error rolls back the project, shipment and all bookings."""
        # Arrange
        start_date = datetime.now(timezone.utc) + timedelta(days=1)
        end_date = start_date + timedelta(days=7)

        bookings_data = [
            {
                'equipment_id': test_equipment.id,  # Valid
                'start_date': start_date,
                'end_date': end_date,
            },
            {
                'equipment_id': 99999,  # Invalid
                'start_date': start_date,
                'end_date': end_date,
            },
        ]

        # Act & Assert
        with pytest.raises(NotFoundError):
            await project_service.create_project_with_bookings(
                name='Project with Mixed Bookings',
                client_id=test_client.id,
                start_date=start_date,
                end_date=end_date,
                bookings=bookings_data,
            )

        projects, _ = await project_service.get_projects(
            query='Project with Mixed Bookings'
        )
        assert projects == []

    @pytest.mark.asyncio
    async def test_create_project_with_bookings_invalid_booking_dates(
        self,
        db_session: AsyncSession,
        project_service: ProjectService,
        test_client: Client,
        test_equipment: Equipment,
    ) -> None:
        """Invalid booking dates are rejected before any writes."""
        # Arrange
        start_date = datetime.now(timezone.utc) + timedelta(days=1)
        end_date = start_date + timedelta(days=7)

        bookings_data = [
            {
                'equipment_id': test_equipment.id,
                'start_date': 'invalid_date',  # Invalid date format
                'end_date': end_date,
            }
        ]

        # Act & Assert
        with pytest.raises(ValidationError):
            await project_service.create_project_with_bookings(
                name='Project with Invalid Booking Dates',
                client_id=test_client.id,
                start_date=start_date,
                end_date=end_date,
                bookings=bookings_data,
            )

        projects, _ = await project_service.get_projects(
            query='Project with Invalid Booking Dates'
        )
        assert projects == []

    @pytest.mark.asyncio
    async def test_create_project_completed_with_bookings_is_rejected(
        self,
        db_session: AsyncSession,
        project_service: ProjectService,
        test_client: Client,
        test_equipment: Equipment,
    ) -> None:
        """A project with positions creates an unfinished shipment."""
        start_date = datetime.now(timezone.utc) + timedelta(days=1)
        end_date = start_date + timedelta(days=7)

        with pytest.raises(ValidationError, match='Нельзя завершить проект'):
            await project_service.create_project_with_bookings(
                name='Completed with positions',
                client_id=test_client.id,
                start_date=start_date,
                end_date=end_date,
                bookings=[
                    {
                        'equipment_id': test_equipment.id,
                        'start_date': start_date,
                        'end_date': end_date,
                    }
                ],
                status=ProjectStatus.COMPLETED,
            )

        projects, _ = await project_service.get_projects(
            query='Completed with positions'
        )
        assert projects == []

    @pytest.mark.asyncio
    async def test_create_project_completed_without_bookings_is_allowed(
        self,
        db_session: AsyncSession,
        project_service: ProjectService,
        test_client: Client,
    ) -> None:
        """An empty project can start COMPLETED."""
        result = await project_service.create_project_with_bookings(
            name='Completed empty project',
            client_id=test_client.id,
            bookings=[],
            status=ProjectStatus.COMPLETED,
        )

        assert result.status == ProjectStatus.COMPLETED


class TestProjectServiceGetProject:
    """Test cases for ProjectService.get_project method."""

    @pytest.mark.asyncio
    async def test_get_project_existing(
        self,
        db_session: AsyncSession,
        project_service: ProjectService,
        test_project: Project,
    ) -> None:
        """Test getting existing project."""
        # Act
        result = await project_service.get_project(test_project.id)

        # Assert
        assert result is not None
        assert result.id == test_project.id
        assert result.name == test_project.name

    @pytest.mark.asyncio
    async def test_get_project_nonexistent(
        self, db_session: AsyncSession, project_service: ProjectService
    ) -> None:
        """Test getting nonexistent project."""
        # Act & Assert
        with pytest.raises(NotFoundError):
            await project_service.get_project(99999)

    @pytest.mark.asyncio
    async def test_get_project_with_bookings(
        self,
        db_session: AsyncSession,
        project_service: ProjectService,
        test_project: Project,
    ) -> None:
        """Test getting project with bookings."""
        # Act
        result = await project_service.get_project(test_project.id, with_bookings=True)

        # Assert
        assert result is not None
        assert result.id == test_project.id
        assert hasattr(result, 'bookings')


class TestProjectServiceUpdateProject:
    """Test cases for ProjectService.update_project method."""

    @pytest.mark.asyncio
    async def test_update_project_success(
        self,
        db_session: AsyncSession,
        project_service: ProjectService,
        test_project: Project,
    ) -> None:
        """Test successful project update."""
        # Act
        result = await project_service.update_project(
            test_project.id,
            name='Updated Project Name',
            description='Updated description',
            notes='Updated notes',
        )

        # Assert
        assert result is not None
        assert result.id == test_project.id
        assert result.name == 'Updated Project Name'
        assert result.description == 'Updated description'
        assert result.notes == 'Updated notes'

    @pytest.mark.asyncio
    async def test_update_project_nonexistent(
        self, db_session: AsyncSession, project_service: ProjectService
    ) -> None:
        """Test updating nonexistent project."""
        # Act & Assert
        with pytest.raises(NotFoundError):
            await project_service.update_project(99999, name='Updated Name')

    @pytest.mark.asyncio
    async def test_update_project_invalid_dates(
        self,
        db_session: AsyncSession,
        project_service: ProjectService,
        test_project: Project,
    ) -> None:
        """Test updating project with invalid dates."""
        # Arrange
        assert test_project.end_date is not None
        invalid_start_date = test_project.end_date + timedelta(days=1)

        # Act & Assert
        with pytest.raises(DateError):
            await project_service.update_project(
                test_project.id, start_date=invalid_start_date
            )

    @pytest.mark.asyncio
    async def test_update_project_nonexistent_client(
        self,
        db_session: AsyncSession,
        project_service: ProjectService,
        test_project: Project,
    ) -> None:
        """Test updating project with nonexistent client."""
        # Act & Assert
        with pytest.raises(NotFoundError):
            await project_service.update_project(test_project.id, client_id=99999)

    @pytest.mark.asyncio
    async def test_update_project_partial_update(
        self,
        db_session: AsyncSession,
        project_service: ProjectService,
        test_project: Project,
    ) -> None:
        """Test partial project update (only some fields)."""
        # Arrange
        original_description = test_project.description

        # Act
        result = await project_service.update_project(
            test_project.id, name='Only Name Updated'
        )

        # Assert
        assert result is not None
        assert result.name == 'Only Name Updated'
        assert result.description == original_description  # Should remain unchanged

    @pytest.mark.asyncio
    async def test_update_project_manual_tails_and_back_with_unfinished_shipment(
        self,
        project_service: ProjectService,
        test_project: Project,
        test_shipment: Shipment,
    ) -> None:
        """Manual TAILS transition ignores unfinished shipments and is reversible."""
        assert test_shipment.status == ShipmentStatus.BOOKED
        assert test_project.status == ProjectStatus.ACTIVE

        tails = await project_service.update_project(
            test_project.id, status=ProjectStatus.TAILS
        )
        assert tails.status == ProjectStatus.TAILS

        active = await project_service.update_project(
            test_project.id, status=ProjectStatus.ACTIVE
        )
        assert active.status == ProjectStatus.ACTIVE

    @pytest.mark.asyncio
    @pytest.mark.parametrize(
        'shipment_status',
        [ShipmentStatus.BOOKED, ShipmentStatus.ACTIVE, ShipmentStatus.OVERDUE],
    )
    async def test_update_project_to_completed_blocked_by_unfinished_shipment(
        self,
        db_session: AsyncSession,
        project_service: ProjectService,
        test_project: Project,
        test_shipment: Shipment,
        shipment_status: ShipmentStatus,
    ) -> None:
        """Completion is rejected while a live shipment is unfinished."""
        test_shipment.status = shipment_status
        await db_session.commit()

        with pytest.raises(
            ValidationError,
            match='Нельзя завершить проект: есть незавершённые отгрузки',
        ):
            await project_service.update_project(
                test_project.id, status=ProjectStatus.COMPLETED
            )

        await db_session.refresh(test_project)
        assert test_project.status == ProjectStatus.ACTIVE
        await db_session.refresh(test_shipment)
        assert test_shipment.status == shipment_status

    @pytest.mark.asyncio
    @pytest.mark.parametrize(
        'shipment_status,deleted',
        [
            (ShipmentStatus.COMPLETED, False),
            (ShipmentStatus.CANCELLED, False),
            (ShipmentStatus.BOOKED, True),
            (ShipmentStatus.ACTIVE, True),
            (ShipmentStatus.OVERDUE, True),
        ],
    )
    async def test_update_project_to_completed_allowed_for_closed_or_deleted_shipments(
        self,
        db_session: AsyncSession,
        project_service: ProjectService,
        test_project: Project,
        test_shipment: Shipment,
        shipment_status: ShipmentStatus,
        deleted: bool,
    ) -> None:
        """Closed and deleted shipments do not block completion."""
        test_shipment.status = shipment_status
        if deleted:
            test_shipment.deleted_at = datetime.now(timezone.utc)
        await db_session.commit()

        result = await project_service.update_project(
            test_project.id, status=ProjectStatus.COMPLETED
        )

        assert result.status == ProjectStatus.COMPLETED

    @pytest.mark.asyncio
    async def test_update_project_resaving_completed_is_not_blocked(
        self,
        db_session: AsyncSession,
        project_service: ProjectService,
        test_project: Project,
        test_shipment: Shipment,
    ) -> None:
        """Re-saving an already COMPLETED project does not raise a false error."""
        assert test_shipment.status == ShipmentStatus.BOOKED
        test_project.status = ProjectStatus.COMPLETED
        await db_session.commit()

        result = await project_service.update_project(
            test_project.id, status=ProjectStatus.COMPLETED
        )

        assert result.status == ProjectStatus.COMPLETED


class TestProjectServiceDeleteProject:
    """Test cases for ProjectService.delete_project method."""

    @pytest.mark.asyncio
    async def test_delete_project_success(
        self,
        db_session: AsyncSession,
        project_service: ProjectService,
        test_client: Client,
    ) -> None:
        """Test successful project deletion."""
        # Arrange - create a project specifically for deletion
        start_date = datetime.now(timezone.utc) + timedelta(days=1)
        end_date = start_date + timedelta(days=7)

        project = await project_service.create_project(
            name='Project to Delete',
            client_id=test_client.id,
            start_date=start_date,
            end_date=end_date,
        )

        # Act
        result = await project_service.delete_project(project.id)

        # Assert
        assert result is True

        # Verify project is deleted
        with pytest.raises(NotFoundError):
            await project_service.get_project(project.id)

    @pytest.mark.asyncio
    async def test_delete_project_nonexistent(
        self, db_session: AsyncSession, project_service: ProjectService
    ) -> None:
        """Test deleting nonexistent project."""
        # Act & Assert
        with pytest.raises(NotFoundError):
            await project_service.delete_project(99999)


class TestProjectServiceGetProjects:
    """Test cases for ProjectService.get_projects method."""

    @pytest.mark.asyncio
    async def test_get_projects_success(
        self,
        db_session: AsyncSession,
        project_service: ProjectService,
        test_project: Project,
    ) -> None:
        """Test getting projects list."""
        # Act
        projects, total = await project_service.get_projects()

        # Assert
        assert isinstance(projects, list)
        assert total >= 1
        assert any(p.id == test_project.id for p in projects)

    @pytest.mark.asyncio
    async def test_get_projects_with_filters(
        self,
        db_session: AsyncSession,
        project_service: ProjectService,
        test_project: Project,
        test_client: Client,
    ) -> None:
        """Test getting projects with filters."""
        # Act
        projects, total = await project_service.get_projects(
            client_id=test_client.id, status=ProjectStatus.ACTIVE, limit=10, offset=0
        )

        # Assert
        assert isinstance(projects, list)
        assert all(p.client_id == test_client.id for p in projects)
        assert all(p.status == ProjectStatus.ACTIVE for p in projects)


class TestProjectServiceGetProjectAsDict:
    """Test cases for ProjectService.get_project_as_dict method."""

    @pytest.mark.asyncio
    async def test_get_project_as_dict_success(
        self,
        db_session: AsyncSession,
        project_service: ProjectService,
        test_project: Project,
    ) -> None:
        """Test getting project as dictionary."""
        # Act
        result = await project_service.get_project_as_dict(test_project.id)

        # Assert
        assert isinstance(result, dict)
        assert result['id'] == test_project.id
        assert result['name'] == test_project.name
        assert 'client' in result
        assert 'bookings' in result

    @pytest.mark.asyncio
    async def test_get_project_as_dict_nonexistent(
        self, db_session: AsyncSession, project_service: ProjectService
    ) -> None:
        """Test getting nonexistent project as dictionary."""
        # Act & Assert
        with pytest.raises(NotFoundError):
            await project_service.get_project_as_dict(99999)
