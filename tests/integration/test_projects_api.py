"""Integration tests for Projects API endpoints."""

from datetime import datetime, timedelta, timezone
from uuid import uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from backend.models.booking import Booking, BookingStatus, PaymentStatus
from backend.models.client import Client
from backend.models.equipment import Equipment, EquipmentStatus
from backend.models.project import Project, ProjectPaymentStatus, ProjectStatus
from backend.models.shipment import Shipment, ShipmentStatus
from backend.repositories import BookingRepository, ProjectRepository


class TestProjectsAPIGet:
    """Test cases for GET /api/v1/projects endpoints."""

    @pytest.mark.asyncio
    async def test_get_projects_list_success(
        self, async_client: AsyncClient, test_project: Project
    ) -> None:
        """Test getting projects list."""
        # Act
        response = await async_client.get('/api/v1/projects/')

        # Assert
        assert response.status_code == 200
        data = response.json()
        assert isinstance(data, list)
        assert len(data) >= 1

        # Check if our test project is in the list
        project_ids = [item['id'] for item in data]
        assert test_project.id in project_ids

    @pytest.mark.asyncio
    async def test_get_projects_list_with_pagination(
        self, async_client: AsyncClient, test_project: Project
    ) -> None:
        """Test getting projects list with pagination."""
        # Act
        response = await async_client.get('/api/v1/projects/?limit=10&offset=0')

        # Assert
        assert response.status_code == 200
        data = response.json()
        assert isinstance(data, list)
        assert len(data) <= 10

    @pytest.mark.asyncio
    async def test_get_projects_list_with_client_filter(
        self,
        async_client: AsyncClient,
        db_session: AsyncSession,
        test_project: Project,
        test_client: Client,
    ) -> None:
        """Filter by main client or by a non-deleted shipment contact."""
        # Act
        url = f'/api/v1/projects/?client_id={test_client.id}'
        response = await async_client.get(url)

        # Assert
        assert response.status_code == 200
        data = response.json()
        assert isinstance(data, list)
        ids = [item['id'] for item in data]
        assert len(ids) == len(set(ids))
        assert test_project.id in ids

        # Each returned project matches by its main client or a live contact.
        for item in data:
            if item['client_id'] == test_client.id:
                continue
            shipment_result = await db_session.execute(
                select(Shipment.id).where(
                    Shipment.project_id == item['id'],
                    Shipment.contact_client_id == test_client.id,
                    Shipment.deleted_at.is_(None),
                )
            )
            assert shipment_result.scalar_one_or_none() is not None

    @pytest.mark.asyncio
    async def test_get_projects_list_with_status_filter(
        self, async_client: AsyncClient, test_project: Project
    ) -> None:
        """Test getting projects list filtered by status."""
        # Act
        response = await async_client.get('/api/v1/projects/?project_status=ACTIVE')

        # Assert
        assert response.status_code == 200
        data = response.json()
        assert isinstance(data, list)

        # All projects should have ACTIVE status
        for item in data:
            assert item['status'] == 'ACTIVE'

    @pytest.mark.asyncio
    async def test_get_project_by_id_success(
        self, async_client: AsyncClient, test_project: Project
    ) -> None:
        """Test getting specific project by ID."""
        # Act
        response = await async_client.get(f'/api/v1/projects/{test_project.id}')

        # Assert
        assert response.status_code == 200
        data = response.json()
        assert data['id'] == test_project.id
        assert data['name'] == test_project.name
        assert data['client_id'] == test_project.client_id
        assert data['status'] == test_project.status.value
        assert 'created_at' in data
        assert 'updated_at' in data

    @pytest.mark.asyncio
    async def test_get_project_by_id_not_found(self, async_client: AsyncClient) -> None:
        """Test getting nonexistent project by ID."""
        # Act
        response = await async_client.get('/api/v1/projects/99999')

        # Assert
        assert response.status_code == 404
        data = response.json()
        assert 'detail' in data


class TestProjectsAPIPost:
    """Test cases for POST /api/v1/projects endpoints."""

    @pytest.mark.asyncio
    async def test_create_project_success(
        self, async_client: AsyncClient, test_client: Client
    ) -> None:
        """Test successful project creation."""
        # Arrange
        start_date = datetime.now(timezone.utc) + timedelta(days=1)
        end_date = start_date + timedelta(days=7)

        project_data = {
            'name': 'API Test Project',
            'description': 'Project created via API test',
            'client_id': test_client.id,
            'start_date': start_date.isoformat(),
            'end_date': end_date.isoformat(),
            'notes': 'Test notes',
        }

        # Act
        response = await async_client.post('/api/v1/projects/', json=project_data)

        # Assert
        assert response.status_code == 201
        data = response.json()
        assert data['name'] == 'API Test Project'
        assert data['description'] == 'Project created via API test'
        assert data['client_id'] == test_client.id
        assert data['status'] == 'ACTIVE'
        assert data['notes'] == 'Test notes'
        assert 'id' in data
        assert 'created_at' in data

    @pytest.mark.asyncio
    async def test_create_project_with_bookings_success(
        self, async_client: AsyncClient, test_client: Client, test_equipment: Equipment
    ) -> None:
        """Test successful project creation with bookings."""
        # Arrange
        start_date = datetime.now(timezone.utc) + timedelta(days=1)
        end_date = start_date + timedelta(days=7)

        project_data = {
            'name': 'Project with Bookings API Test',
            'client_id': test_client.id,
            'start_date': start_date.isoformat(),
            'end_date': end_date.isoformat(),
            'bookings': [
                {
                    'equipment_id': test_equipment.id,
                    'start_date': start_date.isoformat(),
                    'end_date': end_date.isoformat(),
                    'quantity': 1,
                }
            ],
        }

        # Act
        response = await async_client.post('/api/v1/projects/', json=project_data)

        # Assert
        assert response.status_code == 201
        data = response.json()
        assert data['name'] == 'Project with Bookings API Test'
        assert data['client_id'] == test_client.id
        # Check if project was created with bookings
        assert 'id' in data

    @pytest.mark.asyncio
    async def test_create_project_invalid_data(self, async_client: AsyncClient) -> None:
        """Test project creation with invalid data."""
        # Arrange
        invalid_project_data = {
            'name': '',  # Empty name
            'client_id': 99999,  # Nonexistent client
            'start_date': 'invalid_date',
            'end_date': 'invalid_date',
        }

        # Act
        url = '/api/v1/projects/'
        response = await async_client.post(url, json=invalid_project_data)

        # Assert
        assert response.status_code == 400  # Bad request for invalid data

    @pytest.mark.asyncio
    async def test_create_project_invalid_dates(
        self, async_client: AsyncClient, test_client: Client
    ) -> None:
        """Test project creation with invalid dates."""
        # Arrange
        start_date = datetime.now(timezone.utc) + timedelta(days=7)
        end_date = start_date - timedelta(days=1)  # End before start

        project_data = {
            'name': 'Invalid Dates Project',
            'client_id': test_client.id,
            'start_date': start_date.isoformat(),
            'end_date': end_date.isoformat(),
        }

        # Act
        response = await async_client.post('/api/v1/projects/', json=project_data)

        # Assert
        assert response.status_code == 400  # Bad request
        data = response.json()
        assert 'detail' in data

    @pytest.mark.asyncio
    async def test_create_project_nonexistent_client(
        self, async_client: AsyncClient
    ) -> None:
        """Test project creation with nonexistent client."""
        # Arrange
        start_date = datetime.now(timezone.utc) + timedelta(days=1)
        end_date = start_date + timedelta(days=7)

        project_data = {
            'name': 'Project with Invalid Client',
            'client_id': 99999,  # Nonexistent client
            'start_date': start_date.isoformat(),
            'end_date': end_date.isoformat(),
        }

        # Act
        response = await async_client.post('/api/v1/projects/', json=project_data)

        # Assert
        assert response.status_code == 404  # Not found
        data = response.json()
        assert 'detail' in data


