"""Integration tests for the shipment-scoped acceptance endpoint."""

import asyncio
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from typing import Optional
from uuid import uuid4

import pytest
import pytest_asyncio
from httpx import AsyncClient, Response
from sqlalchemy import select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from backend.core.database import get_db
from backend.main import app
from backend.models import (
    Booking,
    BookingStatus,
    Category,
    Client,
    Equipment,
    EquipmentStatus,
    PaymentStatus,
    Project,
    ProjectStatus,
    Shipment,
    ShipmentStatus,
)

ACCEPTANCE_DATE = datetime(2026, 11, 20, 0, 0, tzinfo=timezone.utc)
PREVIOUS_ACCEPTANCE_DATE = datetime(2026, 11, 10, 0, 0, tzinfo=timezone.utc)


@pytest_asyncio.fixture
async def acceptance_category(db_session: AsyncSession) -> Category:
    """Create a category for acceptance tests."""
    category = Category(
        name=f'Acceptance category {uuid4().hex[:8]}',
        description='Acceptance test category',
    )
    db_session.add(category)
    await db_session.commit()
    await db_session.refresh(category)
    return category


async def create_project_for_acceptance(
    db_session: AsyncSession,
    client: Client,
    status: ProjectStatus = ProjectStatus.ACTIVE,
    deleted: bool = False,
) -> Project:
    """Create a project in the requested state."""
    start_date = datetime.now(timezone.utc) + timedelta(days=1)
    project = Project(
        name=f'Acceptance project {uuid4().hex[:8]}',
        client_id=client.id,
        start_date=start_date,
        end_date=start_date + timedelta(days=7),
        status=status,
        deleted_at=datetime.now(timezone.utc) if deleted else None,
    )
    db_session.add(project)
    await db_session.commit()
    await db_session.refresh(project)
    return project


async def create_equipment_for_acceptance(
    db_session: AsyncSession,
    category: Category,
    status: EquipmentStatus,
) -> Equipment:
    """Create equipment in the requested status."""
    equipment = Equipment(
        name=f'Acceptance equipment {uuid4().hex[:8]}',
        category_id=category.id,
        serial_number=f'ACC-{uuid4().hex[:8]}',
        barcode=f'ACC{uuid4().hex[:8]}',
        replacement_cost=1000,
        status=status,
    )
    db_session.add(equipment)
    await db_session.commit()
    await db_session.refresh(equipment)
    return equipment


async def create_booking_for_acceptance(
    db_session: AsyncSession,
    client: Client,
    equipment: Equipment,
    project: Project,
    status: BookingStatus,
    actual_return_date: Optional[datetime] = None,
    deleted: bool = False,
) -> Booking:
    """Create a booking in the requested acceptance state."""
    start_date = datetime.now(timezone.utc) + timedelta(days=1)
    shipment = await db_session.scalar(
        select(Shipment).where(Shipment.project_id == project.id, Shipment.number == 1)
    )
    if shipment is None:
        shipment = Shipment(
            project_id=project.id,
            number=1,
            name='Отгрузка №1',
            contact_client_id=project.client_id,
            start_date=project.start_date or start_date,
            end_date=project.end_date or start_date + timedelta(days=3),
            status=(
                ShipmentStatus.COMPLETED
                if project.status == ProjectStatus.COMPLETED
                else ShipmentStatus.ACTIVE
            ),
        )
        db_session.add(shipment)
        await db_session.flush()
    booking = Booking(
        client_id=client.id,
        contact_client_id=client.id,
        equipment_id=equipment.id,
        project_id=project.id,
        shipment_id=shipment.id,
        start_date=start_date,
        end_date=start_date + timedelta(days=3),
        booking_status=status,
        payment_status=PaymentStatus.PENDING,
        total_amount=Decimal('0.00'),
        deposit_amount=Decimal('0.00'),
        actual_return_date=actual_return_date,
        deleted_at=datetime.now(timezone.utc) if deleted else None,
    )
    db_session.add(booking)
    await db_session.commit()
    await db_session.refresh(booking)
    return booking


async def soft_delete_client(db_session: AsyncSession, client: Client) -> None:
    """Soft delete the client, as ClientService.delete_client does.

    Deletion is allowed only when the client has no active bookings, so it
    must run after the project's bookings reach a final status.
    """
    client.deleted_at = datetime.now(timezone.utc)
    await db_session.commit()


async def ensure_shipment_for_acceptance(
    db_session: AsyncSession,
    project: Project,
    status: ShipmentStatus = ShipmentStatus.ACTIVE,
) -> Shipment:
    """Return the project's shipment number 1, creating it if absent."""
    shipment = await db_session.scalar(
        select(Shipment).where(Shipment.project_id == project.id, Shipment.number == 1)
    )
    if shipment is None:
        start_date = project.start_date or (
            datetime.now(timezone.utc) + timedelta(days=1)
        )
        shipment = Shipment(
            project_id=project.id,
            number=1,
            name='Отгрузка №1',
            contact_client_id=project.client_id,
            start_date=start_date,
            end_date=project.end_date or start_date + timedelta(days=3),
            status=status,
        )
        db_session.add(shipment)
        await db_session.commit()
        await db_session.refresh(shipment)
    return shipment


