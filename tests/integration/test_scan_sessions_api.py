"""Integration tests for scan sessions API."""

from datetime import datetime, timedelta, timezone
from typing import Any

import pytest
from fastapi import status
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from backend.models import Equipment, ScanSession

pytestmark = pytest.mark.asyncio


async def test_create_scan_session(
    async_client: AsyncClient,
    test_user: Any,
    test_equipment: Equipment,
) -> None:
    """Test creating a new scan session."""
    session_data = {
        'name': 'Test API Session',
        'user_id': test_user.id,
        'items': [{'equipment_id': test_equipment.id}],
    }

    response = await async_client.post(
        '/api/v1/scan-sessions/',
        json=session_data,
    )

    assert response.status_code == status.HTTP_201_CREATED
    data = response.json()
    assert data['name'] == session_data['name']
    assert data['user_id'] is None
    assert len(data['items']) == 1
    assert data['items'][0]['equipment_id'] == test_equipment.id
    assert data['items'][0]['barcode'] == test_equipment.barcode
    assert 'id' in data
    assert 'created_at' in data
    assert 'updated_at' in data
    assert 'expires_at' in data


async def test_get_scan_session(
    async_client: AsyncClient,
    test_scan_session: ScanSession,
) -> None:
    """Test getting a scan session by ID."""
    response = await async_client.get(
        f'/api/v1/scan-sessions/{test_scan_session.id}',
    )

    assert response.status_code == status.HTTP_200_OK
    data = response.json()
    assert data['id'] == test_scan_session.id
    assert data['name'] == test_scan_session.name
    assert data['user_id'] == test_scan_session.user_id


async def test_get_nonexistent_scan_session(async_client: AsyncClient) -> None:
    """Test getting a non-existent scan session."""
    response = await async_client.get(
        '/api/v1/scan-sessions/999',
    )

    assert response.status_code == status.HTTP_404_NOT_FOUND
    data = response.json()
    assert 'detail' in data
    error_msg = data['detail'].lower()
    assert 'not found' in error_msg or 'не найдена' in error_msg


async def test_get_user_scan_sessions(
    async_client: AsyncClient,
    test_scan_session: ScanSession,
) -> None:
    """Test getting all scan sessions."""
    # Request without user_id returns all active sessions
    response = await async_client.get('/api/v1/scan-sessions/')

    assert response.status_code == status.HTTP_200_OK
    data = response.json()
    assert isinstance(data, list)
    assert len(data) >= 1

    # Request with an arbitrary user_id should return sessions with user_id=None
    # due to repository logic (OR user_id IS NULL)
    response = await async_client.get(
        '/api/v1/scan-sessions/',
        params={'user_id': 999},
    )

    assert response.status_code == status.HTTP_200_OK
    data = response.json()
    assert isinstance(data, list)
    assert len(data) >= 1
    # Parse the response data using the Pydantic model
    session_ids = [item['id'] for item in data]
    assert test_scan_session.id in session_ids


async def test_update_scan_session(
    async_client: AsyncClient,
    test_scan_session: ScanSession,
    test_equipment: Equipment,
) -> None:
    """Test updating a scan session."""
    update_data = {
        'name': 'Updated API Session',
        'items': [
            {'equipment_id': test_equipment.id},
        ],
    }

    response = await async_client.put(
        f'/api/v1/scan-sessions/{test_scan_session.id}',
        json=update_data,
    )

    assert response.status_code == status.HTTP_200_OK
    data = response.json()
    assert data['id'] == test_scan_session.id
    assert data['name'] == update_data['name']
    assert len(data['items']) == 1
    assert data['items'][0]['equipment_id'] == test_equipment.id


async def test_update_nonexistent_scan_session(async_client: AsyncClient) -> None:
    """Test updating a non-existent scan session."""
    update_data = {
        'name': 'Updated API Session',
    }

    response = await async_client.put(
        '/api/v1/scan-sessions/999',
        json=update_data,
    )

    assert response.status_code == status.HTTP_404_NOT_FOUND
    data = response.json()
    assert 'detail' in data
    error_msg = data['detail'].lower()
    assert 'not found' in error_msg or 'не найдена' in error_msg


async def test_delete_scan_session(
    async_client: AsyncClient,
    test_scan_session: ScanSession,
) -> None:
    """Test deleting a scan session."""
    response = await async_client.delete(
        f'/api/v1/scan-sessions/{test_scan_session.id}',
    )

    assert response.status_code == status.HTTP_204_NO_CONTENT


async def test_delete_nonexistent_scan_session(async_client: AsyncClient) -> None:
    """Test deleting a non-existent scan session."""
    response = await async_client.delete(
        '/api/v1/scan-sessions/999',
    )

    assert response.status_code == status.HTTP_404_NOT_FOUND
    data = response.json()
    assert 'detail' in data
    error_msg = data['detail'].lower()
    assert 'not found' in error_msg or 'не найдена' in error_msg


