"""Unit tests for document status transition table."""

from unittest.mock import MagicMock

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from backend.models import DocumentStatus
from backend.services.document import DocumentService

# Section 4 of docs/specs/backend-state-transition-table.md.
ALLOWED_TRANSITIONS: dict[DocumentStatus, set[DocumentStatus]] = {
    DocumentStatus.DRAFT: {
        DocumentStatus.DRAFT,
        DocumentStatus.PENDING,
    },
    DocumentStatus.PENDING: {
        DocumentStatus.PENDING,
        DocumentStatus.UNDER_REVIEW,
        DocumentStatus.APPROVED,
        DocumentStatus.REJECTED,
    },
    DocumentStatus.UNDER_REVIEW: {
        DocumentStatus.PENDING,
        DocumentStatus.UNDER_REVIEW,
        DocumentStatus.APPROVED,
        DocumentStatus.REJECTED,
    },
    DocumentStatus.APPROVED: {
        DocumentStatus.APPROVED,
        DocumentStatus.REJECTED,
        DocumentStatus.EXPIRED,
        DocumentStatus.CANCELLED,
    },
    DocumentStatus.REJECTED: {
        DocumentStatus.DRAFT,
        DocumentStatus.PENDING,
        DocumentStatus.REJECTED,
        DocumentStatus.CANCELLED,
    },
    DocumentStatus.EXPIRED: {
        DocumentStatus.EXPIRED,
        DocumentStatus.CANCELLED,
    },
    DocumentStatus.CANCELLED: {
        DocumentStatus.CANCELLED,
    },
}

TRANSITION_CASES = [
    (current_status, new_status, new_status in ALLOWED_TRANSITIONS[current_status])
    for current_status in DocumentStatus
    for new_status in DocumentStatus
]


class TestDocumentStatusTransitions:
    """CAP-4: _is_valid_status_transition matches the transition table."""

    @pytest.fixture
    def service(self) -> DocumentService:
        """Create DocumentService without touching the database."""
        return DocumentService(MagicMock(spec=AsyncSession))

    def test_transition_table_covers_all_49_pairs(self) -> None:
        """The table covers 7 x 7 = 49 DocumentStatus pairs."""
        assert len(TRANSITION_CASES) == 49

    @pytest.mark.parametrize(
        'current_status,new_status,expected',
        TRANSITION_CASES,
        ids=[
            f'{current_status.value}->{new_status.value}'
            for current_status, new_status, _ in TRANSITION_CASES
        ],
    )
    def test_transition_matches_table(
        self,
        service: DocumentService,
        current_status: DocumentStatus,
        new_status: DocumentStatus,
        expected: bool,
    ) -> None:
        """Each of the 49 pairs matches section 4 of the transition table."""
        assert (
            service._is_valid_status_transition(current_status, new_status) is expected
        )

    def test_required_transition_examples(self, service: DocumentService) -> None:
        """Same status is allowed; DRAFT->APPROVED denied; PENDING->APPROVED allowed."""
        assert (
            service._is_valid_status_transition(
                DocumentStatus.DRAFT, DocumentStatus.DRAFT
            )
            is True
        )
        assert (
            service._is_valid_status_transition(
                DocumentStatus.DRAFT, DocumentStatus.APPROVED
            )
            is False
        )
        assert (
            service._is_valid_status_transition(
                DocumentStatus.PENDING, DocumentStatus.APPROVED
            )
            is True
        )
