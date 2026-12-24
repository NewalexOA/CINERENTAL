"""Atomicity tests for document update."""

from typing import Any, Dict, Optional, Tuple
from unittest.mock import AsyncMock, patch

import pytest
from fastapi import status
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from backend.exceptions import StatusTransitionError
from backend.models import Client, Document, DocumentStatus, DocumentType
from backend.repositories.base import BaseRepository
from backend.services.document import DocumentService

INITIAL_FILE_PATH = '/test/contract.pdf'
INITIAL_NOTES = 'Initial notes'
INITIAL_TITLE = 'Test Contract'
INITIAL_DESCRIPTION = 'Test contract description'


async def create_document(
    db_session: AsyncSession,
    client: Client,
    *,
    doc_status: DocumentStatus = DocumentStatus.DRAFT,
    file_path: str = INITIAL_FILE_PATH,
    notes: str = INITIAL_NOTES,
    title: str = INITIAL_TITLE,
    description: str = INITIAL_DESCRIPTION,
) -> Document:
    """Create a document for update atomicity tests."""
    document = Document(
        client_id=client.id,
        booking_id=None,
        type=DocumentType.CONTRACT,
        file_path=file_path,
        title=title,
        description=description,
        file_name='contract.pdf',
        file_size=1024,
        mime_type='application/pdf',
        notes=notes,
        status=doc_status,
    )
    db_session.add(document)
    await db_session.commit()
    await db_session.refresh(document)
    return document


async def load_document(
    engine: AsyncEngine,
    document_id: int,
) -> Optional[Document]:
    """Read document state in a fresh PostgreSQL session."""
    session_factory = async_sessionmaker(engine)
    async with session_factory() as session:
        document: Optional[Document] = await session.scalar(
            select(Document).where(Document.id == document_id)
        )
        return document


def make_recording_update(
    fail: bool = False,
) -> Tuple[Any, Dict[str, Any]]:
    """Wrap BaseRepository.update to record commit flags and optionally fail."""
    original_update = BaseRepository.update
    calls: Dict[str, Any] = {'count': 0, 'commit_args': []}

    async def update(
        repository: BaseRepository[Any],
        instance: Any,
        commit: bool = True,
    ) -> Any:
        calls['count'] += 1
        calls['commit_args'].append(commit)
        if fail:
            raise RuntimeError('injected document update failure')
        if commit:
            return await original_update(repository, instance)
        return await original_update(repository, instance, commit=False)

    return update, calls


async def run_service_update(
    db_session: AsyncSession,
    document_id: int,
    *,
    file_path: Optional[str] = None,
    notes: Optional[str] = None,
    doc_status: Optional[DocumentStatus] = None,
) -> Tuple[Document, Dict[str, Any], AsyncMock, AsyncMock]:
    """Call DocumentService.update_document with transaction spies."""
    service = DocumentService(db_session)
    commit_spy = AsyncMock(wraps=db_session.commit)
    rollback_spy = AsyncMock(wraps=db_session.rollback)
    recording_update, update_calls = make_recording_update()

    with (
        patch.object(db_session, 'commit', commit_spy),
        patch.object(db_session, 'rollback', rollback_spy),
        patch.object(BaseRepository, 'update', recording_update),
    ):
        updated = await service.update_document(
            document_id,
            file_path=file_path,
            notes=notes,
            status=doc_status,
        )

    return updated, update_calls, commit_spy, rollback_spy


def assert_single_commit_update(
    update_calls: Dict[str, Any],
    commit_spy: AsyncMock,
    rollback_spy: AsyncMock,
) -> None:
    """Assert one commit=False repository update and one session commit."""
    assert update_calls['count'] == 1
    assert update_calls['commit_args'] == [False]
    assert commit_spy.await_count == 1
    assert rollback_spy.await_count == 0


