"""Base repository module."""

from datetime import datetime, timezone
from typing import Generic, List, Optional, Type, TypeVar, Union
from uuid import UUID

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from backend.models.core import Base

ModelType = TypeVar('ModelType', bound=Base)


class BaseRepository(Generic[ModelType]):
    """Base repository class.

    This class provides basic CRUD operations for models.
    """

    model: Type[ModelType]

    def __init__(self, session: AsyncSession, model: Type[ModelType]) -> None:
        """Initialize repository.

        Args:
            session: SQLAlchemy async session
            model: SQLAlchemy model class
        """
        self.session = session
        self.model = model

    async def get(
        self,
        id: Union[int, UUID],
        include_deleted: bool = False,
    ) -> Optional[ModelType]:
        """Get entity by ID.

        Args:
            id: Entity ID
            include_deleted: Whether to include deleted entities

        Returns:
            Entity if found, None otherwise
        """
        conditions = [self.model.id == id]
        if not include_deleted:
            conditions.append(self.model.deleted_at.is_(None))

        query = select(self.model).where(*conditions)
        result = await self.session.execute(query)
        return result.scalar_one_or_none()

    async def get_all(self) -> List[ModelType]:
        """Get all entities.

        Returns:
            List of entities
        """
        query = select(self.model).where(
            self.model.deleted_at.is_(None),
        )
        result = await self.session.execute(query)
        return list(result.scalars().all())

    async def create(self, instance: ModelType, commit: bool = True) -> ModelType:
        """Create new record.

        Args:
            instance: Model instance to create
            commit: Commit the transaction. When False the change is only
                flushed, no internal session.rollback() is performed on
                exception, and the caller owns the transaction. When True a
                single commit is performed on success and a single rollback
                on exception.

        Returns:
            Created record

        Raises:
            SQLAlchemyError: If database operation fails. With commit=False
                the exception propagates without an internal rollback and the
                caller owns the transaction; with commit=True the session is
                rolled back once before the exception is re-raised.
        """
        try:
            self.session.add(instance)
            await self.session.flush()
            await self.session.refresh(instance)
            if commit:
                await self.session.commit()
            return instance
        except Exception as e:
            if commit:
                await self.session.rollback()
            raise e

    async def update(self, instance: ModelType, commit: bool = True) -> ModelType:
        """Update record.

        Args:
            instance: Model instance to update
            commit: Commit the transaction. When False the change is only
                flushed, no internal session.rollback() is performed on
                exception, and the caller owns the transaction. When True a
                single commit is performed on success and a single rollback
                on exception.

        Returns:
            Updated record

        Raises:
            SQLAlchemyError: If database operation fails. With commit=False
                the exception propagates without an internal rollback and the
                caller owns the transaction; with commit=True the session is
                rolled back once before the exception is re-raised.
        """
        try:
            self.session.add(instance)
            await self.session.flush()
            await self.session.refresh(instance)
            if commit:
                await self.session.commit()
            return instance
        except Exception as e:
            if commit:
                await self.session.rollback()
            raise e

    async def delete(self, id: Union[int, UUID], commit: bool = True) -> bool:
        """Delete record.

        Args:
            id: Record ID
            commit: Commit the transaction. When True a single commit is
                executed after the DELETE. When False the DELETE is executed
                in session.execute and then followed by session.flush()
                without commit or rollback, so a caller can commit several
                operations atomically.

        Returns:
            True if record was deleted, False otherwise

        Raises:
            SQLAlchemyError: If database operation fails. No internal
                rollback is performed in either mode; with commit=False the
                exception propagates and the caller owns the transaction.
        """
        query = delete(self.model).where(self.model.id == id)
        result = await self.session.execute(query)
        if commit:
            await self.session.commit()
        else:
            await self.session.flush()
        # Use getattr for compatibility with different SQLAlchemy type stubs
        rowcount = getattr(result, 'rowcount', 0)
        return bool(rowcount and rowcount > 0)

    async def exists(self, id: Union[int, UUID]) -> bool:
        """Check if entity exists by ID.

        Args:
            id: Entity ID

        Returns:
            True if entity exists, False otherwise
        """
        query = select(self.model.id).where(self.model.id == id)
        result = await self.session.execute(query)
        return result.scalar_one_or_none() is not None

    async def soft_delete(
        self, id: Union[int, UUID], commit: bool = True
    ) -> Optional[ModelType]:
        """Soft delete record.

        Args:
            id: Record ID
            commit: Commit the transaction. When False the change is only
                flushed, so a caller can commit several deletes atomically.
                On exception with commit=False no internal rollback is
                performed and the caller owns the transaction.

        Returns:
            Deleted record if found, None otherwise

        Raises:
            SQLAlchemyError: If database operation fails. With commit=False
                the exception propagates without an internal rollback and the
                caller owns the transaction.
        """
        try:
            instance = await self.get(id)
            if instance:
                instance.deleted_at = datetime.now(timezone.utc)
                await self.session.flush()
                await self.session.refresh(instance)
                if commit:
                    await self.session.commit()
            return instance
        except Exception as e:
            if commit:
                await self.session.rollback()
            raise e

    async def search(
        self,
        query_str: str,
        sort_by: Optional[str] = None,
        sort_order: Optional[str] = 'asc',
        include_deleted: bool = False,
    ) -> List[ModelType]:
        """Search entities, optionally sorted and including deleted.

        Args:
            query_str: Search query string.
            sort_by: Field name to sort by.
            sort_order: Sort order ('asc' or 'desc').
            include_deleted: Whether to include deleted entities.

        Returns:
            List of matching entities.

        Raises:
            NotImplementedError: If not implemented by child class.
        """
        raise NotImplementedError