class TestProjectsAPIPut:
    """Test cases for PUT /api/v1/projects/{id} endpoints."""

    @pytest.mark.asyncio
    async def test_update_project_success(
        self, async_client: AsyncClient, test_project: Project, test_client: Client
    ) -> None:
        """Test successful project update."""
        # Arrange
        start_date = datetime.now(timezone.utc) + timedelta(days=2)
        end_date = start_date + timedelta(days=10)

        update_data = {
            'name': 'Updated Project Name',
            'description': 'Updated description',
            'client_id': test_client.id,
            'start_date': start_date.isoformat(),
            'end_date': end_date.isoformat(),
            'status': 'ACTIVE',
            'notes': 'Updated notes',
        }

        # Act
        response = await async_client.put(
            f'/api/v1/projects/{test_project.id}', json=update_data
        )

        # Assert
        assert response.status_code == 200
        data = response.json()
        assert data['id'] == test_project.id
        assert data['name'] == 'Updated Project Name'
        assert data['description'] == 'Updated description'
        assert data['status'] == 'ACTIVE'
        assert data['notes'] == 'Updated notes'

    @pytest.mark.asyncio
    async def test_update_project_not_found(
        self, async_client: AsyncClient, test_client: Client
    ) -> None:
        """Test updating nonexistent project."""
        # Arrange
        start_date = datetime.now(timezone.utc) + timedelta(days=1)
        end_date = start_date + timedelta(days=7)

        update_data = {
            'name': 'Updated Name',
            'client_id': test_client.id,
            'start_date': start_date.isoformat(),
            'end_date': end_date.isoformat(),
        }

        # Act
        response = await async_client.put('/api/v1/projects/99999', json=update_data)

        # Assert
        assert response.status_code == 404
        data = response.json()
        assert 'detail' in data

    @pytest.mark.asyncio
    async def test_update_project_invalid_dates(
        self, async_client: AsyncClient, test_project: Project, test_client: Client
    ) -> None:
        """Test updating project with invalid dates."""
        # Arrange
        start_date = datetime.now(timezone.utc) + timedelta(days=7)
        end_date = start_date - timedelta(days=1)  # End before start

        update_data = {
            'name': 'Updated Name',
            'client_id': test_client.id,
            'start_date': start_date.isoformat(),
            'end_date': end_date.isoformat(),
        }

        # Act
        response = await async_client.put(
            f'/api/v1/projects/{test_project.id}', json=update_data
        )

        # Assert
        assert response.status_code == 400  # Bad request
        data = response.json()
        assert 'detail' in data


class TestProjectsAPIPatch:
    """Test cases for PATCH /api/v1/projects/{id} endpoints."""

    @pytest.mark.asyncio
    async def test_partial_update_project_success(
        self, async_client: AsyncClient, test_project: Project
    ) -> None:
        """Test successful partial project update."""
        # Arrange
        update_data = {'name': 'Partially Updated Name', 'status': 'ACTIVE'}

        # Act
        response = await async_client.patch(
            f'/api/v1/projects/{test_project.id}', json=update_data
        )

        # Assert
        assert response.status_code == 200
        data = response.json()
        assert data['id'] == test_project.id
        assert data['name'] == 'Partially Updated Name'
        assert data['status'] == 'ACTIVE'
        # Other fields should remain unchanged

    @pytest.mark.asyncio
    async def test_partial_update_project_not_found(
        self, async_client: AsyncClient
    ) -> None:
        """Test partial update of nonexistent project."""
        # Arrange
        update_data = {'name': 'Updated Name'}

        # Act
        response = await async_client.patch('/api/v1/projects/99999', json=update_data)

        # Assert
        assert response.status_code == 404
        data = response.json()
        assert 'detail' in data


class TestProjectsAPIDelete:
    """Test cases for DELETE /api/v1/projects/{id} endpoints."""

    @pytest.mark.asyncio
    async def test_delete_project_success(
        self, async_client: AsyncClient, db_session: AsyncSession, test_client: Client
    ) -> None:
        """Test successful project deletion."""
        # Arrange - create a project specifically for deletion
        start_date = datetime.now(timezone.utc) + timedelta(days=1)
        end_date = start_date + timedelta(days=7)

        project = Project(
            name='Project to Delete via API',
            client_id=test_client.id,
            start_date=start_date,
            end_date=end_date,
        )
        db_session.add(project)
        await db_session.commit()
        await db_session.refresh(project)

        # Act
        response = await async_client.delete(f'/api/v1/projects/{project.id}')

        # Assert
        assert response.status_code == 200  # Returns boolean, not 204
        data = response.json()
        assert data is True  # Should return True for successful deletion

    @pytest.mark.asyncio
    async def test_delete_project_not_found(self, async_client: AsyncClient) -> None:
        """Test deleting nonexistent project."""
        # Act
        response = await async_client.delete('/api/v1/projects/99999')

        # Assert
        assert response.status_code == 404
        data = response.json()
        assert 'detail' in data


class TestProjectsAPIBookings:
    """Test cases for project bookings management endpoints."""

    @pytest.mark.asyncio
    async def test_get_project_bookings(
        self, async_client: AsyncClient, test_project: Project
    ) -> None:
        """Test getting project bookings."""
        # Act
        url = f'/api/v1/projects/{test_project.id}/bookings'
        response = await async_client.get(url)

        # Assert
        assert response.status_code == 200
        data = response.json()
        assert isinstance(data, list)
        # Bookings list might be empty, which is fine

    @pytest.mark.asyncio
    async def test_get_project_print_data_removed(
        self, async_client: AsyncClient, test_project: Project
    ) -> None:
        """Old project-level print endpoint is removed in story 2."""
        response = await async_client.get(f'/api/v1/projects/{test_project.id}/print')
        assert response.status_code == 404


class TestProjectsAPIValidation:
    """Test cases for input validation."""

    @pytest.mark.asyncio
    async def test_create_project_missing_required_fields(
        self, async_client: AsyncClient
    ) -> None:
        """Test project creation with missing required fields."""
        # Arrange
        invalid_data = {
            'description': 'Missing required fields'
            # Missing: name, client_id, start_date, end_date
        }

        # Act
        response = await async_client.post('/api/v1/projects/', json=invalid_data)

        # Assert
        assert response.status_code == 400  # Bad request for missing fields
        data = response.json()
        assert 'detail' in data

    @pytest.mark.asyncio
    async def test_create_project_invalid_field_types(
        self, async_client: AsyncClient
    ) -> None:
        """Test project creation with invalid field types."""
        # Arrange
        invalid_data = {
            'name': 123,  # Should be string
            'client_id': 'not_a_number',  # Should be integer
            'start_date': 'not_a_date',  # Should be datetime
            'end_date': 'not_a_date',  # Should be datetime
        }

        # Act
        response = await async_client.post('/api/v1/projects/', json=invalid_data)

        # Assert
        assert response.status_code == 400  # Bad request for invalid types


