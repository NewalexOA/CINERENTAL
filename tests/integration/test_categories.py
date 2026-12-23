"""Category API integration tests."""

from datetime import datetime, timezone
from typing import Any, Dict, List, TypedDict, cast

import pytest
from httpx import AsyncClient
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from backend.models.category import Category
from tests.conftest import async_test


class CategoryData(TypedDict):
    """Category data type."""

    id: int
    name: str
    description: str


class CategoryWithCount(CategoryData):
    """Category data with equipment count."""

    equipment_count: int


def get_category_attr(category: Category, attr: str) -> Any:
    """Get category attribute by name."""
    return getattr(category, attr)


async def create_category_in_db(
    db_session: AsyncSession,
    name: str,
    parent_id: int | None = None,
) -> Category:
    """Create category directly in database."""
    category = Category(
        name=name,
        description=f'{name} description',
        parent_id=parent_id,
    )
    db_session.add(category)
    await db_session.commit()
    await db_session.refresh(category)
    return category


async def get_stored_parent_id(
    db_session: AsyncSession, category_id: int
) -> int | None:
    """Read category.parent_id directly from database."""
    result = await db_session.execute(
        select(Category.parent_id).where(Category.id == category_id)
    )
    return result.scalar_one()


async def get_stored_name(db_session: AsyncSession, category_id: int) -> str:
    """Read category.name directly from database."""
    result = await db_session.execute(
        select(Category.name).where(Category.id == category_id)
    )
    return result.scalar_one()


async def set_parent_id_directly(
    db_session: AsyncSession,
    category_id: int,
    parent_id: int | None,
) -> None:
    """Set category.parent_id bypassing the service."""
    await db_session.execute(
        update(Category).where(Category.id == category_id).values(parent_id=parent_id)
    )
    await db_session.commit()


async def soft_delete_category(db_session: AsyncSession, category: Category) -> None:
    """Soft-delete category directly in database."""
    await db_session.execute(
        update(Category)
        .where(Category.id == category.id)
        .values(deleted_at=datetime.now(timezone.utc))
    )
    await db_session.commit()
    await db_session.refresh(category)


@async_test
async def test_create_category(
    async_client: AsyncClient,
    db_session: AsyncSession,
) -> None:
    """Test creating new category."""
    data: Dict[str, str] = {
        'name': 'Test Category',
        'description': 'Test Description',
    }
    response = await async_client.post('/api/v1/categories/', json=data)
    assert response.status_code == 201
    result = cast(CategoryData, response.json())
    assert result['name'] == data['name']
    assert result['description'] == data['description']


@async_test
async def test_create_category_duplicate_name(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_category: Category,
) -> None:
    """Test creating category with duplicate name."""
    data: Dict[str, str] = {
        'name': get_category_attr(test_category, 'name'),
        'description': 'Another description',
    }
    response = await async_client.post('/api/v1/categories/', json=data)
    assert response.status_code == 409


@async_test
async def test_get_categories(
    async_client: AsyncClient,
    test_category: Category,
) -> None:
    """Test getting all categories."""
    response = await async_client.get('/api/v1/categories/')
    assert response.status_code == 200
    data = cast(List[CategoryData], response.json())
    assert len(data) >= 1

    try:
        category_data = next(
            cat
            for cat in data
            if cat['name'] == get_category_attr(test_category, 'name')
        )
    except StopIteration:
        raise AssertionError('Category not found in response')

    assert category_data['id'] == get_category_attr(test_category, 'id')
    category_desc = get_category_attr(test_category, 'description')
    assert category_data['description'] == category_desc


@async_test
async def test_get_categories_with_equipment_count(
    async_client: AsyncClient,
    test_category: Category,
) -> None:
    """Test getting categories with equipment count."""
    response = await async_client.get('/api/v1/categories/with-equipment-count')
    assert response.status_code == 200
    data = cast(List[CategoryWithCount], response.json())
    assert len(data) >= 1

    try:
        category_data = next(
            cat
            for cat in data
            if cat['name'] == get_category_attr(test_category, 'name')
        )
    except StopIteration:
        raise AssertionError('Category not found in response')

    assert category_data['id'] == get_category_attr(test_category, 'id')
    assert 'equipment_count' in category_data
    assert isinstance(category_data['equipment_count'], int)


@async_test
async def test_get_category(
    async_client: AsyncClient,
    test_category: Category,
) -> None:
    """Test getting category by ID."""
    category_id = get_category_attr(test_category, 'id')
    response = await async_client.get(f'/api/v1/categories/{category_id}')
    assert response.status_code == 200
    data = cast(CategoryData, response.json())
    assert data['id'] == category_id
    assert data['name'] == get_category_attr(test_category, 'name')
    assert data['description'] == get_category_attr(test_category, 'description')