async def test_create_scan_session_invalid_data(
    async_client: AsyncClient,
    test_user: Any,
) -> None:
    """Test creating a scan session with invalid data."""
    # Missing required field 'name'
    session_data = {'user_id': test_user.id, 'items': []}

    response = await async_client.post(
        '/api/v1/scan-sessions/',
        json=session_data,
    )

    assert response.status_code == status.HTTP_400_BAD_REQUEST
    data = response.json()
    assert 'detail' in data


async def test_update_scan_session_partial(
    async_client: AsyncClient,
    test_scan_session: ScanSession,
    test_equipment: Equipment,
) -> None:
    """Test partially updating a scan session."""
    # Only update name, items should remain unchanged
    update_data = {
        'name': 'Partially Updated Session',
    }

    response = await async_client.put(
        f'/api/v1/scan-sessions/{test_scan_session.id}',
        json=update_data,
    )

    assert response.status_code == status.HTTP_200_OK
    data = response.json()
    assert data['id'] == test_scan_session.id
    assert data['name'] == update_data['name']
    # Items should be unchanged — enriched from DB
    assert len(data['items']) == len(test_scan_session.items)


async def test_create_scan_session_preserves_quantity(
    async_client: AsyncClient,
    test_user: Any,
    test_equipment: Equipment,
) -> None:
    """Test that item quantity survives the create round-trip.

    Non-serialized equipment is scanned several times and stored as a single
    item with quantity > 1. Losing it here makes every project created from
    the session end up with quantity 1.
    """
    session_data = {
        'name': 'Session with quantity',
        'user_id': test_user.id,
        'items': [{'equipment_id': test_equipment.id, 'quantity': 5}],
    }

    response = await async_client.post(
        '/api/v1/scan-sessions/',
        json=session_data,
    )

    assert response.status_code == status.HTTP_201_CREATED
    data = response.json()
    assert len(data['items']) == 1
    assert data['items'][0]['equipment_id'] == test_equipment.id
    assert data['items'][0]['quantity'] == 5

    # Quantity must also survive a re-read from the DB
    get_response = await async_client.get(f'/api/v1/scan-sessions/{data["id"]}')

    assert get_response.status_code == status.HTTP_200_OK
    assert get_response.json()['items'][0]['quantity'] == 5


async def test_update_scan_session_preserves_quantity(
    async_client: AsyncClient,
    test_scan_session: ScanSession,
    test_equipment: Equipment,
) -> None:
    """Test that item quantity survives the update round-trip."""
    update_data = {
        'name': 'Updated session with quantity',
        'items': [{'equipment_id': test_equipment.id, 'quantity': 3}],
    }

    response = await async_client.put(
        f'/api/v1/scan-sessions/{test_scan_session.id}',
        json=update_data,
    )

    assert response.status_code == status.HTTP_200_OK
    data = response.json()
    assert len(data['items']) == 1
    assert data['items'][0]['quantity'] == 3

    get_response = await async_client.get(
        f'/api/v1/scan-sessions/{test_scan_session.id}'
    )

    assert get_response.status_code == status.HTTP_200_OK
    assert get_response.json()['items'][0]['quantity'] == 3


async def test_scan_session_quantity_defaults_to_one(
    async_client: AsyncClient,
    test_user: Any,
    test_equipment: Equipment,
) -> None:
    """Test that an item sent without quantity still defaults to 1."""
    session_data = {
        'name': 'Session without explicit quantity',
        'user_id': test_user.id,
        'items': [{'equipment_id': test_equipment.id}],
    }

    response = await async_client.post(
        '/api/v1/scan-sessions/',
        json=session_data,
    )

    assert response.status_code == status.HTTP_201_CREATED
    assert response.json()['items'][0]['quantity'] == 1


async def test_get_scan_sessions_hides_expired_and_deleted(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_user: Any,
) -> None:
    """Both list endpoints hide expired and soft-deleted sessions."""
    now = datetime.now(timezone.utc)
    active = ScanSession(
        name='Active API Session',
        user_id=test_user.id,
        items=[],
        expires_at=now + timedelta(days=1),
    )
    expired = ScanSession(
        name='Expired API Session',
        user_id=test_user.id,
        items=[],
        expires_at=now - timedelta(days=1),
    )
    deleted = ScanSession(
        name='Deleted API Session',
        user_id=test_user.id,
        items=[],
        expires_at=now + timedelta(days=1),
        deleted_at=now,
    )
    created = [active, expired, deleted]
    db_session.add_all(created)
    await db_session.commit()
    for item in created:
        await db_session.refresh(item)

    try:
        response = await async_client.get('/api/v1/scan-sessions/')
        assert response.status_code == status.HTTP_200_OK
        all_ids = {item['id'] for item in response.json()}
        assert active.id in all_ids
        assert expired.id not in all_ids
        assert deleted.id not in all_ids

        response = await async_client.get(
            '/api/v1/scan-sessions/',
            params={'user_id': test_user.id},
        )
        assert response.status_code == status.HTTP_200_OK
        user_ids = {item['id'] for item in response.json()}
        assert active.id in user_ids
        assert expired.id not in user_ids
        assert deleted.id not in user_ids
    finally:
        for item in created:
            await db_session.delete(item)
        await db_session.commit()