class TestProjectPaymentStatusAPI:
    """Test cases for project payment status endpoints."""

    @pytest.mark.asyncio
    async def test_get_project_includes_payment_status(
        self, async_client: AsyncClient, test_project: Project
    ) -> None:
        """Test that GET project returns payment_status field."""
        # Act
        response = await async_client.get(f'/api/v1/projects/{test_project.id}')

        # Assert
        assert response.status_code == 200
        data = response.json()
        assert 'payment_status' in data
        assert data['payment_status'] == 'UNPAID'  # Default value

    @pytest.mark.asyncio
    async def test_update_payment_status_success(
        self, async_client: AsyncClient, test_project: Project
    ) -> None:
        """Test successful payment status update with valid captcha."""
        # Arrange
        update_data = {
            'payment_status': 'PAID',
            'captcha_code': '0990',  # Default captcha code
        }

        # Act
        response = await async_client.patch(
            f'/api/v1/projects/{test_project.id}/payment-status', json=update_data
        )

        # Assert
        assert response.status_code == 200
        data = response.json()
        assert data['id'] == test_project.id
        assert data['payment_status'] == 'PAID'

    @pytest.mark.asyncio
    async def test_update_payment_status_invalid_captcha(
        self, async_client: AsyncClient, test_project: Project
    ) -> None:
        """Test payment status update with invalid captcha returns 400."""
        # Arrange
        update_data = {
            'payment_status': 'PAID',
            'captcha_code': '1234',  # Wrong captcha code
        }

        # Act
        response = await async_client.patch(
            f'/api/v1/projects/{test_project.id}/payment-status', json=update_data
        )

        # Assert
        assert response.status_code == 400
        assert response.headers.get('X-Error-Type') == 'CAPTCHA_ERROR'

    @pytest.mark.asyncio
    async def test_update_payment_status_partially_paid(
        self, async_client: AsyncClient, test_project: Project
    ) -> None:
        """Test updating payment status to PARTIALLY_PAID."""
        # Arrange
        update_data = {'payment_status': 'PARTIALLY_PAID', 'captcha_code': '0990'}

        # Act
        response = await async_client.patch(
            f'/api/v1/projects/{test_project.id}/payment-status', json=update_data
        )

        # Assert
        assert response.status_code == 200
        data = response.json()
        assert data['payment_status'] == 'PARTIALLY_PAID'

    @pytest.mark.asyncio
    async def test_update_payment_status_project_not_found(
        self, async_client: AsyncClient
    ) -> None:
        """Test payment status update for nonexistent project returns 404."""
        # Arrange
        update_data = {'payment_status': 'PAID', 'captcha_code': '0990'}

        # Act
        response = await async_client.patch(
            '/api/v1/projects/99999/payment-status', json=update_data
        )

        # Assert
        assert response.status_code == 404

    @pytest.mark.asyncio
    async def test_update_payment_status_invalid_captcha_format(
        self, async_client: AsyncClient, test_project: Project
    ) -> None:
        """Test payment status update with invalid captcha format."""
        # Arrange
        update_data = {
            'payment_status': 'PAID',
            'captcha_code': '12',  # Too short, should be 4 digits
        }

        # Act
        response = await async_client.patch(
            f'/api/v1/projects/{test_project.id}/payment-status', json=update_data
        )

        # Assert
        assert response.status_code == 400

    @pytest.mark.asyncio
    async def test_projects_list_includes_payment_status(
        self, async_client: AsyncClient, test_project: Project
    ) -> None:
        """Test that projects list includes payment_status field."""
        # Act
        response = await async_client.get('/api/v1/projects/')

        # Assert
        assert response.status_code == 200
        data = response.json()
        assert isinstance(data, list)
        if len(data) > 0:
            # Find our test project and verify it has payment_status
            for project in data:
                if project['id'] == test_project.id:
                    assert 'payment_status' in project
                    break

    @pytest.mark.asyncio
    async def test_paginated_projects_includes_payment_status(
        self, async_client: AsyncClient, test_project: Project
    ) -> None:
        """Test that paginated projects endpoint includes payment_status."""
        # Act
        response = await async_client.get('/api/v1/projects/paginated?page=1&size=20')

        # Assert
        assert response.status_code == 200
        data = response.json()
        assert 'items' in data
        if len(data['items']) > 0:
            # Check that payment_status is included in response
            for project in data['items']:
                assert 'payment_status' in project


class TestProjectBookingSortPath:
    """Tests for the ordering key exposed on project bookings."""

    @pytest.mark.asyncio
    async def test_booking_response_carries_sort_path(
        self,
        async_client: AsyncClient,
        test_client: Client,
        test_equipment: Equipment,
    ) -> None:
        """Test that a booking exposes its category ancestry.

        The project page sorts by this key to match the print form; without it
        the client can only sort by the leaf category name, which ignores the
        category tree.
        """
        start_date = datetime.now(timezone.utc) + timedelta(days=1)
        end_date = start_date + timedelta(days=7)

        create_response = await async_client.post(
            '/api/v1/projects/',
            json={
                'name': 'Project for sort path',
                'client_id': test_client.id,
                'start_date': start_date.isoformat(),
                'end_date': end_date.isoformat(),
                'bookings': [
                    {
                        'equipment_id': test_equipment.id,
                        'start_date': start_date.isoformat(),
                        'end_date': end_date.isoformat(),
                        'quantity': 1,
                    }
                ],
            },
        )
        assert create_response.status_code == 201
        project_id = create_response.json()['id']

        response = await async_client.get(f'/api/v1/projects/{project_id}')

        assert response.status_code == 200
        bookings = response.json()['bookings']
        assert len(bookings) == 1

        sort_path = bookings[0]['sort_path']
        assert isinstance(sort_path, list)
        # The equipment sits in a category, so its path ends with that category.
        assert sort_path[-1] == test_equipment.category_id

    @pytest.mark.asyncio
    async def test_sort_path_matches_category_ancestry(
        self,
        async_client: AsyncClient,
        db_session: AsyncSession,
        test_client: Client,
        test_equipment: Equipment,
    ) -> None:
        """Test that the exposed path equals the one the print form builds."""
        from backend.services.category import CategoryService

        start_date = datetime.now(timezone.utc) + timedelta(days=1)
        end_date = start_date + timedelta(days=7)

        create_response = await async_client.post(
            '/api/v1/projects/',
            json={
                'name': 'Project for sort path parity',
                'client_id': test_client.id,
                'start_date': start_date.isoformat(),
                'end_date': end_date.isoformat(),
                'bookings': [
                    {
                        'equipment_id': test_equipment.id,
                        'start_date': start_date.isoformat(),
                        'end_date': end_date.isoformat(),
                        'quantity': 1,
                    }
                ],
            },
        )
        project_id = create_response.json()['id']

        response = await async_client.get(f'/api/v1/projects/{project_id}')
        api_sort_path = response.json()['bookings'][0]['sort_path']

        category_service = CategoryService(db_session)
        print_sort_path, _ = await category_service.get_print_hierarchy_and_sort_path(
            test_equipment.category_id
        )

        assert api_sort_path == print_sort_path