@async_test
async def test_get_category_not_found(
    async_client: AsyncClient,
) -> None:
    """Test getting non-existent category."""
    response = await async_client.get('/api/v1/categories/999999')
    assert response.status_code == 404


@async_test
async def test_update_category(
    async_client: AsyncClient,
    test_category: Category,
) -> None:
    """Test updating category."""
    category_id = get_category_attr(test_category, 'id')
    data: Dict[str, str] = {
        'name': 'Updated Category',
        'description': 'Updated Description',
    }
    response = await async_client.put(
        f'/api/v1/categories/{category_id}',
        json=data,
    )
    assert response.status_code == 200
    result = cast(CategoryData, response.json())
    assert result['name'] == data['name']
    assert result['description'] == data['description']


@async_test
async def test_update_category_not_found(
    async_client: AsyncClient,
) -> None:
    """Test updating non-existent category."""
    data: Dict[str, str] = {
        'name': 'Updated Category',
        'description': 'Updated Description',
    }
    response = await async_client.put('/api/v1/categories/999999', json=data)
    assert response.status_code == 404


@async_test
async def test_delete_category(
    async_client: AsyncClient,
    test_category: Category,
) -> None:
    """Test deleting category."""
    category_id = get_category_attr(test_category, 'id')
    response = await async_client.delete(f'/api/v1/categories/{category_id}')
    assert response.status_code == 204

    # Verify category is deleted
    response = await async_client.get(f'/api/v1/categories/{category_id}')
    assert response.status_code == 404


@async_test
async def test_delete_category_not_found(
    async_client: AsyncClient,
) -> None:
    """Test deleting non-existent category."""
    response = await async_client.delete('/api/v1/categories/999999')
    assert response.status_code == 404


@async_test
async def test_search_categories(
    async_client: AsyncClient,
    test_category: Category,
) -> None:
    """Test searching categories."""
    category_name = get_category_attr(test_category, 'name')
    response = await async_client.get(f'/api/v1/categories/search/{category_name[:4]}')
    assert response.status_code == 200
    data = cast(List[CategoryData], response.json())
    assert len(data) >= 1

    try:
        category_data = next(cat for cat in data if cat['name'] == category_name)
    except StopIteration:
        raise AssertionError('Category not found in response')

    assert category_data['id'] == get_category_attr(test_category, 'id')
    category_desc = get_category_attr(test_category, 'description')
    assert category_data['description'] == category_desc


@async_test
async def test_category_fixture(test_category: Category) -> None:
    """Test category fixture."""
    assert test_category.name == 'Test Category'
    assert test_category.description == 'Test Description'


@pytest.mark.parametrize('method', ['PUT', 'PATCH'])
@async_test
async def test_update_category_resets_parent_id(
    async_client: AsyncClient,
    db_session: AsyncSession,
    method: str,
) -> None:
    """Explicit parent_id: null moves category to root for PUT and PATCH."""
    parent = await create_category_in_db(db_session, f'Parent Reset {method}')
    child = await create_category_in_db(
        db_session,
        f'Child Reset {method}',
        parent_id=parent.id,
    )

    response = await async_client.request(
        method,
        f'/api/v1/categories/{child.id}',
        json={'parent_id': None},
    )

    assert response.status_code == 200
    payload = cast(Dict[str, Any], response.json())
    assert payload['parent_id'] is None

    repeated = await async_client.get(f'/api/v1/categories/{child.id}')
    assert repeated.status_code == 200
    assert cast(Dict[str, Any], repeated.json())['parent_id'] is None
    assert await get_stored_parent_id(db_session, child.id) is None


@pytest.mark.parametrize('method', ['PUT', 'PATCH'])
@async_test
async def test_update_category_without_parent_id_preserves_parent(
    async_client: AsyncClient,
    db_session: AsyncSession,
    method: str,
) -> None:
    """Missing parent_id key keeps the current parent for PUT and PATCH."""
    parent = await create_category_in_db(db_session, f'Parent Keep {method}')
    child = await create_category_in_db(
        db_session,
        f'Child Keep {method}',
        parent_id=parent.id,
    )
    new_name = f'Child Renamed {method}'

    response = await async_client.request(
        method,
        f'/api/v1/categories/{child.id}',
        json={'name': new_name},
    )

    assert response.status_code == 200
    payload = cast(Dict[str, Any], response.json())
    assert payload['name'] == new_name
    assert payload['parent_id'] == parent.id

    repeated = await async_client.get(f'/api/v1/categories/{child.id}')
    assert repeated.status_code == 200
    repeated_payload = cast(Dict[str, Any], repeated.json())
    assert repeated_payload['name'] == new_name
    assert repeated_payload['parent_id'] == parent.id
    assert await get_stored_parent_id(db_session, child.id) == parent.id


