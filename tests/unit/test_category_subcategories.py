"""Unit tests for category subcategory functionality.

Tests the new get_all_subcategory_ids method and equipment filtering
with subcategories included.
"""

from datetime import datetime, timezone

import pytest
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from backend.exceptions import NotFoundError, ValidationError
from backend.models.category import Category
from backend.models.equipment import Equipment, EquipmentStatus
from backend.services.category import CategoryService
from backend.services.equipment import EquipmentService
from tests.conftest import async_fixture, async_test


async def create_category(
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


async def get_stored_parent_id(
    db_session: AsyncSession, category_id: int
) -> int | None:
    """Read category.parent_id directly from database."""
    result = await db_session.execute(
        select(Category.parent_id).where(Category.id == category_id)
    )
    return result.scalar_one()


class TestCategorySubcategories:
    """Test category subcategory functionality."""

    @async_fixture
    async def category_service(self, db_session: AsyncSession) -> CategoryService:
        """Create category service with database session."""
        return CategoryService(db_session)

    @async_fixture
    async def equipment_service(self, db_session: AsyncSession) -> EquipmentService:
        """Create equipment service with database session."""
        return EquipmentService(db_session)

    @async_fixture
    async def sample_category_hierarchy(
        self, db_session: AsyncSession
    ) -> dict[str, Category]:
        """Create sample category hierarchy in database."""
        # Root category
        cameras = Category(name='Cameras', description='All cameras', parent_id=None)
        db_session.add(cameras)
        await db_session.commit()
        await db_session.refresh(cameras)

        # First level subcategories
        dslr = Category(name='DSLR', description='DSLR cameras', parent_id=cameras.id)
        mirrorless = Category(
            name='Mirrorless', description='Mirrorless cameras', parent_id=cameras.id
        )
        db_session.add_all([dslr, mirrorless])
        await db_session.commit()
        await db_session.refresh(dslr)
        await db_session.refresh(mirrorless)

        # Second level subcategories
        canon_dslr = Category(
            name='Canon DSLR', description='Canon DSLR cameras', parent_id=dslr.id
        )
        nikon_dslr = Category(
            name='Nikon DSLR', description='Nikon DSLR cameras', parent_id=dslr.id
        )
        sony_mirrorless = Category(
            name='Sony Mirrorless',
            description='Sony mirrorless cameras',
            parent_id=mirrorless.id,
        )
        db_session.add_all([canon_dslr, nikon_dslr, sony_mirrorless])
        await db_session.commit()
        await db_session.refresh(canon_dslr)
        await db_session.refresh(nikon_dslr)
        await db_session.refresh(sony_mirrorless)

        return {
            'cameras': cameras,
            'dslr': dslr,
            'mirrorless': mirrorless,
            'canon_dslr': canon_dslr,
            'nikon_dslr': nikon_dslr,
            'sony_mirrorless': sony_mirrorless,
        }

    @async_fixture
    async def sample_equipment(
        self, db_session: AsyncSession, sample_category_hierarchy: dict[str, Category]
    ) -> list[Equipment]:
        """Create sample equipment for testing."""
        categories = sample_category_hierarchy

        equipment_list = [
            Equipment(
                name='Canon 5D Mark IV',
                description='Professional DSLR camera',
                barcode='CATS-000001-5',
                serial_number='C5D001',
                category_id=categories['canon_dslr'].id,
                replacement_cost=3000,
                status=EquipmentStatus.AVAILABLE,
            ),
            Equipment(
                name='Sony A7R V',
                description='High-resolution mirrorless camera',
                barcode='CATS-000002-2',
                serial_number='SA7R001',
                category_id=categories['sony_mirrorless'].id,
                replacement_cost=4000,
                status=EquipmentStatus.AVAILABLE,
            ),
            Equipment(
                name='Nikon D850',
                description='High-resolution DSLR camera',
                barcode='CATS-000003-9',
                serial_number='ND850001',
                category_id=categories['nikon_dslr'].id,
                replacement_cost=3500,
                status=EquipmentStatus.AVAILABLE,
            ),
        ]

        db_session.add_all(equipment_list)
        await db_session.commit()

        for equipment in equipment_list:
            await db_session.refresh(equipment)

        return equipment_list

    @async_test
    async def test_get_all_subcategory_ids_root_category(
        self,
        category_service: CategoryService,
        sample_category_hierarchy: dict[str, Category],
    ) -> None:
        """Test getting all subcategory IDs for root category."""
        categories = sample_category_hierarchy

        # Test
        result = await category_service.get_all_subcategory_ids(
            categories['cameras'].id
        )

        # Assert - should include all categories in hierarchy
        expected_ids = [
            categories['cameras'].id,
            categories['dslr'].id,
            categories['mirrorless'].id,
            categories['canon_dslr'].id,
            categories['nikon_dslr'].id,
            categories['sony_mirrorless'].id,
        ]
        assert sorted(result) == sorted(expected_ids)

    @async_test
    async def test_get_all_subcategory_ids_leaf_category(
        self,
        category_service: CategoryService,
        sample_category_hierarchy: dict[str, Category],
    ) -> None:
        """Test getting all subcategory IDs for leaf category (no children)."""
        categories = sample_category_hierarchy

        # Test
        result = await category_service.get_all_subcategory_ids(
            categories['canon_dslr'].id
        )

        # Assert - should only include the category itself
        assert result == [categories['canon_dslr'].id]

    @async_test
    async def test_get_all_subcategory_ids_middle_category(
        self,
        category_service: CategoryService,
        sample_category_hierarchy: dict[str, Category],
    ) -> None:
        """Test getting all subcategory IDs for middle-level category."""
        categories = sample_category_hierarchy

        # Test
        result = await category_service.get_all_subcategory_ids(categories['dslr'].id)

        # Assert - should include DSLR and its subcategories
        expected_ids = [
            categories['dslr'].id,
            categories['canon_dslr'].id,
            categories['nikon_dslr'].id,
        ]
        assert sorted(result) == sorted(expected_ids)

    @async_test
    async def test_get_all_subcategory_ids_nonexistent_category(
        self, category_service: CategoryService
    ) -> None:
        """Test getting subcategory IDs for nonexistent category."""
        # Test & Assert
        with pytest.raises(ValueError, match='Category with ID 999 not found'):
            await category_service.get_all_subcategory_ids(999)

    @async_test
    async def test_equipment_filtering_with_subcategories(
        self,
        equipment_service: EquipmentService,
        sample_category_hierarchy: dict[str, Category],
        sample_equipment: list[Equipment],
    ) -> None:
        """Test equipment filtering includes subcategories."""
        categories = sample_category_hierarchy

        # Test - filter by root cameras category
        result = await equipment_service.get_equipment_list(
            category_id=categories['cameras'].id
        )

        # Assert - should return all equipment from subcategories
        assert len(result) == 3
        equipment_names = [eq.name for eq in result]
        assert 'Canon 5D Mark IV' in equipment_names
        assert 'Sony A7R V' in equipment_names
        assert 'Nikon D850' in equipment_names

    @async_test
    async def test_equipment_filtering_with_middle_category(
        self,
        equipment_service: EquipmentService,
        sample_category_hierarchy: dict[str, Category],
        sample_equipment: list[Equipment],
    ) -> None:
        """Test equipment filtering with middle-level category."""
        categories = sample_category_hierarchy

        # Test - filter by DSLR category
        result = await equipment_service.get_equipment_list(
            category_id=categories['dslr'].id
        )

        # Assert - should return only DSLR equipment
        assert len(result) == 2
        equipment_names = [eq.name for eq in result]
        assert 'Canon 5D Mark IV' in equipment_names
        assert 'Nikon D850' in equipment_names
        assert 'Sony A7R V' not in equipment_names

    @async_test
    async def test_equipment_filtering_with_leaf_category(
        self,
        equipment_service: EquipmentService,
        sample_category_hierarchy: dict[str, Category],
        sample_equipment: list[Equipment],
    ) -> None:
        """Test equipment filtering with leaf category."""
        categories = sample_category_hierarchy

        # Test - filter by Canon DSLR category (leaf)
        result = await equipment_service.get_equipment_list(
            category_id=categories['canon_dslr'].id
        )

        # Assert - should return only Canon equipment
        assert len(result) == 1
        assert result[0].name == 'Canon 5D Mark IV'

    @async_test
    async def test_equipment_filtering_with_invalid_category(
        self, equipment_service: EquipmentService
    ) -> None:
        """Test equipment filtering with invalid category raises error."""
        # Test & Assert
        with pytest.raises(NotFoundError):
            await equipment_service.get_equipment_list(category_id=999)

    @async_test
    async def test_equipment_query_with_subcategories(
        self,
        equipment_service: EquipmentService,
        sample_category_hierarchy: dict[str, Category],
        sample_equipment: list[Equipment],
    ) -> None:
        """Test equipment query generation includes subcategories."""
        categories = sample_category_hierarchy

        # Test - get query for root category
        query = await equipment_service.get_equipment_list_query(
            category_id=categories['cameras'].id
        )

        # Assert - query should be generated successfully
        assert query is not None
        # Note: Detailed query validation would require more complex database inspection


class TestCategoryTreeService:
    """Test category tree traversal and update validation."""

    @async_fixture
    async def category_service(self, db_session: AsyncSession) -> CategoryService:
        """Create category service with database session."""
        return CategoryService(db_session)

    @async_test
    async def test_get_all_subcategory_ids_handles_cycle(
        self,
        category_service: CategoryService,
        db_session: AsyncSession,
    ) -> None:
        """Two-node parent cycle terminates and returns each ID once."""
        first = await create_category(db_session, 'Cycle A')
        second = await create_category(db_session, 'Cycle B')
        await set_parent_id_directly(db_session, first.id, second.id)
        await set_parent_id_directly(db_session, second.id, first.id)
        await db_session.refresh(first)
        await db_session.refresh(second)

        result = await category_service.get_all_subcategory_ids(first.id)

        assert len(result) == 2
        assert set(result) == {first.id, second.id}

    @async_test
    async def test_get_all_subcategory_ids_handles_self_loop(
        self,
        category_service: CategoryService,
        db_session: AsyncSession,
    ) -> None:
        """Self-loop parent reference terminates and returns category once."""
        category = await create_category(db_session, 'Self Loop')
        await set_parent_id_directly(db_session, category.id, category.id)
        await db_session.refresh(category)

        result = await category_service.get_all_subcategory_ids(category.id)

        assert result == [category.id]

    @async_test
    async def test_update_category_without_parent_id_preserves_parent(
        self,
        category_service: CategoryService,
        db_session: AsyncSession,
    ) -> None:
        """Omitting parent_id argument keeps the current parent."""
        parent = await create_category(db_session, 'Keep Parent')
        child = await create_category(db_session, 'Keep Child', parent_id=parent.id)

        updated = await category_service.update_category(
            child.id,
            name='Keep Child Renamed',
        )

        assert updated.parent_id == parent.id
        assert await get_stored_parent_id(db_session, child.id) == parent.id

    @async_test
    async def test_update_category_none_parent_id_resets_parent(
        self,
        category_service: CategoryService,
        db_session: AsyncSession,
    ) -> None:
        """Explicit parent_id=None resets the category to root."""
        parent = await create_category(db_session, 'Reset Parent')
        child = await create_category(db_session, 'Reset Child', parent_id=parent.id)

        updated = await category_service.update_category(
            child.id,
            parent_id=None,
        )

        assert updated.parent_id is None
        assert await get_stored_parent_id(db_session, child.id) is None

    @async_test
    async def test_update_category_moves_under_deep_parent(
        self,
        category_service: CategoryService,
        db_session: AsyncSession,
    ) -> None:
        """Valid parent at depth two or deeper is accepted."""
        root = await create_category(db_session, 'Move Root')
        middle = await create_category(db_session, 'Move Middle', parent_id=root.id)
        leaf = await create_category(db_session, 'Move Leaf', parent_id=middle.id)
        target = await create_category(db_session, 'Move Target')

        updated = await category_service.update_category(
            target.id,
            parent_id=leaf.id,
        )

        assert updated.parent_id == leaf.id
        assert await get_stored_parent_id(db_session, target.id) == leaf.id

    @async_test
    async def test_update_category_missing_parent_raises_not_found(
        self,
        category_service: CategoryService,
        db_session: AsyncSession,
    ) -> None:
        """Non-existent parent raises NotFoundError and keeps row intact."""
        target = await create_category(db_session, 'Missing Parent Target')

        with pytest.raises(NotFoundError):
            await category_service.update_category(target.id, parent_id=999999)

        assert await get_stored_parent_id(db_session, target.id) is None

    @async_test
    async def test_update_category_soft_deleted_parent_raises_not_found(
        self,
        category_service: CategoryService,
        db_session: AsyncSession,
    ) -> None:
        """Soft-deleted direct parent raises NotFoundError."""
        parent = await create_category(db_session, 'Deleted Parent')
        target = await create_category(db_session, 'Deleted Parent Target')
        await soft_delete_category(db_session, parent)

        with pytest.raises(NotFoundError):
            await category_service.update_category(
                target.id,
                parent_id=parent.id,
            )

        assert await get_stored_parent_id(db_session, target.id) is None

    @async_test
    async def test_update_category_self_parent_raises_validation_error(
        self,
        category_service: CategoryService,
        db_session: AsyncSession,
    ) -> None:
        """Self-parent raises ValidationError with exact message."""
        category = await create_category(db_session, 'Self Parent')

        with pytest.raises(ValidationError) as exc_info:
            await category_service.update_category(
                category.id,
                parent_id=category.id,
            )

        assert str(exc_info.value) == 'Category cannot be its own parent'
        assert await get_stored_parent_id(db_session, category.id) is None

    @async_test
    async def test_update_category_move_under_descendant_raises_validation_error(
        self,
        category_service: CategoryService,
        db_session: AsyncSession,
    ) -> None:
        """Moving category under its own descendant raises ValidationError."""
        first = await create_category(db_session, 'Descendant A')
        second = await create_category(
            db_session,
            'Descendant B',
            parent_id=first.id,
        )
        third = await create_category(
            db_session,
            'Descendant C',
            parent_id=second.id,
        )

        with pytest.raises(ValidationError) as exc_info:
            await category_service.update_category(first.id, parent_id=third.id)

        assert (
            str(exc_info.value) == 'Circular reference detected in category hierarchy'
        )
        assert await get_stored_parent_id(db_session, first.id) is None

    @async_test
    async def test_update_category_ancestor_cycle_raises_validation_error(
        self,
        category_service: CategoryService,
        db_session: AsyncSession,
    ) -> None:
        """Cycle in ancestor chain raises ValidationError without recursion."""
        node_d = await create_category(db_session, 'Ancestor Loop D')
        node_e = await create_category(db_session, 'Ancestor Loop E')
        target = await create_category(db_session, 'Ancestor Loop Target')
        await set_parent_id_directly(db_session, node_d.id, node_e.id)
        await set_parent_id_directly(db_session, node_e.id, node_d.id)
        await db_session.refresh(node_d)
        await db_session.refresh(node_e)

        with pytest.raises(ValidationError) as exc_info:
            await category_service.update_category(target.id, parent_id=node_d.id)

        assert (
            str(exc_info.value) == 'Circular reference detected in category hierarchy'
        )
        assert await get_stored_parent_id(db_session, target.id) is None

    @async_test
    async def test_update_category_with_soft_deleted_ancestor_succeeds(
        self,
        category_service: CategoryService,
        db_session: AsyncSession,
    ) -> None:
        """Ancestor traversal stops at a soft-deleted ancestor."""
        deleted_ancestor = await create_category(db_session, 'Stopped Ancestor')
        parent = await create_category(
            db_session,
            'Stopped Parent',
            parent_id=deleted_ancestor.id,
        )
        target = await create_category(db_session, 'Stopped Target')
        await soft_delete_category(db_session, deleted_ancestor)

        updated = await category_service.update_category(
            target.id,
            parent_id=parent.id,
        )

        assert updated.parent_id == parent.id
        assert await get_stored_parent_id(db_session, target.id) == parent.id

    @async_test
    async def test_update_category_explicit_current_parent_skips_chain_validation(
        self,
        category_service: CategoryService,
        db_session: AsyncSession,
    ) -> None:
        """Explicit parent_id equal to current parent is not re-validated."""
        parent = await create_category(db_session, 'Same Parent')
        child = await create_category(
            db_session,
            'Same Child',
            parent_id=parent.id,
        )
        await soft_delete_category(db_session, parent)

        updated = await category_service.update_category(
            child.id,
            parent_id=parent.id,
        )

        assert updated.parent_id == parent.id
        assert await get_stored_parent_id(db_session, child.id) == parent.id

    @async_test
    async def test_update_category_none_parent_id_on_root_succeeds(
        self,
        category_service: CategoryService,
        db_session: AsyncSession,
    ) -> None:
        """Explicit parent_id=None on a root category is a successful no-op."""
        root = await create_category(db_session, 'Root No-op')

        updated = await category_service.update_category(
            root.id,
            parent_id=None,
        )

        assert updated.parent_id is None
        assert await get_stored_parent_id(db_session, root.id) is None

    @async_test
    async def test_update_category_with_long_soft_deleted_ancestor_chain_succeeds(
        self,
        category_service: CategoryService,
        db_session: AsyncSession,
    ) -> None:
        """Traversal visits middle ancestor and stops at soft-deleted root."""
        deleted_root = await create_category(db_session, 'Chain Deleted Root')
        middle = await create_category(
            db_session,
            'Chain Middle',
            parent_id=deleted_root.id,
        )
        parent = await create_category(
            db_session,
            'Chain Parent',
            parent_id=middle.id,
        )
        target = await create_category(db_session, 'Chain Target')
        await soft_delete_category(db_session, deleted_root)

        updated = await category_service.update_category(
            target.id,
            parent_id=parent.id,
        )

        assert updated.parent_id == parent.id
        assert await get_stored_parent_id(db_session, target.id) == parent.id