class TestProjectBookingReturnDate:
    """Tests for the acceptance date exposed on project bookings."""

    @pytest.mark.asyncio
    async def test_booking_response_carries_actual_return_date(
        self,
        async_client: AsyncClient,
        db_session: AsyncSession,
        test_client: Client,
        test_equipment: Equipment,
    ) -> None:
        """A booking projects its acceptance date and follows the column.

        The project page distinguishes accepted, cancelled and rented
        positions by this field, so a null value would make an accepted
        position look rented. The value assertions are load-bearing; the
        key-presence check only documents the serialized shape.
        """
        start_date = datetime.now(timezone.utc) + timedelta(days=1)
        end_date = start_date + timedelta(days=7)

        create_response = await async_client.post(
            '/api/v1/projects/',
            json={
                'name': 'Project for acceptance date',
                'client_id': test_client.id,
                'start_date': start_date.isoformat(),
                'end_date': end_date.isoformat(),
                'bookings': [
                    {
                        'equipment_id': test_equipment.id,
                        'start_date': start_date.isoformat(),
                        'end_date': end_date.isoformat(),
                        'quantity': 1,
                    }
                ],
            },
        )
        assert create_response.status_code == 201
        project_id = create_response.json()['id']

        response = await async_client.get(f'/api/v1/projects/{project_id}')
        booking = response.json()['bookings'][0]
        # Documentation only: the key serializes even when the value is null.
        assert 'actual_return_date' in booking
        assert booking['actual_return_date'] is None

        return_date = datetime(2026, 5, 17, 9, 0, tzinfo=timezone.utc)
        booking_repository = BookingRepository(db_session)
        stored_booking = await booking_repository.get(booking['id'])
        assert stored_booking is not None
        stored_booking.actual_return_date = return_date
        await db_session.commit()

        response = await async_client.get(f'/api/v1/projects/{project_id}')
        booking = response.json()['bookings'][0]
        assert booking['actual_return_date'] is not None
        returned_at = datetime.fromisoformat(booking['actual_return_date'])
        assert returned_at == return_date

        # Reverting clears the column, and the projection follows it — no
        # cached response keeps the old date alive.
        stored_booking.actual_return_date = None
        await db_session.commit()

        response = await async_client.get(f'/api/v1/projects/{project_id}')
        booking = response.json()['bookings'][0]
        assert booking['id'] == stored_booking.id
        assert booking['actual_return_date'] is None

    @pytest.mark.asyncio
    async def test_project_status_change_does_not_cascade_to_shipments_or_bookings(
        self,
        async_client: AsyncClient,
        db_session: AsyncSession,
        test_client: Client,
        test_equipment: Equipment,
    ) -> None:
        """Project status leaves shipments, bookings and equipment untouched."""
        client_id = test_client.id
        first_equipment_id = test_equipment.id
        second_equipment = Equipment(
            name='Rented equipment for status isolation',
            category_id=test_equipment.category_id,
            barcode='98765432109',
            serial_number='SN-ISO-RENTED',
            replacement_cost=1000,
            status=EquipmentStatus.RENTED,
        )
        db_session.add(second_equipment)
        await db_session.commit()
        await db_session.refresh(second_equipment)
        second_equipment_id = second_equipment.id

        start_date = datetime.now(timezone.utc) + timedelta(days=1)
        end_date = start_date + timedelta(days=7)
        create_response = await async_client.post(
            '/api/v1/projects/',
            json={
                'name': 'Project status isolation',
                'client_id': client_id,
                'start_date': start_date.isoformat(),
                'end_date': end_date.isoformat(),
                'bookings': [
                    {
                        'equipment_id': first_equipment_id,
                        'start_date': start_date.isoformat(),
                        'end_date': end_date.isoformat(),
                        'quantity': 1,
                    },
                    {
                        'equipment_id': second_equipment_id,
                        'start_date': start_date.isoformat(),
                        'end_date': end_date.isoformat(),
                        'quantity': 1,
                    },
                ],
            },
        )
        assert create_response.status_code == 201, create_response.text
        project_id = create_response.json()['id']

        response = await async_client.get(f'/api/v1/projects/{project_id}')
        assert response.status_code == 200
        bookings_by_equipment = {
            item['equipment_id']: item for item in response.json()['bookings']
        }
        completed_booking_id = bookings_by_equipment[first_equipment_id]['id']
        active_booking_id = bookings_by_equipment[second_equipment_id]['id']
        completed_contact_id = bookings_by_equipment[first_equipment_id][
            'contact_client_id'
        ]
        active_contact_id = bookings_by_equipment[second_equipment_id][
            'contact_client_id'
        ]

        accepted_return_date = datetime(2026, 5, 17, 9, 0, tzinfo=timezone.utc)
        accepted_deleted_at = datetime(2026, 5, 18, 10, 0, tzinfo=timezone.utc)

        completed_result = await db_session.execute(
            select(Booking)
            .where(Booking.id == completed_booking_id)
            .execution_options(populate_existing=True)
        )
        completed_booking = completed_result.scalar_one_or_none()
        assert completed_booking is not None
        completed_booking.booking_status = BookingStatus.COMPLETED
        completed_booking.actual_return_date = accepted_return_date
        completed_booking.deleted_at = accepted_deleted_at

        active_result = await db_session.execute(
            select(Booking)
            .where(Booking.id == active_booking_id)
            .execution_options(populate_existing=True)
        )
        active_booking = active_result.scalar_one_or_none()
        assert active_booking is not None
        assert active_booking.booking_status == BookingStatus.ACTIVE

        for equipment_id in (first_equipment_id, second_equipment_id):
            equipment_result = await db_session.execute(
                select(Equipment)
                .where(Equipment.id == equipment_id)
                .execution_options(populate_existing=True)
            )
            equipment = equipment_result.scalar_one_or_none()
            assert equipment is not None
            equipment.status = EquipmentStatus.RENTED
        await db_session.commit()

        # Project completion requires no unfinished shipments; close the
        # shipment first, then verify project status does not cascade to it.
        shipment_result = await db_session.execute(
            select(Shipment)
            .where(Shipment.project_id == project_id)
            .execution_options(populate_existing=True)
        )
        shipment_to_close = shipment_result.scalar_one()
        shipment_to_close.status = ShipmentStatus.COMPLETED
        await db_session.commit()

        shipments_response = await async_client.get(
            f'/api/v1/projects/{project_id}/shipments'
        )
        assert shipments_response.status_code == 200
        shipment_before = shipments_response.json()[0]

        for new_status in ('CANCELLED', 'COMPLETED'):
            project_response = await async_client.patch(
                f'/api/v1/projects/{project_id}', json={'status': new_status}
            )
            assert project_response.status_code == 200
            assert project_response.json()['status'] == new_status

            shipments_after = await async_client.get(
                f'/api/v1/projects/{project_id}/shipments'
            )
            assert shipments_after.status_code == 200
            assert shipments_after.json()[0] == shipment_before

            completed_result = await db_session.execute(
                select(Booking)
                .where(Booking.id == completed_booking_id)
                .execution_options(populate_existing=True)
            )
            completed_after = completed_result.scalar_one_or_none()
            assert completed_after is not None
            assert completed_after.booking_status == BookingStatus.COMPLETED
            assert completed_after.actual_return_date == accepted_return_date
            assert completed_after.deleted_at == accepted_deleted_at
            assert completed_after.contact_client_id == completed_contact_id
            assert completed_after.client_id == client_id

            active_result = await db_session.execute(
                select(Booking)
                .where(Booking.id == active_booking_id)
                .execution_options(populate_existing=True)
            )
            active_after = active_result.scalar_one_or_none()
            assert active_after is not None
            assert active_after.booking_status == BookingStatus.ACTIVE
            assert active_after.deleted_at is None
            assert active_after.actual_return_date is None
            assert active_after.contact_client_id == active_contact_id
            assert active_after.client_id == client_id

            equipment_result = await db_session.execute(
                select(Equipment)
                .where(Equipment.id.in_([first_equipment_id, second_equipment_id]))
                .execution_options(populate_existing=True)
            )
            equipment_by_id = {
                item.id: item for item in equipment_result.scalars().all()
            }
            assert equipment_by_id[first_equipment_id].status == EquipmentStatus.RENTED
            assert equipment_by_id[second_equipment_id].status == EquipmentStatus.RENTED

        response = await async_client.get(f'/api/v1/projects/{project_id}')
        assert response.status_code == 200
        payload = response.json()
        assert payload['status'] == 'COMPLETED'
        assert payload['client_id'] == client_id


