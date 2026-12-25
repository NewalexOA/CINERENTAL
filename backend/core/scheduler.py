"""Scheduler module.

This module provides scheduler for background tasks.
"""

import logging
from typing import Callable

from apscheduler.schedulers.asyncio import AsyncIOScheduler
from apscheduler.triggers.cron import CronTrigger
from apscheduler.triggers.interval import IntervalTrigger
from fastapi import FastAPI
from sqlalchemy.ext.asyncio import AsyncSession

from backend.repositories import ScanSessionRepository
from backend.services import ScanSessionService
from backend.services.shipment_status import sync_shipment_statuses_job

logger = logging.getLogger(__name__)


async def clean_expired_scan_sessions(
    session_factory: Callable[[], AsyncSession],
) -> None:
    """Clean expired scan sessions using a fresh database session.

    Args:
        session_factory: Factory creating a new database session
    """
    session = session_factory()
    try:
        repository = ScanSessionRepository(session)
        service = ScanSessionService(repository)
        count = await service.clean_expired_sessions()
        logger.info(f'Cleaned {count} expired scan sessions')
    finally:
        await session.close()


def setup_scheduler(
    app: FastAPI,
    session_factory: Callable[[], AsyncSession],
) -> None:
    """Setup scheduler for periodic tasks.

    Args:
        app: FastAPI application
        session_factory: Factory creating a new database session per run
    """
    scheduler = AsyncIOScheduler()

    # Trigger to run every day at midnight
    trigger = CronTrigger(hour=0)

    # Add job to clean expired scan sessions
    scheduler.add_job(
        clean_expired_scan_sessions,
        trigger=trigger,
        args=[session_factory],
        id='clean_expired_scan_sessions',
        name='Clean expired scan sessions',
        replace_existing=True,
    )

    # Recalculate time-based statuses of unfinished shipments every 10 seconds
    scheduler.add_job(
        sync_shipment_statuses_job,
        trigger=IntervalTrigger(seconds=10),
        args=[session_factory],
        id='sync_shipment_statuses',
        name='Sync shipment statuses',
        replace_existing=True,
    )

    # Start scheduler
    scheduler.start()
    app.state.scheduler = scheduler

    logger.info('Scheduler started')

    @app.on_event('shutdown')
    async def shutdown_scheduler() -> None:
        """Shutdown scheduler gracefully."""
        logger.info('Shutting down scheduler')
        app.state.scheduler.shutdown()