async def test_create_scan_session_returns_utc_expires_at(
    async_client: AsyncClient,
    db_session: AsyncSession,
    engine: AsyncEngine,
    test_user: Any,
    test_equipment: Equipment,
) -> None:
    """POST returns UTC-offset expires_at and the DB row is aware UTC."""
    session_data = {
        'name': 'UTC Session',
        'user_id': test_user.id,
        'items': [{'equipment_id': test_equipment.id}],
    }

    response = await async_client.post('/api/v1/scan-sessions/', json=session_data)

    assert response.status_code == status.HTTP_201_CREATED
    data = response.json()
    response_expires_at = datetime.fromisoformat(
        data['expires_at'].replace('Z', '+00:00')
    )
    assert response_expires_at.utcoffset() == timedelta(0)

    session_id = data['id']
    session_factory = async_sessionmaker(
        engine, class_=AsyncSession, expire_on_commit=False, autoflush=False
    )
    try:
        async with session_factory() as fresh_session:
            row = await fresh_session.get(ScanSession, session_id)
            assert row is not None
            assert row.expires_at.tzinfo is not None
            assert row.expires_at.utcoffset() == timedelta(0)
    finally:
        created = await db_session.get(ScanSession, session_id)
        if created is not None:
            await db_session.delete(created)
            await db_session.commit()


async def test_clean_expired_endpoint_cleans_and_is_idempotent(
    async_client: AsyncClient,
    db_session: AsyncSession,
    engine: AsyncEngine,
    test_user: Any,
) -> None:
    """POST /clean-expired soft-deletes expired rows and then returns 0."""
    now = datetime.now(timezone.utc)
    expired_one = ScanSession(
        name='Expired API Session 1',
        user_id=test_user.id,
        items=[],
        expires_at=now - timedelta(days=2),
    )
    expired_two = ScanSession(
        name='Expired API Session 2',
        user_id=test_user.id,
        items=[],
        expires_at=now - timedelta(days=1),
    )
    created = [expired_one, expired_two]
    db_session.add_all(created)
    await db_session.commit()
    for item in created:
        await db_session.refresh(item)

    session_factory = async_sessionmaker(
        engine, class_=AsyncSession, expire_on_commit=False, autoflush=False
    )
    try:
        response = await async_client.post('/api/v1/scan-sessions/clean-expired')
        assert response.status_code == status.HTTP_200_OK
        assert response.json()['cleaned_count'] >= 2

        async with session_factory() as fresh_session:
            for item in created:
                row = await fresh_session.get(ScanSession, item.id)
                assert row is not None
                assert row.deleted_at is not None

        response = await async_client.post('/api/v1/scan-sessions/clean-expired')
        assert response.status_code == status.HTTP_200_OK
        assert response.json() == {'cleaned_count': 0}
    finally:
        for item in created:
            await db_session.delete(item)
        await db_session.commit()


async def test_expired_scan_session_by_id_crud_still_works(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_user: Any,
) -> None:
    """GET, PUT and DELETE by ID still work for an expired non-deleted row."""
    now = datetime.now(timezone.utc)
    expired = ScanSession(
        name='Expired Session By Id',
        user_id=test_user.id,
        items=[],
        expires_at=now - timedelta(days=1),
    )
    db_session.add(expired)
    await db_session.commit()
    await db_session.refresh(expired)
    session_id = expired.id

    try:
        response = await async_client.get(f'/api/v1/scan-sessions/{session_id}')
        assert response.status_code == status.HTTP_200_OK
        assert response.json()['id'] == session_id

        response = await async_client.put(
            f'/api/v1/scan-sessions/{session_id}',
            json={'name': 'Renamed Expired Session'},
        )
        assert response.status_code == status.HTTP_200_OK
        assert response.json()['name'] == 'Renamed Expired Session'

        response = await async_client.delete(f'/api/v1/scan-sessions/{session_id}')
        assert response.status_code == status.HTTP_204_NO_CONTENT
    finally:
        row = await db_session.get(ScanSession, session_id)
        if row is not None:
            await db_session.delete(row)
            await db_session.commit()