@pytest.mark.parametrize('method', ['PUT', 'PATCH'])
@async_test
async def test_update_category_moves_under_deep_parent(
    async_client: AsyncClient,
    db_session: AsyncSession,
    method: str,
) -> None:
    """Category can be moved under a valid parent at depth two or deeper."""
    root = await create_category_in_db(db_session, f'Deep Root {method}')
    middle = await create_category_in_db(
        db_session,
        f'Deep Middle {method}',
        parent_id=root.id,
    )
    leaf = await create_category_in_db(
        db_session,
        f'Deep Leaf {method}',
        parent_id=middle.id,
    )
    target = await create_category_in_db(db_session, f'Deep Target {method}')

    response = await async_client.request(
        method,
        f'/api/v1/categories/{target.id}',
        json={'parent_id': leaf.id},
    )

    assert response.status_code == 200
    payload = cast(Dict[str, Any], response.json())
    assert payload['parent_id'] == leaf.id

    repeated = await async_client.get(f'/api/v1/categories/{target.id}')
    assert repeated.status_code == 200
    assert cast(Dict[str, Any], repeated.json())['parent_id'] == leaf.id
    assert await get_stored_parent_id(db_session, target.id) == leaf.id


@pytest.mark.parametrize('method', ['PUT', 'PATCH'])
@async_test
async def test_update_category_missing_parent_returns_404(
    async_client: AsyncClient,
    db_session: AsyncSession,
    method: str,
) -> None:
    """Non-existent parent_id returns 404 and leaves category unchanged."""
    target = await create_category_in_db(db_session, f'Missing Target {method}')

    response = await async_client.request(
        method,
        f'/api/v1/categories/{target.id}',
        json={'parent_id': 999999},
    )

    assert response.status_code == 404
    assert await get_stored_parent_id(db_session, target.id) is None


@pytest.mark.parametrize('method', ['PUT', 'PATCH'])
@async_test
async def test_update_category_soft_deleted_parent_returns_404(
    async_client: AsyncClient,
    db_session: AsyncSession,
    method: str,
) -> None:
    """Soft-deleted direct parent returns 404 and leaves category unchanged."""
    parent = await create_category_in_db(db_session, f'Deleted Parent {method}')
    target = await create_category_in_db(db_session, f'Deleted Target {method}')
    await soft_delete_category(db_session, parent)

    response = await async_client.request(
        method,
        f'/api/v1/categories/{target.id}',
        json={'parent_id': parent.id},
    )

    assert response.status_code == 404
    assert await get_stored_parent_id(db_session, target.id) is None


@pytest.mark.parametrize('method', ['PUT', 'PATCH'])
@async_test
async def test_update_category_with_soft_deleted_ancestor_succeeds(
    async_client: AsyncClient,
    db_session: AsyncSession,
    method: str,
) -> None:
    """Ancestor traversal stops at a soft-deleted ancestor as at a root."""
    deleted_ancestor = await create_category_in_db(
        db_session,
        f'Deleted Ancestor {method}',
    )
    parent = await create_category_in_db(
        db_session,
        f'Ancestor Parent {method}',
        parent_id=deleted_ancestor.id,
    )
    target = await create_category_in_db(db_session, f'Ancestor Target {method}')
    await soft_delete_category(db_session, deleted_ancestor)

    response = await async_client.request(
        method,
        f'/api/v1/categories/{target.id}',
        json={'parent_id': parent.id},
    )

    assert response.status_code == 200
    payload = cast(Dict[str, Any], response.json())
    assert payload['parent_id'] == parent.id
    assert await get_stored_parent_id(db_session, target.id) == parent.id


@pytest.mark.parametrize('method', ['PUT', 'PATCH'])
@async_test
async def test_update_category_self_parent_returns_400(
    async_client: AsyncClient,
    db_session: AsyncSession,
    method: str,
) -> None:
    """Category cannot be set as its own parent."""
    target = await create_category_in_db(db_session, f'Self Parent {method}')

    response = await async_client.request(
        method,
        f'/api/v1/categories/{target.id}',
        json={'parent_id': target.id},
    )

    assert response.status_code == 400
    payload = cast(Dict[str, Any], response.json())
    assert payload['detail'] == 'Category cannot be its own parent'
    assert await get_stored_parent_id(db_session, target.id) is None