class TestProjectsSearchAndClientFilter:
    """Search across shipments and client filter (story 5)."""

    @staticmethod
    async def _make_client(db_session: AsyncSession, name: str) -> Client:
        client = Client(
            name=name,
            phone='+7 900 000-00-00',
            company=f'{name} Company',
            email=f'{uuid4().hex[:8]}@example.com',
        )
        db_session.add(client)
        await db_session.commit()
        await db_session.refresh(client)
        return client

    @staticmethod
    async def _make_project(
        db_session: AsyncSession,
        client_id: int,
        name: str,
        *,
        status: ProjectStatus = ProjectStatus.ACTIVE,
        payment_status: ProjectPaymentStatus = ProjectPaymentStatus.UNPAID,
        start_date: datetime | None = None,
        end_date: datetime | None = None,
        created_at: datetime | None = None,
    ) -> Project:
        project = Project(
            name=name,
            client_id=client_id,
            status=status,
            payment_status=payment_status,
            start_date=start_date,
            end_date=end_date,
        )
        if created_at is not None:
            project.created_at = created_at
        db_session.add(project)
        await db_session.commit()
        await db_session.refresh(project)
        return project

    @staticmethod
    async def _make_shipment(
        db_session: AsyncSession,
        project_id: int,
        *,
        contact_client_id: int,
        number: int = 1,
        name: str = 'Отгрузка №1',
        status: ShipmentStatus = ShipmentStatus.ACTIVE,
        deleted_at: datetime | None = None,
    ) -> Shipment:
        base = datetime.now(timezone.utc).replace(microsecond=0) + timedelta(days=1)
        shipment = Shipment(
            project_id=project_id,
            number=number,
            name=name,
            contact_client_id=contact_client_id,
            start_date=base,
            end_date=base + timedelta(days=3),
            status=status,
            deleted_at=deleted_at,
        )
        db_session.add(shipment)
        await db_session.commit()
        await db_session.refresh(shipment)
        return shipment

    @pytest.mark.asyncio
    async def test_search_matches_project_or_live_shipment_name_once(
        self, async_client: AsyncClient, db_session: AsyncSession
    ) -> None:
        """Search finds project by own name or any live shipment, without duplicates."""
        owner = await self._make_client(db_session, 'Search owner')

        project_with_shipments = await self._make_project(
            db_session, owner.id, 'Проект с отгрузками'
        )
        await self._make_shipment(
            db_session,
            project_with_shipments.id,
            contact_client_id=owner.id,
            number=1,
            name='Камера alpha',
        )
        await self._make_shipment(
            db_session,
            project_with_shipments.id,
            contact_client_id=owner.id,
            number=2,
            name='КАМЕРА beta',
        )

        project_named = await self._make_project(db_session, owner.id, 'Камера')
        await self._make_shipment(
            db_session,
            project_named.id,
            contact_client_id=owner.id,
            name='Другая отгрузка',
        )

        project_unrelated = await self._make_project(db_session, owner.id, 'Свет')
        await self._make_shipment(
            db_session,
            project_unrelated.id,
            contact_client_id=owner.id,
            name='Осветитель',
        )

        expected_ids = {project_with_shipments.id, project_named.id}

        list_response = await async_client.get(
            '/api/v1/projects/', params={'query': 'камера'}
        )
        assert list_response.status_code == 200, list_response.text
        list_ids = [item['id'] for item in list_response.json()]
        assert len(list_ids) == len(set(list_ids))
        assert set(list_ids) == expected_ids

        paginated_response = await async_client.get(
            '/api/v1/projects/paginated', params={'query': 'камера'}
        )
        assert paginated_response.status_code == 200, paginated_response.text
        payload = paginated_response.json()
        assert payload['total'] == 2
        paginated_ids = [item['id'] for item in payload['items']]
        assert len(paginated_ids) == len(set(paginated_ids))
        assert set(paginated_ids) == expected_ids

    @pytest.mark.asyncio
    async def test_search_ignores_deleted_shipment(
        self, async_client: AsyncClient, db_session: AsyncSession
    ) -> None:
        """A deleted shipment name does not match; live shipments still do."""
        owner = await self._make_client(db_session, 'Deleted shipment owner')
        deleted_at = datetime.now(timezone.utc)

        project_with_live = await self._make_project(
            db_session, owner.id, 'Обычный проект'
        )
        await self._make_shipment(
            db_session,
            project_with_live.id,
            contact_client_id=owner.id,
            number=1,
            name='Удалённая камера',
            deleted_at=deleted_at,
        )
        await self._make_shipment(
            db_session,
            project_with_live.id,
            contact_client_id=owner.id,
            number=2,
            name='Камера живая',
        )

        project_only_deleted = await self._make_project(
            db_session, owner.id, 'Только удалённая'
        )
        await self._make_shipment(
            db_session,
            project_only_deleted.id,
            contact_client_id=owner.id,
            number=1,
            name='Камера удалённая',
            deleted_at=deleted_at,
        )

        list_response = await async_client.get(
            '/api/v1/projects/', params={'query': 'камера'}
        )
        assert list_response.status_code == 200, list_response.text
        assert [item['id'] for item in list_response.json()] == [project_with_live.id]

        paginated_response = await async_client.get(
            '/api/v1/projects/paginated', params={'query': 'камера'}
        )
        assert paginated_response.status_code == 200, paginated_response.text
        payload = paginated_response.json()
        assert payload['total'] == 1
        assert [item['id'] for item in payload['items']] == [project_with_live.id]

    @pytest.mark.asyncio
    async def test_client_filter_matches_main_client_or_live_shipment_contact_once(
        self, async_client: AsyncClient, db_session: AsyncSession
    ) -> None:
        """Client filter returns projects with main client or live contact once."""
        main_client = await self._make_client(db_session, 'Main client')
        contact_client = await self._make_client(db_session, 'Contact client')
        other_client = await self._make_client(db_session, 'Other client')
        deleted_at = datetime.now(timezone.utc)

        project_main_with_two_contacts = await self._make_project(
            db_session,
            main_client.id,
            'Основной с двумя контактами',
            created_at=datetime(2026, 6, 3, 10, 0, tzinfo=timezone.utc),
        )
        await self._make_shipment(
            db_session,
            project_main_with_two_contacts.id,
            contact_client_id=contact_client.id,
            number=1,
            name='Первая',
        )
        await self._make_shipment(
            db_session,
            project_main_with_two_contacts.id,
            contact_client_id=contact_client.id,
            number=2,
            name='Вторая',
        )

        project_contact_is_main = await self._make_project(
            db_session,
            contact_client.id,
            'Основной — контакт',
            created_at=datetime(2026, 6, 2, 10, 0, tzinfo=timezone.utc),
        )
        await self._make_shipment(
            db_session,
            project_contact_is_main.id,
            contact_client_id=other_client.id,
            name='Отгрузка',
        )

        project_other_with_contact = await self._make_project(
            db_session,
            other_client.id,
            'Чужой проект с контактом',
            created_at=datetime(2026, 6, 1, 10, 0, tzinfo=timezone.utc),
        )
        await self._make_shipment(
            db_session,
            project_other_with_contact.id,
            contact_client_id=contact_client.id,
            name='Отгрузка',
        )

        project_deleted_contact = await self._make_project(
            db_session, other_client.id, 'Удалённый контакт'
        )
        await self._make_shipment(
            db_session,
            project_deleted_contact.id,
            contact_client_id=contact_client.id,
            name='Удалённая отгрузка',
            deleted_at=deleted_at,
        )

        expected_ids = {
            project_main_with_two_contacts.id,
            project_contact_is_main.id,
            project_other_with_contact.id,
        }

        list_response = await async_client.get(
            '/api/v1/projects/', params={'client_id': contact_client.id}
        )
        assert list_response.status_code == 200, list_response.text
        list_ids = [item['id'] for item in list_response.json()]
        assert len(list_ids) == len(set(list_ids))
        assert set(list_ids) == expected_ids

        first_page = await async_client.get(
            '/api/v1/projects/paginated',
            params={'client_id': contact_client.id, 'page': 1, 'size': 2},
        )
        assert first_page.status_code == 200, first_page.text
        first_payload = first_page.json()
        assert first_payload['total'] == 3
        assert len(first_payload['items']) == 2
        first_page_ids = {item['id'] for item in first_payload['items']}

        second_page = await async_client.get(
            '/api/v1/projects/paginated',
            params={'client_id': contact_client.id, 'page': 2, 'size': 2},
        )
        assert second_page.status_code == 200, second_page.text
        second_payload = second_page.json()
        assert second_payload['total'] == 3
        assert len(second_payload['items']) == 1
        second_page_ids = {item['id'] for item in second_payload['items']}
        assert first_page_ids.isdisjoint(second_page_ids)
        assert first_page_ids | second_page_ids == expected_ids

        all_response = await async_client.get(
            '/api/v1/projects/paginated',
            params={'client_id': contact_client.id, 'size': 100},
        )
        assert all_response.status_code == 200, all_response.text
        all_payload = all_response.json()
        paginated_ids = [item['id'] for item in all_payload['items']]
        assert all_payload['total'] == 3
        assert len(paginated_ids) == len(set(paginated_ids))
        assert set(paginated_ids) == expected_ids

        main_response = await async_client.get(
            '/api/v1/projects/paginated',
            params={'client_id': main_client.id},
        )
        assert main_response.status_code == 200, main_response.text
        main_payload = main_response.json()
        assert main_payload['total'] == 1
        assert [item['id'] for item in main_payload['items']] == [
            project_main_with_two_contacts.id
        ]

    @pytest.mark.asyncio
    async def test_project_status_filters_only_project_status(
        self, async_client: AsyncClient, db_session: AsyncSession
    ) -> None:
        """Shipment status never affects the project status filter."""
        owner = await self._make_client(db_session, 'Status owner')

        active_with_completed = await self._make_project(
            db_session, owner.id, 'Активный с завершённой', status=ProjectStatus.ACTIVE
        )
        await self._make_shipment(
            db_session,
            active_with_completed.id,
            contact_client_id=owner.id,
            name='Завершённая отгрузка',
            status=ShipmentStatus.COMPLETED,
        )

        active_with_cancelled = await self._make_project(
            db_session, owner.id, 'Активный с отменённой', status=ProjectStatus.ACTIVE
        )
        await self._make_shipment(
            db_session,
            active_with_cancelled.id,
            contact_client_id=owner.id,
            name='Отменённая отгрузка',
            status=ShipmentStatus.CANCELLED,
        )

        completed_project = await self._make_project(
            db_session,
            owner.id,
            'Завершённый проект',
            status=ProjectStatus.COMPLETED,
        )
        await self._make_shipment(
            db_session,
            completed_project.id,
            contact_client_id=owner.id,
            name='Активная отгрузка',
            status=ShipmentStatus.ACTIVE,
        )

        cancelled_project = await self._make_project(
            db_session,
            owner.id,
            'Отменённый проект',
            status=ProjectStatus.CANCELLED,
        )
        await self._make_shipment(
            db_session,
            cancelled_project.id,
            contact_client_id=owner.id,
            name='Завершённая отгрузка отменённого проекта',
            status=ShipmentStatus.COMPLETED,
        )

        tails_project = await self._make_project(
            db_session,
            owner.id,
            'Хвосты проекта',
            status=ProjectStatus.TAILS,
        )
        await self._make_shipment(
            db_session,
            tails_project.id,
            contact_client_id=owner.id,
            name='Отменённая отгрузка проекта в хвостах',
            status=ShipmentStatus.CANCELLED,
        )

        expected_by_status = {
            ProjectStatus.ACTIVE: {
                active_with_completed.id,
                active_with_cancelled.id,
            },
            ProjectStatus.COMPLETED: {completed_project.id},
            ProjectStatus.CANCELLED: {cancelled_project.id},
            ProjectStatus.TAILS: {tails_project.id},
        }

        for url in ('/api/v1/projects/', '/api/v1/projects/paginated'):
            for project_status, expected_ids in expected_by_status.items():
                response = await async_client.get(
                    url, params={'project_status': project_status.value}
                )
                assert response.status_code == 200, response.text
                payload = response.json()
                items = payload['items'] if isinstance(payload, dict) else payload
                ids = [item['id'] for item in items]
                assert len(ids) == len(set(ids))
                assert set(ids) == expected_ids
                if isinstance(payload, dict):
                    assert payload['total'] == len(expected_ids)

    @pytest.mark.asyncio
    async def test_date_filter_keeps_planned_dates(
        self,
        async_client: AsyncClient,
        db_session: AsyncSession,
        test_equipment: Equipment,
    ) -> None:
        """Dated filter uses planned dates; responses expose only planned dates."""
        owner = await self._make_client(db_session, 'Date owner')
        plan_start = datetime(2026, 6, 1, 9, 0, tzinfo=timezone.utc)
        plan_end = datetime(2026, 6, 10, 18, 0, tzinfo=timezone.utc)
        booking_start = datetime(2026, 6, 3, 10, 0, tzinfo=timezone.utc)
        booking_end = datetime(2026, 6, 8, 15, 0, tzinfo=timezone.utc)

        planned_project = await self._make_project(
            db_session,
            owner.id,
            'Плановый проект',
            start_date=plan_start,
            end_date=plan_end,
        )
        planned_shipment = await self._make_shipment(
            db_session,
            planned_project.id,
            contact_client_id=owner.id,
            name='Отгрузка с бронью',
        )

        unplanned_project = await self._make_project(
            db_session, owner.id, 'Без плановых дат'
        )
        unplanned_shipment = await self._make_shipment(
            db_session,
            unplanned_project.id,
            contact_client_id=owner.id,
            name='Отгрузка без плана',
        )

        for project, shipment in (
            (planned_project, planned_shipment),
            (unplanned_project, unplanned_shipment),
        ):
            booking = Booking(
                equipment_id=test_equipment.id,
                client_id=owner.id,
                contact_client_id=owner.id,
                project_id=project.id,
                shipment_id=shipment.id,
                start_date=booking_start,
                end_date=booking_end,
                booking_status=BookingStatus.CONFIRMED,
                payment_status=PaymentStatus.PENDING,
                total_amount=100.0,
                deposit_amount=0.0,
            )
            db_session.add(booking)
        await db_session.commit()

        filter_params = {
            'start_date': datetime(2026, 6, 5, tzinfo=timezone.utc).isoformat(),
            'end_date': datetime(2026, 6, 15, tzinfo=timezone.utc).isoformat(),
        }

        list_response = await async_client.get(
            '/api/v1/projects/', params=filter_params
        )
        assert list_response.status_code == 200, list_response.text
        list_items = list_response.json()
        assert [item['id'] for item in list_items] == [planned_project.id]

        paginated_response = await async_client.get(
            '/api/v1/projects/paginated', params=filter_params
        )
        assert paginated_response.status_code == 200, paginated_response.text
        payload = paginated_response.json()
        assert payload['total'] == 1
        item = payload['items'][0]
        assert item['id'] == planned_project.id
        assert datetime.fromisoformat(item['start_date']) == plan_start
        assert datetime.fromisoformat(item['end_date']) == plan_end
        assert 'summary_start_date' not in item
        assert 'summary_end_date' not in item

    @pytest.mark.asyncio
    async def test_search_treats_like_metacharacters_literally(
        self, async_client: AsyncClient, db_session: AsyncSession
    ) -> None:
        """Percent, underscore and backslash in the term are literal characters."""
        owner = await self._make_client(db_session, 'Escape owner')

        percent_name = await self._make_project(db_session, owner.id, 'Скидка 100%')
        percent_shipment = await self._make_project(db_session, owner.id, 'Обычный')
        await self._make_shipment(
            db_session,
            percent_shipment.id,
            contact_client_id=owner.id,
            name='Цена 50%',
        )
        await self._make_project(db_session, owner.id, 'Скидка 1000')

        underscore_project = await self._make_project(db_session, owner.id, 'foo_bar')
        await self._make_project(db_session, owner.id, 'fooxbar')

        backslash_project = await self._make_project(db_session, owner.id, 'path\\name')
        await self._make_project(db_session, owner.id, 'pathname')

        cases = (
            ('%', {percent_name.id, percent_shipment.id}),
            ('_', {underscore_project.id}),
            ('\\', {backslash_project.id}),
        )
        for term, expected_ids in cases:
            paginated_response = await async_client.get(
                '/api/v1/projects/paginated', params={'query': term}
            )
            assert paginated_response.status_code == 200, paginated_response.text
            payload = paginated_response.json()
            ids = [item['id'] for item in payload['items']]
            assert payload['total'] == len(expected_ids)
            assert len(ids) == len(set(ids))
            assert set(ids) == expected_ids

        list_response = await async_client.get(
            '/api/v1/projects/', params={'query': '%'}
        )
        assert list_response.status_code == 200, list_response.text
        list_ids = {item['id'] for item in list_response.json()}
        assert list_ids == {percent_name.id, percent_shipment.id}

    @pytest.mark.asyncio
    async def test_repository_filters_count_with_query_and_client(
        self, db_session: AsyncSession
    ) -> None:
        """Repository list filters return unique projects and accurate totals."""
        main_client = await self._make_client(db_session, 'Repo main')
        contact_client = await self._make_client(db_session, 'Repo contact')
        repository = ProjectRepository(db_session)

        project_with_contact_shipment = await self._make_project(
            db_session, main_client.id, 'Камера первая'
        )
        await self._make_shipment(
            db_session,
            project_with_contact_shipment.id,
            contact_client_id=contact_client.id,
            name='Камера A',
        )

        project_with_main_shipment = await self._make_project(
            db_session, main_client.id, 'Камера вторая'
        )
        await self._make_shipment(
            db_session,
            project_with_main_shipment.id,
            contact_client_id=main_client.id,
            name='Камера B',
        )

        project_with_two_contact_shipments = await self._make_project(
            db_session, main_client.id, 'Другой проект'
        )
        await self._make_shipment(
            db_session,
            project_with_two_contact_shipments.id,
            contact_client_id=contact_client.id,
            number=1,
            name='Первая',
        )
        await self._make_shipment(
            db_session,
            project_with_two_contact_shipments.id,
            contact_client_id=contact_client.id,
            number=2,
            name='Вторая',
        )

        await self._make_project(db_session, main_client.id, 'Не подходит')

        projects, total = await repository.get_projects_with_filters(
            query='камера', limit=1, offset=0
        )
        assert total == 2
        assert len(projects) == 1
        assert projects[0].id in {
            project_with_contact_shipment.id,
            project_with_main_shipment.id,
        }

        projects, total = await repository.get_projects_with_filters(
            client_id=contact_client.id
        )
        assert total == 2
        assert len(projects) == 2
        assert {project.id for project in projects} == {
            project_with_contact_shipment.id,
            project_with_two_contact_shipments.id,
        }

        projects, total = await repository.get_projects_with_filters(
            client_id=contact_client.id, query='камера'
        )
        assert total == 1
        assert [project.id for project in projects] == [
            project_with_contact_shipment.id
        ]

    @pytest.mark.asyncio
    async def test_deleted_shipment_excluded_but_project_and_main_client_match(
        self, async_client: AsyncClient, db_session: AsyncSession
    ) -> None:
        """Deleted shipment matches nothing, while project name/main client still do."""
        main_client = await self._make_client(db_session, 'Deleted main')
        contact_client = await self._make_client(db_session, 'Deleted contact')
        deleted_at = datetime.now(timezone.utc)

        named_project = await self._make_project(
            db_session, main_client.id, 'Камера проекта'
        )
        await self._make_shipment(
            db_session,
            named_project.id,
            contact_client_id=contact_client.id,
            name='Удалённая камера',
            deleted_at=deleted_at,
        )

        hidden_project = await self._make_project(
            db_session, main_client.id, 'Без совпадений'
        )
        await self._make_shipment(
            db_session,
            hidden_project.id,
            contact_client_id=contact_client.id,
            name='Камера удалённая',
            deleted_at=deleted_at,
        )

        for url in ('/api/v1/projects/', '/api/v1/projects/paginated'):
            query_response = await async_client.get(url, params={'query': 'камера'})
            assert query_response.status_code == 200, query_response.text
            query_payload = query_response.json()
            query_items = (
                query_payload['items']
                if isinstance(query_payload, dict)
                else query_payload
            )
            assert [item['id'] for item in query_items] == [named_project.id]
            if isinstance(query_payload, dict):
                assert query_payload['total'] == 1

            main_response = await async_client.get(
                url, params={'client_id': main_client.id}
            )
            assert main_response.status_code == 200, main_response.text
            main_payload = main_response.json()
            main_items = (
                main_payload['items']
                if isinstance(main_payload, dict)
                else main_payload
            )
            assert {item['id'] for item in main_items} == {
                named_project.id,
                hidden_project.id,
            }
            if isinstance(main_payload, dict):
                assert main_payload['total'] == 2

            contact_response = await async_client.get(
                url, params={'client_id': contact_client.id}
            )
            assert contact_response.status_code == 200, contact_response.text
            contact_payload = contact_response.json()
            contact_items = (
                contact_payload['items']
                if isinstance(contact_payload, dict)
                else contact_payload
            )
            assert contact_items == []
            if isinstance(contact_payload, dict):
                assert contact_payload['total'] == 0

    @pytest.mark.asyncio
    async def test_search_second_page_union_has_no_duplicates(
        self, async_client: AsyncClient, db_session: AsyncSession
    ) -> None:
        """Pagination pages of a deduplicated search union to all unique projects."""
        owner = await self._make_client(db_session, 'Pagination owner')
        base_time = datetime(2026, 6, 1, 10, 0, tzinfo=timezone.utc)

        first_project = await self._make_project(
            db_session,
            owner.id,
            'Камера один',
            created_at=base_time,
        )
        await self._make_shipment(
            db_session,
            first_project.id,
            contact_client_id=owner.id,
            number=1,
            name='Камера alpha',
        )
        await self._make_shipment(
            db_session,
            first_project.id,
            contact_client_id=owner.id,
            number=2,
            name='Камера beta',
        )

        second_project = await self._make_project(
            db_session,
            owner.id,
            'Камера два',
            created_at=base_time + timedelta(minutes=1),
        )
        await self._make_shipment(
            db_session,
            second_project.id,
            contact_client_id=owner.id,
            name='Отгрузка два',
        )

        third_project = await self._make_project(
            db_session,
            owner.id,
            'Камера три',
            created_at=base_time + timedelta(minutes=2),
        )
        await self._make_shipment(
            db_session,
            third_project.id,
            contact_client_id=owner.id,
            name='Отгрузка три',
        )

        expected_ids = {first_project.id, second_project.id, third_project.id}

        first_page = await async_client.get(
            '/api/v1/projects/paginated',
            params={'query': 'камера', 'page': 1, 'size': 2},
        )
        assert first_page.status_code == 200, first_page.text
        first_payload = first_page.json()
        assert first_payload['total'] == 3
        first_ids = [item['id'] for item in first_payload['items']]
        assert len(first_ids) == 2
        assert len(first_ids) == len(set(first_ids))

        second_page = await async_client.get(
            '/api/v1/projects/paginated',
            params={'query': 'камера', 'page': 2, 'size': 2},
        )
        assert second_page.status_code == 200, second_page.text
        second_payload = second_page.json()
        assert second_payload['total'] == 3
        second_ids = [item['id'] for item in second_payload['items']]
        assert len(second_ids) == 1
        assert len(second_ids) == len(set(second_ids))
        assert set(first_ids).isdisjoint(second_ids)
        assert set(first_ids) | set(second_ids) == expected_ids

    @pytest.mark.asyncio
    async def test_combined_query_and_client_filter(
        self, async_client: AsyncClient, db_session: AsyncSession
    ) -> None:
        """Query and client_id are applied together."""
        main_client = await self._make_client(db_session, 'Combined main')
        contact_client = await self._make_client(db_session, 'Combined contact')
        other_client = await self._make_client(db_session, 'Combined other')

        both_project = await self._make_project(db_session, main_client.id, 'Камера')
        await self._make_shipment(
            db_session,
            both_project.id,
            contact_client_id=contact_client.id,
            name='Отгрузка',
        )

        query_only_project = await self._make_project(
            db_session, main_client.id, 'Камера другая'
        )
        await self._make_shipment(
            db_session,
            query_only_project.id,
            contact_client_id=other_client.id,
            name='Отгрузка',
        )

        client_only_project = await self._make_project(
            db_session, contact_client.id, 'Другой проект'
        )
        await self._make_shipment(
            db_session,
            client_only_project.id,
            contact_client_id=contact_client.id,
            name='Отгрузка',
        )

        for url in ('/api/v1/projects/', '/api/v1/projects/paginated'):
            combined_response = await async_client.get(
                url,
                params={
                    'query': 'камера',
                    'client_id': contact_client.id,
                },
            )
            assert combined_response.status_code == 200, combined_response.text
            combined_payload = combined_response.json()
            combined_items = (
                combined_payload['items']
                if isinstance(combined_payload, dict)
                else combined_payload
            )
            assert [item['id'] for item in combined_items] == [both_project.id]
            if isinstance(combined_payload, dict):
                assert combined_payload['total'] == 1

            client_response = await async_client.get(
                url, params={'client_id': contact_client.id}
            )
            assert client_response.status_code == 200, client_response.text
            client_payload = client_response.json()
            client_items = (
                client_payload['items']
                if isinstance(client_payload, dict)
                else client_payload
            )
            assert {item['id'] for item in client_items} == {
                both_project.id,
                client_only_project.id,
            }

    @pytest.mark.asyncio
    async def test_payment_status_filter(
        self, async_client: AsyncClient, db_session: AsyncSession
    ) -> None:
        """payment_status filters by the project field in both list endpoints."""
        owner = await self._make_client(db_session, 'Payment status owner')

        paid_project = await self._make_project(
            db_session,
            owner.id,
            'Оплаченный',
            payment_status=ProjectPaymentStatus.PAID,
        )
        partially_paid_project = await self._make_project(
            db_session,
            owner.id,
            'Частично оплаченный',
            payment_status=ProjectPaymentStatus.PARTIALLY_PAID,
        )
        await self._make_project(
            db_session,
            owner.id,
            'Неоплаченный',
            payment_status=ProjectPaymentStatus.UNPAID,
        )

        expected_by_status = {
            'PAID': {paid_project.id},
            'PARTIALLY_PAID': {partially_paid_project.id},
        }

        for url in ('/api/v1/projects/', '/api/v1/projects/paginated'):
            for payment_status, expected_ids in expected_by_status.items():
                response = await async_client.get(
                    url, params={'payment_status': payment_status}
                )
                assert response.status_code == 200, response.text
                payload = response.json()
                items = payload['items'] if isinstance(payload, dict) else payload
                ids = [item['id'] for item in items]
                assert len(ids) == len(set(ids))
                assert set(ids) == expected_ids
                if isinstance(payload, dict):
                    assert payload['total'] == len(expected_ids)