class TestDocumentUpdateAtomicityFailure:
    """CAP-1, CAP-2 and CAP-5 failure scenarios."""

    @pytest.mark.asyncio
    async def test_put_invalid_transition_keeps_document_unchanged(
        self,
        async_client: AsyncClient,
        db_session: AsyncSession,
        engine: AsyncEngine,
        test_client: Client,
    ) -> None:
        """PUT with a forbidden transition returns 400 and writes nothing."""
        document = await create_document(db_session, test_client)
        document_id = document.id

        commit_spy = AsyncMock(wraps=db_session.commit)
        rollback_spy = AsyncMock(wraps=db_session.rollback)
        recording_update, update_calls = make_recording_update()

        with (
            patch.object(db_session, 'commit', commit_spy),
            patch.object(db_session, 'rollback', rollback_spy),
            patch.object(BaseRepository, 'update', recording_update),
        ):
            response = await async_client.put(
                f'/api/v1/documents/{document_id}',
                json={'file_path': '/new.pdf', 'status': 'APPROVED'},
            )

        assert response.status_code == status.HTTP_400_BAD_REQUEST

        stored = await load_document(engine, document_id)
        assert stored is not None
        assert stored.file_path == INITIAL_FILE_PATH
        assert stored.notes == INITIAL_NOTES
        assert stored.status == DocumentStatus.DRAFT
        assert update_calls['count'] == 0
        assert commit_spy.await_count == 0
        assert rollback_spy.await_count == 0

    @pytest.mark.asyncio
    async def test_service_invalid_transition_raises_before_mutation(
        self,
        db_session: AsyncSession,
        engine: AsyncEngine,
        test_client: Client,
    ) -> None:
        """A forbidden transition raises before changing any document field."""
        document = await create_document(db_session, test_client)
        document_id = document.id
        service = DocumentService(db_session)

        commit_spy = AsyncMock(wraps=db_session.commit)
        rollback_spy = AsyncMock(wraps=db_session.rollback)
        recording_update, update_calls = make_recording_update()

        with (
            patch.object(db_session, 'commit', commit_spy),
            patch.object(db_session, 'rollback', rollback_spy),
            patch.object(BaseRepository, 'update', recording_update),
        ):
            with pytest.raises(StatusTransitionError):
                await service.update_document(
                    document_id,
                    file_path='/new.pdf',
                    notes='New notes',
                    status=DocumentStatus.APPROVED,
                )

        assert document.file_path == INITIAL_FILE_PATH
        assert document.notes == INITIAL_NOTES
        assert document.status == DocumentStatus.DRAFT

        stored = await load_document(engine, document_id)
        assert stored is not None
        assert stored.file_path == INITIAL_FILE_PATH
        assert stored.notes == INITIAL_NOTES
        assert stored.status == DocumentStatus.DRAFT
        assert update_calls['count'] == 0
        assert commit_spy.await_count == 0
        assert rollback_spy.await_count == 0

    @pytest.mark.asyncio
    async def test_repository_update_failure_rolls_back(
        self,
        db_session: AsyncSession,
        engine: AsyncEngine,
        test_client: Client,
    ) -> None:
        """A failure inside repository.update(commit=False) rolls back once."""
        document = await create_document(db_session, test_client)
        document_id = document.id
        service = DocumentService(db_session)

        commit_spy = AsyncMock(wraps=db_session.commit)
        rollback_spy = AsyncMock(wraps=db_session.rollback)
        failing_update, update_calls = make_recording_update(fail=True)

        with (
            patch.object(db_session, 'commit', commit_spy),
            patch.object(db_session, 'rollback', rollback_spy),
            patch.object(BaseRepository, 'update', failing_update),
        ):
            with pytest.raises(RuntimeError, match='injected document update failure'):
                await service.update_document(
                    document_id,
                    file_path='/new.pdf',
                    notes='New notes',
                    status=DocumentStatus.PENDING,
                )

        assert update_calls['count'] == 1
        assert update_calls['commit_args'] == [False]
        assert commit_spy.await_count == 0
        assert rollback_spy.await_count == 1

        stored = await load_document(engine, document_id)
        assert stored is not None
        assert stored.file_path == INITIAL_FILE_PATH
        assert stored.notes == INITIAL_NOTES
        assert stored.status == DocumentStatus.DRAFT

    @pytest.mark.asyncio
    async def test_commit_failure_rolls_back(
        self,
        db_session: AsyncSession,
        engine: AsyncEngine,
        test_client: Client,
    ) -> None:
        """A failing session.commit rolls back once and propagates the error."""
        document = await create_document(db_session, test_client)
        document_id = document.id
        service = DocumentService(db_session)

        commit_spy = AsyncMock(side_effect=RuntimeError('injected commit failure'))
        rollback_spy = AsyncMock(wraps=db_session.rollback)
        recording_update, update_calls = make_recording_update()

        with (
            patch.object(db_session, 'commit', commit_spy),
            patch.object(db_session, 'rollback', rollback_spy),
            patch.object(BaseRepository, 'update', recording_update),
        ):
            with pytest.raises(RuntimeError, match='injected commit failure'):
                await service.update_document(
                    document_id,
                    file_path='/new.pdf',
                    notes='New notes',
                    status=DocumentStatus.PENDING,
                )

        assert commit_spy.await_count == 1
        assert rollback_spy.await_count == 1
        assert update_calls['count'] == 1
        assert update_calls['commit_args'] == [False]

        stored = await load_document(engine, document_id)
        assert stored is not None
        assert stored.file_path == INITIAL_FILE_PATH
        assert stored.notes == INITIAL_NOTES
        assert stored.status == DocumentStatus.DRAFT