@pytest.mark.parametrize('method', ['PUT', 'PATCH'])
@async_test
async def test_update_category_descendant_cycle_returns_400(
    async_client: AsyncClient,
    db_session: AsyncSession,
    method: str,
) -> None:
    """Moving a category under its own descendant is rejected."""
    first = await create_category_in_db(db_session, f'Cycle A {method}')
    second = await create_category_in_db(
        db_session,
        f'Cycle B {method}',
        parent_id=first.id,
    )
    third = await create_category_in_db(
        db_session,
        f'Cycle C {method}',
        parent_id=second.id,
    )

    response = await async_client.request(
        method,
        f'/api/v1/categories/{first.id}',
        json={'parent_id': third.id},
    )

    assert response.status_code == 400
    payload = cast(Dict[str, Any], response.json())
    assert payload['detail'] == 'Circular reference detected in category hierarchy'
    assert await get_stored_parent_id(db_session, first.id) is None


@pytest.mark.parametrize('method', ['PUT', 'PATCH'])
@async_test
async def test_update_category_ancestor_cycle_returns_400(
    async_client: AsyncClient,
    db_session: AsyncSession,
    method: str,
) -> None:
    """Cycle in the existing ancestor chain is rejected without recursion."""
    node_d = await create_category_in_db(db_session, f'Loop D {method}')
    node_e = await create_category_in_db(db_session, f'Loop E {method}')
    target = await create_category_in_db(db_session, f'Loop Target {method}')
    await set_parent_id_directly(db_session, node_d.id, node_e.id)
    await set_parent_id_directly(db_session, node_e.id, node_d.id)
    await db_session.refresh(node_d)
    await db_session.refresh(node_e)

    response = await async_client.request(
        method,
        f'/api/v1/categories/{target.id}',
        json={'parent_id': node_d.id},
    )

    assert response.status_code == 400
    payload = cast(Dict[str, Any], response.json())
    assert payload['detail'] == 'Circular reference detected in category hierarchy'
    assert await get_stored_parent_id(db_session, target.id) is None


@pytest.mark.parametrize('method', ['PUT', 'PATCH'])
@async_test
async def test_update_category_explicit_soft_deleted_current_parent_succeeds(
    async_client: AsyncClient,
    db_session: AsyncSession,
    method: str,
) -> None:
    """Explicit parent_id equal to soft-deleted current parent is accepted."""
    parent = await create_category_in_db(db_session, f'Current Parent {method}')
    child = await create_category_in_db(
        db_session,
        f'Current Child {method}',
        parent_id=parent.id,
    )
    await soft_delete_category(db_session, parent)

    response = await async_client.request(
        method,
        f'/api/v1/categories/{child.id}',
        json={'parent_id': parent.id},
    )

    assert response.status_code == 200
    payload = cast(Dict[str, Any], response.json())
    assert payload['parent_id'] == parent.id
    assert await get_stored_parent_id(db_session, child.id) == parent.id


@pytest.mark.parametrize('method', ['PUT', 'PATCH'])
@pytest.mark.parametrize('failure_case', ['missing_parent', 'descendant_cycle'])
@async_test
async def test_update_category_validation_failure_leaves_row_unchanged(
    async_client: AsyncClient,
    db_session: AsyncSession,
    method: str,
    failure_case: str,
) -> None:
    """Failed validation leaves both name and parent_id unchanged in DB."""
    if failure_case == 'missing_parent':
        parent = await create_category_in_db(
            db_session,
            f'Unchanged Parent {method}',
        )
        target = await create_category_in_db(
            db_session,
            f'Unchanged Target {method}',
            parent_id=parent.id,
        )
        request_parent_id = 999999
        expected_status = 404
        expected_parent_id: int | None = parent.id
    else:
        target = await create_category_in_db(
            db_session,
            f'Unchanged A {method}',
        )
        second = await create_category_in_db(
            db_session,
            f'Unchanged B {method}',
            parent_id=target.id,
        )
        third = await create_category_in_db(
            db_session,
            f'Unchanged C {method}',
            parent_id=second.id,
        )
        request_parent_id = third.id
        expected_status = 400
        expected_parent_id = None

    original_name = target.name

    response = await async_client.request(
        method,
        f'/api/v1/categories/{target.id}',
        json={
            'name': 'Should Not Apply',
            'parent_id': request_parent_id,
        },
    )

    assert response.status_code == expected_status
    assert await get_stored_name(db_session, target.id) == original_name
    assert await get_stored_parent_id(db_session, target.id) == expected_parent_id