async def post_acceptance(
    async_client: AsyncClient,
    project_id: int,
    accepted_booking_ids: Optional[list[int]] = None,
    reverted_booking_ids: Optional[list[int]] = None,
    acceptance_date: datetime = ACCEPTANCE_DATE,
    shipment_id: Optional[int] = None,
) -> Response:
    """Send a shipment acceptance request and return the HTTP response."""
    if shipment_id is None:
        detail = await async_client.get(f'/api/v1/projects/{project_id}')
        shipments = (
            detail.json().get('shipments', []) if detail.status_code == 200 else []
        )
        shipment_id = shipments[0]['id'] if shipments else 0
    return await async_client.post(
        f'/api/v1/projects/{project_id}/shipments/{shipment_id}/acceptance',
        json={
            'acceptance_date': acceptance_date.isoformat(),
            'accepted_booking_ids': accepted_booking_ids or [],
            'reverted_booking_ids': reverted_booking_ids or [],
        },
    )


class TestProjectAcceptanceAPI:
    """Cover the acceptance behavior matrix."""

    @pytest.mark.asyncio
    async def test_activation_requires_acceptance_revert(
        self, async_client, db_session, test_client, acceptance_category
    ):
        """Accepted bookings cannot be activated without reverting the return."""
        project = await create_project_for_acceptance(db_session, test_client)
        equipment = await create_equipment_for_acceptance(
            db_session, acceptance_category, EquipmentStatus.AVAILABLE
        )
        booking = await create_booking_for_acceptance(
            db_session,
            test_client,
            equipment,
            project,
            BookingStatus.COMPLETED,
            actual_return_date=PREVIOUS_ACCEPTANCE_DATE,
        )
        path = f'/api/v1/bookings/{booking.id}'
        result = await async_client.patch(
            path + '/status', json={'booking_status': 'ACTIVE'}
        )
        assert result.status_code == 400, result.text
        assert 'откатите возврат' in result.text
        await db_session.refresh(booking)
        assert booking.actual_return_date == PREVIOUS_ACCEPTANCE_DATE
        assert booking.booking_status == BookingStatus.COMPLETED

    @pytest.mark.asyncio
    @pytest.mark.parametrize(
        'instant,code',
        [
            ('2019-12-31T20:59:59Z', 400),
            ('2019-12-31T21:00:00Z', 200),
            ('2100-12-31T20:59:59Z', 200),
            ('2100-12-31T21:00:00Z', 400),
        ],
    )
    async def test_moscow_year_boundary(
        self, async_client, db_session, test_client, acceptance_category, instant, code
    ):
        """Reject acceptance instants outside the Moscow business year."""
        project = await create_project_for_acceptance(db_session, test_client)
        equipment = await create_equipment_for_acceptance(
            db_session, acceptance_category, EquipmentStatus.RENTED
        )
        booking = await create_booking_for_acceptance(
            db_session,
            test_client,
            equipment,
            project,
            BookingStatus.ACTIVE,
        )
        result = await post_acceptance(
            async_client,
            project.id,
            accepted_booking_ids=[booking.id],
            acceptance_date=datetime.fromisoformat(instant),
        )
        assert result.status_code == code, result.text
        await db_session.refresh(booking)
        assert booking.actual_return_date == (
            datetime.fromisoformat(instant) if code == 200 else None
        )

    @pytest.mark.asyncio
    async def test_database_checks_moscow_day_in_utc_session(
        self, db_session, test_client, acceptance_category
    ):
        """The DB CHECK evaluates the Moscow day in a UTC session."""
        project = await create_project_for_acceptance(db_session, test_client)
        equipment = await create_equipment_for_acceptance(
            db_session, acceptance_category, EquipmentStatus.AVAILABLE
        )
        booking = await create_booking_for_acceptance(
            db_session, test_client, equipment, project, BookingStatus.COMPLETED
        )
        await db_session.execute(text("SET LOCAL TIME ZONE 'UTC'"))
        update = text(
            'UPDATE bookings SET actual_return_date = :instant WHERE id = :id'
        )
        for instant in ('2019-12-31T21:00:00Z', '2100-12-31T20:59:59Z'):
            await db_session.execute(
                update, {'instant': datetime.fromisoformat(instant), 'id': booking.id}
            )
        for instant in ('2019-12-31T20:59:59Z', '2100-12-31T21:00:00Z'):
            with pytest.raises(
                IntegrityError, match='bookings_actual_return_date_year_chk'
            ):
                async with db_session.begin_nested():
                    await db_session.execute(
                        update,
                        {'instant': datetime.fromisoformat(instant), 'id': booking.id},
                    )

    @pytest.mark.asyncio
    @pytest.mark.parametrize('overlap', [True, False])
    async def test_revert_batch_same_instance(
        self, async_client, db_session, test_client, acceptance_category, overlap
    ):
        """Reverting a batch succeeds only when the periods stay free."""
        project = await create_project_for_acceptance(db_session, test_client)
        equipment = await create_equipment_for_acceptance(
            db_session, acceptance_category, EquipmentStatus.AVAILABLE
        )
        rows = [
            await create_booking_for_acceptance(
                db_session,
                test_client,
                equipment,
                project,
                BookingStatus.COMPLETED,
                actual_return_date=PREVIOUS_ACCEPTANCE_DATE,
            )
            for _ in range(2)
        ]
        if not overlap:
            rows[1].start_date += timedelta(days=7)
            rows[1].end_date += timedelta(days=7)
            await db_session.commit()
        result = await post_acceptance(
            async_client, project.id, reverted_booking_ids=[row.id for row in rows]
        )
        assert result.status_code == (409 if overlap else 200), result.text
        for row in rows:
            await db_session.refresh(row)
            assert row.booking_status == (
                BookingStatus.COMPLETED if overlap else BookingStatus.ACTIVE
            )
            assert row.actual_return_date == (
                PREVIOUS_ACCEPTANCE_DATE if overlap else None
            )
        await db_session.refresh(equipment)
        assert equipment.status == (
            EquipmentStatus.AVAILABLE if overlap else EquipmentStatus.RENTED
        )

    @pytest.mark.asyncio
    @pytest.mark.parametrize(
        'status', [EquipmentStatus.MAINTENANCE, EquipmentStatus.RENTED]
    )
    async def test_historical_accept_preserves_equipment(
        self, async_client, db_session, test_client, acceptance_category, status
    ):
        """Accepting does not downgrade equipment that is not AVAILABLE."""
        project = await create_project_for_acceptance(db_session, test_client)
        equipment = await create_equipment_for_acceptance(
            db_session, acceptance_category, status
        )
        historical = await create_booking_for_acceptance(
            db_session, test_client, equipment, project, BookingStatus.COMPLETED
        )
        if status == EquipmentStatus.RENTED:
            await create_booking_for_acceptance(
                db_session, test_client, equipment, project, BookingStatus.ACTIVE
            )
        result = await post_acceptance(
            async_client, project.id, accepted_booking_ids=[historical.id]
        )
        assert result.status_code == 200, result.text
        await db_session.refresh(historical)
        await db_session.refresh(equipment)
        assert historical.actual_return_date == ACCEPTANCE_DATE
        assert equipment.status == status

    @pytest.mark.asyncio
    async def test_concurrent_confirmations_return_same_saved_date(
        self, async_client, db_session, test_client, acceptance_category, engine
    ):
        """Concurrent acceptances return the date that was actually saved."""
        project = await create_project_for_acceptance(db_session, test_client)
        equipment = await create_equipment_for_acceptance(
            db_session, acceptance_category, EquipmentStatus.RENTED
        )
        booking = await create_booking_for_acceptance(
            db_session, test_client, equipment, project, BookingStatus.ACTIVE
        )
        sessions = async_sessionmaker(engine, expire_on_commit=False, autoflush=False)
        ready = asyncio.Barrier(2)

        async def independent_session():
            async with sessions() as session:
                await ready.wait()
                yield session

        app.dependency_overrides[get_db] = independent_session
        responses = await asyncio.wait_for(
            asyncio.gather(
                *[
                    post_acceptance(
                        async_client,
                        project.id,
                        accepted_booking_ids=[booking.id],
                        acceptance_date=date,
                    )
                    for date in (ACCEPTANCE_DATE, PREVIOUS_ACCEPTANCE_DATE)
                ]
            ),
            timeout=10,
        )
        await db_session.refresh(booking)
        assert booking.actual_return_date in (ACCEPTANCE_DATE, PREVIOUS_ACCEPTANCE_DATE)
        for response in responses:
            assert response.status_code == 200, response.text
            returned = next(
                row for row in response.json()['bookings'] if row['id'] == booking.id
            )
            assert (
                datetime.fromisoformat(returned['actual_return_date'])
                == booking.actual_return_date
            )

    @pytest.mark.asyncio
    async def test_accept_with_individual_dates(
        self,
        async_client: AsyncClient,
        db_session: AsyncSession,
        test_client: Client,
        acceptance_category: Category,
    ) -> None:
        """Accepting with per-booking dates validates keys and saves each."""
        project = await create_project_for_acceptance(db_session, test_client)
        bookings = []
        for _ in range(2):
            equipment = await create_equipment_for_acceptance(
                db_session, acceptance_category, EquipmentStatus.RENTED
            )
            booking = await create_booking_for_acceptance(
                db_session, test_client, equipment, project, BookingStatus.ACTIVE
            )
            bookings.append(booking)
        first, second = bookings
        path = (
            f'/api/v1/projects/{project.id}/shipments/'
            f'{first.shipment_id}/acceptance'
        )
        payload = {
            'acceptance_date': ACCEPTANCE_DATE.isoformat(),
            'accepted_booking_ids': [first.id, second.id],
        }
        days = {
            str(first.id): PREVIOUS_ACCEPTANCE_DATE.isoformat(),
            str(second.id): ACCEPTANCE_DATE.isoformat(),
        }
        for invalid in [
            {str(first.id): days[str(first.id)]},
            {**days, '999999': days[str(second.id)]},
            {**days, str(first.id): '2019-01-01'},
            {**days, f'0{first.id}': days[str(first.id)]},
        ]:
            response = await async_client.post(
                path, json={**payload, 'accepted_booking_dates': invalid}
            )
            assert response.status_code == 400, response.text
            for booking in bookings:
                await db_session.refresh(booking)
                assert booking.actual_return_date is None
                assert booking.booking_status == BookingStatus.ACTIVE

        response = await async_client.post(
            path, json={**payload, 'accepted_booking_dates': days}
        )
        assert response.status_code == 200, response.text
        for booking, expected in zip(
            bookings, [PREVIOUS_ACCEPTANCE_DATE, ACCEPTANCE_DATE]
        ):
            await db_session.refresh(booking)
            assert booking.actual_return_date == expected
            assert booking.booking_status == BookingStatus.COMPLETED

    @pytest.mark.asyncio
    async def test_accept_active_booking(
        self,
        async_client: AsyncClient,
        db_session: AsyncSession,
        test_client: Client,
        acceptance_category: Category,
    ) -> None:
        """Accepting an ACTIVE booking completes it and frees equipment."""
        project = await create_project_for_acceptance(db_session, test_client)
        equipment = await create_equipment_for_acceptance(
            db_session, acceptance_category, EquipmentStatus.RENTED
        )
        booking = await create_booking_for_acceptance(
            db_session,
            test_client,
            equipment,
            project,
            BookingStatus.ACTIVE,
        )
        original_project_status = project.status
        original_end_date = booking.end_date
        original_payment_status = booking.payment_status

        response = await post_acceptance(
            async_client, project.id, accepted_booking_ids=[booking.id]
        )

        assert response.status_code == 200
        data = response.json()
        assert data['project_id'] == project.id
        returned = {item['id']: item for item in data['bookings']}
        assert returned[booking.id]['booking_status'] == 'COMPLETED'

        await db_session.refresh(booking)
        await db_session.refresh(equipment)
        await db_session.refresh(project)
        assert booking.booking_status == BookingStatus.COMPLETED
        assert booking.actual_return_date == ACCEPTANCE_DATE
        assert equipment.status == EquipmentStatus.AVAILABLE
        assert project.status == original_project_status
        assert booking.end_date == original_end_date
        assert booking.payment_status == original_payment_status

    @pytest.mark.asyncio
    async def test_accept_already_accepted_booking_keeps_date(
        self,
        async_client: AsyncClient,
        db_session: AsyncSession,
        test_client: Client,
        acceptance_category: Category,
    ) -> None:
        """Re-accepting a booking keeps its original return date."""
        project = await create_project_for_acceptance(db_session, test_client)
        equipment = await create_equipment_for_acceptance(
            db_session, acceptance_category, EquipmentStatus.AVAILABLE
        )
        booking = await create_booking_for_acceptance(
            db_session,
            test_client,
            equipment,
            project,
            BookingStatus.COMPLETED,
            actual_return_date=PREVIOUS_ACCEPTANCE_DATE,
        )

        response = await post_acceptance(
            async_client,
            project.id,
            accepted_booking_ids=[booking.id],
            acceptance_date=ACCEPTANCE_DATE,
        )

        assert response.status_code == 200
        await db_session.refresh(booking)
        await db_session.refresh(equipment)
        assert booking.booking_status == BookingStatus.COMPLETED
        assert booking.actual_return_date == PREVIOUS_ACCEPTANCE_DATE
        assert equipment.status == EquipmentStatus.AVAILABLE

    @pytest.mark.asyncio
    async def test_revert_accepted_booking(
        self,
        async_client: AsyncClient,
        db_session: AsyncSession,
        test_client: Client,
        acceptance_category: Category,
    ) -> None:
        """Reverting an accepted booking returns it to ACTIVE."""
        project = await create_project_for_acceptance(db_session, test_client)
        equipment = await create_equipment_for_acceptance(
            db_session, acceptance_category, EquipmentStatus.AVAILABLE
        )
        booking = await create_booking_for_acceptance(
            db_session,
            test_client,
            equipment,
            project,
            BookingStatus.COMPLETED,
            actual_return_date=PREVIOUS_ACCEPTANCE_DATE,
        )

        response = await post_acceptance(
            async_client, project.id, reverted_booking_ids=[booking.id]
        )

        assert response.status_code == 200
        await db_session.refresh(booking)
        await db_session.refresh(equipment)
        assert booking.booking_status == BookingStatus.ACTIVE
        assert booking.actual_return_date is None
        assert equipment.status == EquipmentStatus.RENTED

    @pytest.mark.asyncio
    async def test_revert_not_accepted_booking_is_noop(
        self,
        async_client: AsyncClient,
        db_session: AsyncSession,
        test_client: Client,
        acceptance_category: Category,
    ) -> None:
        """Reverting a booking without a return date changes nothing."""
        project = await create_project_for_acceptance(db_session, test_client)
        equipment = await create_equipment_for_acceptance(
            db_session, acceptance_category, EquipmentStatus.RENTED
        )
        booking = await create_booking_for_acceptance(
            db_session,
            test_client,
            equipment,
            project,
            BookingStatus.ACTIVE,
        )
        original_equipment_status = equipment.status

        response = await post_acceptance(
            async_client, project.id, reverted_booking_ids=[booking.id]
        )

        assert response.status_code == 200
        await db_session.refresh(booking)
        await db_session.refresh(equipment)
        assert booking.booking_status == BookingStatus.ACTIVE
        assert booking.actual_return_date is None
        assert equipment.status == original_equipment_status

    @pytest.mark.asyncio
    async def test_delta_applied_atomically_in_one_call(
        self,
        async_client: AsyncClient,
        db_session: AsyncSession,
        test_client: Client,
        acceptance_category: Category,
    ) -> None:
        """Both acceptance groups are applied in a single request."""
        project = await create_project_for_acceptance(db_session, test_client)
        accepted_equipment = await create_equipment_for_acceptance(
            db_session, acceptance_category, EquipmentStatus.RENTED
        )
        reverted_equipment = await create_equipment_for_acceptance(
            db_session, acceptance_category, EquipmentStatus.AVAILABLE
        )
        accepted_booking = await create_booking_for_acceptance(
            db_session,
            test_client,
            accepted_equipment,
            project,
            BookingStatus.ACTIVE,
        )
        reverted_booking = await create_booking_for_acceptance(
            db_session,
            test_client,
            reverted_equipment,
            project,
            BookingStatus.COMPLETED,
            actual_return_date=PREVIOUS_ACCEPTANCE_DATE,
        )

        response = await post_acceptance(
            async_client,
            project.id,
            accepted_booking_ids=[accepted_booking.id],
            reverted_booking_ids=[reverted_booking.id],
        )

        assert response.status_code == 200
        await db_session.refresh(accepted_booking)
        await db_session.refresh(reverted_booking)
        await db_session.refresh(accepted_equipment)
        await db_session.refresh(reverted_equipment)
        assert accepted_booking.booking_status == BookingStatus.COMPLETED
        assert accepted_booking.actual_return_date == ACCEPTANCE_DATE
        assert accepted_equipment.status == EquipmentStatus.AVAILABLE
        assert reverted_booking.booking_status == BookingStatus.ACTIVE
        assert reverted_booking.actual_return_date is None
        assert reverted_equipment.status == EquipmentStatus.RENTED

    @pytest.mark.asyncio
    async def test_foreign_booking_rejects_whole_request(
        self,
        async_client: AsyncClient,
        db_session: AsyncSession,
        test_client: Client,
        acceptance_category: Category,
    ) -> None:
        """A booking from another project aborts the whole request."""
        project = await create_project_for_acceptance(db_session, test_client)
        other_project = await create_project_for_acceptance(db_session, test_client)
        own_equipment = await create_equipment_for_acceptance(
            db_session, acceptance_category, EquipmentStatus.RENTED
        )
        foreign_equipment = await create_equipment_for_acceptance(
            db_session, acceptance_category, EquipmentStatus.AVAILABLE
        )
        own_booking = await create_booking_for_acceptance(
            db_session,
            test_client,
            own_equipment,
            project,
            BookingStatus.ACTIVE,
        )
        foreign_booking = await create_booking_for_acceptance(
            db_session,
            test_client,
            foreign_equipment,
            other_project,
            BookingStatus.COMPLETED,
            actual_return_date=PREVIOUS_ACCEPTANCE_DATE,
        )

        response = await post_acceptance(
            async_client,
            project.id,
            accepted_booking_ids=[own_booking.id],
            reverted_booking_ids=[foreign_booking.id],
        )

        assert response.status_code == 400
        await db_session.refresh(own_booking)
        await db_session.refresh(own_equipment)
        assert own_booking.booking_status == BookingStatus.ACTIVE
        assert own_booking.actual_return_date is None
        assert own_equipment.status == EquipmentStatus.RENTED

    @pytest.mark.asyncio
    @pytest.mark.parametrize(
        'shipment_status', [ShipmentStatus.DRAFT, ShipmentStatus.CANCELLED]
    )
    async def test_invalid_shipment_status_rejected(
        self,
        async_client: AsyncClient,
        db_session: AsyncSession,
        test_client: Client,
        shipment_status: ShipmentStatus,
    ) -> None:
        """Only ACTIVE and COMPLETED shipments accept equipment."""
        project = await create_project_for_acceptance(db_session, test_client)
        shipment = await ensure_shipment_for_acceptance(
            db_session, project, status=shipment_status
        )

        response = await post_acceptance(
            async_client, project.id, shipment_id=shipment.id
        )

        assert response.status_code == 400

    @pytest.mark.asyncio
    async def test_project_status_does_not_gate_shipment_acceptance(
        self,
        async_client: AsyncClient,
        db_session: AsyncSession,
        test_client: Client,
        acceptance_category: Category,
    ) -> None:
        """Shipment status controls acceptance; the project status is independent."""
        project = await create_project_for_acceptance(
            db_session, test_client, status=ProjectStatus.CANCELLED
        )
        equipment = await create_equipment_for_acceptance(
            db_session, acceptance_category, EquipmentStatus.RENTED
        )
        booking = await create_booking_for_acceptance(
            db_session, test_client, equipment, project, BookingStatus.ACTIVE
        )

        response = await post_acceptance(
            async_client, project.id, accepted_booking_ids=[booking.id]
        )

        assert response.status_code == 200, response.text

    @pytest.mark.asyncio
    async def test_deleted_project_returns_404(
        self,
        async_client: AsyncClient,
        db_session: AsyncSession,
        test_client: Client,
    ) -> None:
        """A soft-deleted project is not found."""
        project = await create_project_for_acceptance(
            db_session, test_client, deleted=True
        )
        shipment = await ensure_shipment_for_acceptance(db_session, project)

        response = await post_acceptance(
            async_client, project.id, shipment_id=shipment.id
        )

        assert response.status_code == 404

    @pytest.mark.asyncio
    async def test_cancelled_booking_cannot_be_accepted(
        self,
        async_client: AsyncClient,
        db_session: AsyncSession,
        test_client: Client,
        acceptance_category: Category,
    ) -> None:
        """A CANCELLED booking in the accepted group yields 400."""
        project = await create_project_for_acceptance(db_session, test_client)
        equipment = await create_equipment_for_acceptance(
            db_session, acceptance_category, EquipmentStatus.AVAILABLE
        )
        booking = await create_booking_for_acceptance(
            db_session,
            test_client,
            equipment,
            project,
            BookingStatus.CANCELLED,
        )

        response = await post_acceptance(
            async_client, project.id, accepted_booking_ids=[booking.id]
        )

        assert response.status_code == 400
        await db_session.refresh(booking)
        await db_session.refresh(equipment)
        assert booking.booking_status == BookingStatus.CANCELLED
        assert booking.actual_return_date is None
        assert equipment.status == EquipmentStatus.AVAILABLE

    @pytest.mark.asyncio
    async def test_cancelled_booking_cannot_be_reverted(
        self,
        async_client: AsyncClient,
        db_session: AsyncSession,
        test_client: Client,
        acceptance_category: Category,
    ) -> None:
        """A CANCELLED booking in the reverted group yields 400."""
        project = await create_project_for_acceptance(db_session, test_client)
        equipment = await create_equipment_for_acceptance(
            db_session, acceptance_category, EquipmentStatus.AVAILABLE
        )
        booking = await create_booking_for_acceptance(
            db_session,
            test_client,
            equipment,
            project,
            BookingStatus.CANCELLED,
            actual_return_date=PREVIOUS_ACCEPTANCE_DATE,
        )

        response = await post_acceptance(
            async_client, project.id, reverted_booking_ids=[booking.id]
        )

        assert response.status_code == 400
        await db_session.refresh(booking)
        await db_session.refresh(equipment)
        assert booking.booking_status == BookingStatus.CANCELLED
        assert booking.actual_return_date == PREVIOUS_ACCEPTANCE_DATE
        assert equipment.status == EquipmentStatus.AVAILABLE

    @pytest.mark.asyncio
    @pytest.mark.parametrize(
        'booking_status', [BookingStatus.PENDING, BookingStatus.CONFIRMED]
    )
    async def test_unaccepted_status_cannot_be_accepted(
        self,
        async_client: AsyncClient,
        db_session: AsyncSession,
        test_client: Client,
        acceptance_category: Category,
        booking_status: BookingStatus,
    ) -> None:
        """Only ACTIVE, OVERDUE and COMPLETED bookings can be accepted."""
        project = await create_project_for_acceptance(db_session, test_client)
        equipment = await create_equipment_for_acceptance(
            db_session, acceptance_category, EquipmentStatus.RENTED
        )
        booking = await create_booking_for_acceptance(
            db_session,
            test_client,
            equipment,
            project,
            booking_status,
        )

        response = await post_acceptance(
            async_client, project.id, accepted_booking_ids=[booking.id]
        )

        assert response.status_code == 400
        await db_session.refresh(booking)
        await db_session.refresh(equipment)
        assert booking.booking_status == booking_status
        assert booking.actual_return_date is None
        assert equipment.status == EquipmentStatus.RENTED

    @pytest.mark.asyncio
    @pytest.mark.parametrize(
        'conflict_status', [BookingStatus.ACTIVE, BookingStatus.OVERDUE]
    )
    async def test_overlapping_booking_blocks_revert(
        self,
        conflict_status: BookingStatus,
        async_client: AsyncClient,
        db_session: AsyncSession,
        test_client: Client,
        acceptance_category: Category,
    ) -> None:
        """Reverting is rejected when the equipment period is taken."""
        project = await create_project_for_acceptance(db_session, test_client)
        equipment = await create_equipment_for_acceptance(
            db_session, acceptance_category, EquipmentStatus.AVAILABLE
        )
        booking = await create_booking_for_acceptance(
            db_session,
            test_client,
            equipment,
            project,
            BookingStatus.COMPLETED,
            actual_return_date=PREVIOUS_ACCEPTANCE_DATE,
        )
        conflict = await create_booking_for_acceptance(
            db_session,
            test_client,
            equipment,
            project,
            conflict_status,
        )

        response = await post_acceptance(
            async_client, project.id, reverted_booking_ids=[booking.id]
        )

        assert response.status_code == 409
        await db_session.refresh(conflict)
        assert conflict.booking_status == conflict_status
        await db_session.refresh(booking)
        await db_session.refresh(equipment)
        assert booking.booking_status == BookingStatus.COMPLETED
        assert booking.actual_return_date == PREVIOUS_ACCEPTANCE_DATE
        assert equipment.status == EquipmentStatus.AVAILABLE

    @pytest.mark.asyncio
    @pytest.mark.parametrize('year', [2019, 2101])
    async def test_out_of_year_acceptance_date_rejected(
        self,
        async_client: AsyncClient,
        db_session: AsyncSession,
        test_client: Client,
        year: int,
    ) -> None:
        """Acceptance dates outside 2020-2100 are rejected before the DB."""
        project = await create_project_for_acceptance(db_session, test_client)

        response = await post_acceptance(
            async_client,
            project.id,
            acceptance_date=datetime(year, 1, 1, tzinfo=timezone.utc),
        )

        assert response.status_code == 400

    @pytest.mark.asyncio
    async def test_soft_deleted_booking_revert_of_completed_project(
        self,
        async_client: AsyncClient,
        db_session: AsyncSession,
        test_client: Client,
        acceptance_category: Category,
    ) -> None:
        """Soft-deleted bookings of a completed shipment can be reverted."""
        project = await create_project_for_acceptance(
            db_session, test_client, status=ProjectStatus.COMPLETED
        )
        equipment = await create_equipment_for_acceptance(
            db_session, acceptance_category, EquipmentStatus.AVAILABLE
        )
        booking = await create_booking_for_acceptance(
            db_session,
            test_client,
            equipment,
            project,
            BookingStatus.COMPLETED,
            actual_return_date=PREVIOUS_ACCEPTANCE_DATE,
            deleted=True,
        )

        response = await post_acceptance(
            async_client, project.id, reverted_booking_ids=[booking.id]
        )

        assert response.status_code == 200
        data = response.json()
        assert booking.id in {item['id'] for item in data['bookings']}
        await db_session.refresh(booking)
        await db_session.refresh(equipment)
        assert booking.booking_status == BookingStatus.ACTIVE
        assert booking.actual_return_date is None
        assert booking.deleted_at is None
        new_issue = await async_client.post(
            '/api/v1/bookings/',
            json={
                'equipment_id': equipment.id,
                'client_id': test_client.id,
                'start_date': booking.start_date.isoformat(),
                'end_date': booking.end_date.isoformat(),
                'total_amount': 300,
            },
        )
        assert new_issue.status_code in (400, 409), new_issue.text
        assert equipment.status == EquipmentStatus.RENTED

    @pytest.mark.asyncio
    async def test_revert_accepted_booking_with_soft_deleted_client(
        self,
        async_client: AsyncClient,
        db_session: AsyncSession,
        test_client: Client,
        acceptance_category: Category,
    ) -> None:
        """Reverting works when the project client is soft-deleted."""
        project = await create_project_for_acceptance(
            db_session, test_client, status=ProjectStatus.COMPLETED
        )
        equipment = await create_equipment_for_acceptance(
            db_session, acceptance_category, EquipmentStatus.AVAILABLE
        )
        booking = await create_booking_for_acceptance(
            db_session,
            test_client,
            equipment,
            project,
            BookingStatus.COMPLETED,
            actual_return_date=PREVIOUS_ACCEPTANCE_DATE,
        )
        await soft_delete_client(db_session, test_client)

        response = await post_acceptance(
            async_client, project.id, reverted_booking_ids=[booking.id]
        )

        assert response.status_code == 200, response.text
        data = response.json()
        assert data['project_id'] == project.id
        assert data['contact_client_name'] == test_client.name
        returned = {item['id']: item for item in data['bookings']}
        assert returned[booking.id]['booking_status'] == 'ACTIVE'
        assert returned[booking.id]['actual_return_date'] is None

        await db_session.refresh(booking)
        await db_session.refresh(equipment)
        assert booking.booking_status == BookingStatus.ACTIVE
        assert booking.actual_return_date is None
        assert equipment.status == EquipmentStatus.RENTED

    @pytest.mark.asyncio
    async def test_accept_active_booking_with_soft_deleted_client(
        self,
        async_client: AsyncClient,
        db_session: AsyncSession,
        test_client: Client,
        acceptance_category: Category,
    ) -> None:
        """Accepting works when the project client is soft-deleted."""
        project = await create_project_for_acceptance(db_session, test_client)
        equipment = await create_equipment_for_acceptance(
            db_session, acceptance_category, EquipmentStatus.RENTED
        )
        booking = await create_booking_for_acceptance(
            db_session,
            test_client,
            equipment,
            project,
            BookingStatus.ACTIVE,
        )
        await soft_delete_client(db_session, test_client)

        response = await post_acceptance(
            async_client, project.id, accepted_booking_ids=[booking.id]
        )

        assert response.status_code == 200, response.text
        data = response.json()
        assert data['project_id'] == project.id
        assert data['contact_client_name'] == test_client.name
        returned = {item['id']: item for item in data['bookings']}
        assert returned[booking.id]['booking_status'] == 'COMPLETED'
        returned_date = returned[booking.id]['actual_return_date']
        assert isinstance(returned_date, str)
        assert (
            datetime.fromisoformat(returned_date.replace('Z', '+00:00'))
            == ACCEPTANCE_DATE
        )

        await db_session.refresh(booking)
        await db_session.refresh(equipment)
        assert booking.booking_status == BookingStatus.COMPLETED
        assert booking.actual_return_date == ACCEPTANCE_DATE
        assert equipment.status == EquipmentStatus.AVAILABLE

    @pytest.mark.asyncio
    async def test_overlapping_booking_groups_rejected(
        self,
        async_client: AsyncClient,
        db_session: AsyncSession,
        test_client: Client,
        acceptance_category: Category,
    ) -> None:
        """The same booking cannot be accepted and reverted at once."""
        project = await create_project_for_acceptance(db_session, test_client)
        equipment = await create_equipment_for_acceptance(
            db_session, acceptance_category, EquipmentStatus.RENTED
        )
        booking = await create_booking_for_acceptance(
            db_session,
            test_client,
            equipment,
            project,
            BookingStatus.ACTIVE,
        )

        response = await post_acceptance(
            async_client,
            project.id,
            accepted_booking_ids=[booking.id],
            reverted_booking_ids=[booking.id],
        )

        assert response.status_code == 400
        await db_session.refresh(booking)
        await db_session.refresh(equipment)
        assert booking.booking_status == BookingStatus.ACTIVE
        assert booking.actual_return_date is None
        assert equipment.status == EquipmentStatus.RENTED

    @pytest.mark.asyncio
    async def test_activation_sees_overdue_booking(
        self,
        async_client: AsyncClient,
        db_session: AsyncSession,
        test_client: Client,
        acceptance_category: Category,
    ) -> None:
        """Activation is blocked by an overlapping overdue booking."""
        project = await create_project_for_acceptance(db_session, test_client)
        equipment = await create_equipment_for_acceptance(
            db_session, acceptance_category, EquipmentStatus.RENTED
        )
        overdue = await create_booking_for_acceptance(
            db_session,
            test_client,
            equipment,
            project,
            BookingStatus.ACTIVE,
        )
        pending = await create_booking_for_acceptance(
            db_session,
            test_client,
            equipment,
            project,
            BookingStatus.PENDING,
        )

        overdue_response = await async_client.patch(
            f'/api/v1/bookings/{overdue.id}/status',
            json={'booking_status': 'OVERDUE'},
        )
        assert overdue_response.status_code == 200, overdue_response.text

        response = await async_client.patch(
            f'/api/v1/bookings/{pending.id}/status',
            json={'booking_status': 'ACTIVE'},
        )

        assert response.status_code == 400, response.text
        await db_session.refresh(pending)
        assert pending.booking_status == BookingStatus.PENDING

    @pytest.mark.asyncio
    async def test_failed_revert_rolls_back_accepted_marks(
        self,
        async_client: AsyncClient,
        db_session: AsyncSession,
        test_client: Client,
        acceptance_category: Category,
    ) -> None:
        """A rejected revert rolls back the acceptance marks of the request."""
        project = await create_project_for_acceptance(db_session, test_client)
        accepted_equipment = await create_equipment_for_acceptance(
            db_session, acceptance_category, EquipmentStatus.RENTED
        )
        accepted = await create_booking_for_acceptance(
            db_session,
            test_client,
            accepted_equipment,
            project,
            BookingStatus.ACTIVE,
        )
        reverted_equipment = await create_equipment_for_acceptance(
            db_session, acceptance_category, EquipmentStatus.AVAILABLE
        )
        reverted = await create_booking_for_acceptance(
            db_session,
            test_client,
            reverted_equipment,
            project,
            BookingStatus.COMPLETED,
            actual_return_date=PREVIOUS_ACCEPTANCE_DATE,
        )
        # An active booking overlapping the reverted period makes the revert
        # impossible, so the whole request must fail.
        await create_booking_for_acceptance(
            db_session,
            test_client,
            reverted_equipment,
            project,
            BookingStatus.ACTIVE,
        )

        response = await post_acceptance(
            async_client,
            project.id,
            accepted_booking_ids=[accepted.id],
            reverted_booking_ids=[reverted.id],
        )

        assert response.status_code == 409, response.text
        await db_session.refresh(accepted)
        await db_session.refresh(accepted_equipment)
        assert accepted.booking_status == BookingStatus.ACTIVE
        assert accepted.actual_return_date is None
        assert accepted_equipment.status == EquipmentStatus.RENTED
        await db_session.refresh(reverted)
        assert reverted.booking_status == BookingStatus.COMPLETED
        assert reverted.actual_return_date == PREVIOUS_ACCEPTANCE_DATE

    @pytest.mark.asyncio
    async def test_completing_overlapping_booking_keeps_equipment_rented(
        self,
        async_client: AsyncClient,
        db_session: AsyncSession,
        test_client: Client,
        acceptance_category: Category,
    ) -> None:
        """Equipment is freed only when the last active booking ends."""
        project = await create_project_for_acceptance(db_session, test_client)
        equipment = await create_equipment_for_acceptance(
            db_session, acceptance_category, EquipmentStatus.RENTED
        )
        first = await create_booking_for_acceptance(
            db_session, test_client, equipment, project, BookingStatus.ACTIVE
        )
        second = await create_booking_for_acceptance(
            db_session, test_client, equipment, project, BookingStatus.ACTIVE
        )

        first_response = await async_client.patch(
            f'/api/v1/bookings/{first.id}/status',
            json={'booking_status': 'COMPLETED'},
        )
        assert first_response.status_code == 200, first_response.text
        await db_session.refresh(equipment)
        assert equipment.status == EquipmentStatus.RENTED

        second_response = await async_client.patch(
            f'/api/v1/bookings/{second.id}/status',
            json={'booking_status': 'COMPLETED'},
        )
        assert second_response.status_code == 200, second_response.text
        await db_session.refresh(equipment)
        assert equipment.status == EquipmentStatus.AVAILABLE