class TestDocumentUpdateAtomicitySuccess:
    """CAP-3 success scenarios."""

    @pytest.mark.asyncio
    async def test_put_updates_file_path_and_status_in_one_commit(
        self,
        async_client: AsyncClient,
        db_session: AsyncSession,
        engine: AsyncEngine,
        test_client: Client,
    ) -> None:
        """A valid PUT updates file_path and status in one transaction."""
        document = await create_document(db_session, test_client)
        document_id = document.id

        commit_spy = AsyncMock(wraps=db_session.commit)
        rollback_spy = AsyncMock(wraps=db_session.rollback)
        recording_update, update_calls = make_recording_update()

        with (
            patch.object(db_session, 'commit', commit_spy),
            patch.object(db_session, 'rollback', rollback_spy),
            patch.object(BaseRepository, 'update', recording_update),
        ):
            response = await async_client.put(
                f'/api/v1/documents/{document_id}',
                json={'file_path': '/approved.pdf', 'status': 'PENDING'},
            )

        assert response.status_code == status.HTTP_200_OK
        result = response.json()
        assert result['id'] == document_id
        assert result['file_path'] == '/approved.pdf'
        assert result['status'] == 'PENDING'
        assert result['title'] == INITIAL_TITLE
        assert result['description'] == INITIAL_DESCRIPTION

        assert_single_commit_update(update_calls, commit_spy, rollback_spy)

        stored = await load_document(engine, document_id)
        assert stored is not None
        assert stored.file_path == '/approved.pdf'
        assert stored.status == DocumentStatus.PENDING
        assert stored.notes == INITIAL_NOTES
        assert stored.title == INITIAL_TITLE
        assert stored.description == INITIAL_DESCRIPTION

    @pytest.mark.asyncio
    async def test_service_update_fields_in_one_transaction(
        self,
        db_session: AsyncSession,
        engine: AsyncEngine,
        test_client: Client,
    ) -> None:
        """Service updates file_path, notes and status with a single commit."""
        document = await create_document(db_session, test_client)
        document_id = document.id

        updated, update_calls, commit_spy, rollback_spy = await run_service_update(
            db_session,
            document_id,
            file_path='/full.pdf',
            notes='Updated notes',
            doc_status=DocumentStatus.PENDING,
        )
        assert updated.file_path == '/full.pdf'
        assert updated.notes == 'Updated notes'
        assert updated.status == DocumentStatus.PENDING
        assert_single_commit_update(update_calls, commit_spy, rollback_spy)

        stored = await load_document(engine, document_id)
        assert stored is not None
        assert stored.file_path == '/full.pdf'
        assert stored.notes == 'Updated notes'
        assert stored.status == DocumentStatus.PENDING

        updated, update_calls, commit_spy, rollback_spy = await run_service_update(
            db_session,
            document_id,
            file_path='/only-path.pdf',
        )
        assert updated.file_path == '/only-path.pdf'
        assert updated.notes == 'Updated notes'
        assert updated.status == DocumentStatus.PENDING
        assert_single_commit_update(update_calls, commit_spy, rollback_spy)

        stored = await load_document(engine, document_id)
        assert stored is not None
        assert stored.file_path == '/only-path.pdf'
        assert stored.notes == 'Updated notes'
        assert stored.status == DocumentStatus.PENDING

        updated, update_calls, commit_spy, rollback_spy = await run_service_update(
            db_session,
            document_id,
            doc_status=DocumentStatus.PENDING,
        )
        assert updated.file_path == '/only-path.pdf'
        assert updated.notes == 'Updated notes'
        assert updated.status == DocumentStatus.PENDING
        assert_single_commit_update(update_calls, commit_spy, rollback_spy)

        stored = await load_document(engine, document_id)
        assert stored is not None
        assert stored.file_path == '/only-path.pdf'
        assert stored.notes == 'Updated notes'
        assert stored.status == DocumentStatus.PENDING
