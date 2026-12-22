"""Integration tests for Projects API endpoints."""

from datetime import datetime, timedelta, timezone

import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from backend.models.booking import Booking, BookingStatus
from backend.models.client import Client
from backend.models.equipment import Equipment, EquipmentStatus
from backend.models.project import Project
from backend.repositories import BookingRepository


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
        self, async_client: AsyncClient, test_project: Project, test_client: Client
    ) -> None:
        """Test getting projects list filtered by client_id."""
        # Act
        url = f'/api/v1/projects/?client_id={test_client.id}'
        response = await async_client.get(url)

        # Assert
        assert response.status_code == 200
        data = response.json()
        assert isinstance(data, list)

        # All projects should belong to the specified client
        for item in data:
            assert item['client_id'] == test_client.id

    @pytest.mark.asyncio
    async def test_get_projects_list_with_status_filter(
        self, async_client: AsyncClient, test_project: Project
    ) -> None:
        """Test getting projects list filtered by status."""
        # Act
        response = await async_client.get('/api/v1/projects/?project_status=DRAFT')

        # Assert
        assert response.status_code == 200
        data = response.json()
        assert isinstance(data, list)

        # All projects should have DRAFT status
        for item in data:
            assert item['status'] == 'DRAFT'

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
        assert data['status'] == 'DRAFT'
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
