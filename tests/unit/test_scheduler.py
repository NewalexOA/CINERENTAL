"""Unit tests for scan session scheduler, settings and application lifespan."""

from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, MagicMock, call, patch

import pytest
from apscheduler.schedulers.asyncio import AsyncIOScheduler
from apscheduler.triggers.cron import CronTrigger
from apscheduler.triggers.interval import IntervalTrigger
from fastapi import FastAPI

import backend.core.scheduler as scheduler_module
import backend.main as main_module
from backend.core.config import Settings
from backend.core.scheduler import clean_expired_scan_sessions, setup_scheduler
from backend.main import lifespan


@pytest.mark.asyncio
async def test_setup_scheduler_registers_cron_midnight_job() -> None:
    """setup_scheduler registers the midnight cron and 10s status sync jobs."""
    app = FastAPI()
    session_factory = MagicMock(name='session_factory')
    cron_kwargs: list[dict[str, Any]] = []
    interval_kwargs: list[dict[str, Any]] = []
    real_cron_trigger = CronTrigger
    real_interval_trigger = IntervalTrigger

    def spy_cron_trigger(**kwargs: Any) -> CronTrigger:
        cron_kwargs.append(kwargs)
        return real_cron_trigger(**kwargs)

    def spy_interval_trigger(**kwargs: Any) -> IntervalTrigger:
        interval_kwargs.append(kwargs)
        return real_interval_trigger(**kwargs)

    with (
        patch.object(
            scheduler_module,
            'CronTrigger',
            side_effect=spy_cron_trigger,
        ),
        patch.object(
            scheduler_module,
            'IntervalTrigger',
            side_effect=spy_interval_trigger,
        ),
        patch.object(scheduler_module, 'ScanSessionRepository') as repository_cls,
    ):
        setup_scheduler(app, session_factory)
        try:
            scheduler = app.state.scheduler
            assert isinstance(scheduler, AsyncIOScheduler)
            jobs = scheduler.get_jobs()
            assert len(jobs) == 2
            cron_jobs = [job for job in jobs if isinstance(job.trigger, CronTrigger)]
            assert len(cron_jobs) == 1
            job = cron_jobs[0]
            assert job.id == 'clean_expired_scan_sessions'
            assert job.func is clean_expired_scan_sessions
            assert cron_kwargs == [{'hour': 0}]
            assert list(job.args) == [session_factory]
            hour_field = next(
                field for field in job.trigger.fields if field.name == 'hour'
            )
            assert str(hour_field) == '0'

            interval_jobs = [
                job for job in jobs if isinstance(job.trigger, IntervalTrigger)
            ]
            assert len(interval_jobs) == 1
            status_job = interval_jobs[0]
            assert status_job.id == 'sync_shipment_statuses'
            assert status_job.func is scheduler_module.sync_shipment_statuses_job
            assert interval_kwargs == [{'seconds': 10}]
            assert list(status_job.args) == [session_factory]
            interval = status_job.trigger.interval
            assert interval.total_seconds() == 10

            session_factory.assert_not_called()
            repository_cls.assert_not_called()
            assert app.state.scheduler is scheduler
            assert any(
                getattr(handler, '__name__', '') == 'shutdown_scheduler'
                for handler in app.router.on_shutdown
            )
        finally:
            for handler in list(app.router.on_shutdown):
                await handler()


@pytest.mark.asyncio
async def test_clean_expired_scan_sessions_uses_new_session_per_run() -> None:
    """Each run creates a new session/repository and closes the session."""
    sessions = [MagicMock(name=f'session_{index}') for index in range(2)]
    for session in sessions:
        session.close = AsyncMock()
    session_factory = MagicMock(side_effect=sessions)
    repositories = [MagicMock(name=f'repository_{index}') for index in range(2)]
    services = [MagicMock(name=f'service_{index}') for index in range(2)]
    for service in services:
        service.clean_expired_sessions = AsyncMock(return_value=4)

    with (
        patch.object(
            scheduler_module,
            'ScanSessionRepository',
            side_effect=repositories,
        ) as repository_cls,
        patch.object(
            scheduler_module,
            'ScanSessionService',
            side_effect=services,
        ) as service_cls,
        patch.object(scheduler_module.logger, 'info') as log_info,
    ):
        await clean_expired_scan_sessions(session_factory)
        await clean_expired_scan_sessions(session_factory)

    assert session_factory.call_count == 2
    assert repository_cls.call_args_list == [
        call(sessions[0]),
        call(sessions[1]),
    ]
    assert service_cls.call_args_list == [
        call(repositories[0]),
        call(repositories[1]),
    ]
    assert services[0].clean_expired_sessions.await_count == 1
    assert services[1].clean_expired_sessions.await_count == 1
    for session in sessions:
        session.close.assert_awaited_once()
    assert log_info.call_count == 2
    log_info.assert_any_call('Cleaned 4 expired scan sessions')


@pytest.mark.asyncio
async def test_clean_expired_scan_sessions_closes_session_on_error() -> None:
    """Session is closed in finally and the cleanup error propagates."""
    events: list[str] = []
    session = MagicMock()
    session_close = AsyncMock(side_effect=lambda: events.append('close'))
    session.close = session_close
    session_factory = MagicMock(return_value=session)
    repository = MagicMock()
    service = MagicMock()

    async def fail_cleanup() -> int:
        events.append('cleanup')
        raise RuntimeError('cleanup failed')

    service.clean_expired_sessions = AsyncMock(side_effect=fail_cleanup)

    with (
        patch.object(
            scheduler_module,
            'ScanSessionRepository',
            return_value=repository,
        ),
        patch.object(
            scheduler_module,
            'ScanSessionService',
            return_value=service,
        ),
    ):
        with pytest.raises(RuntimeError, match='cleanup failed'):
            await clean_expired_scan_sessions(session_factory)

    assert events == ['cleanup', 'close']
    session_factory.assert_called_once_with()
    session_close.assert_awaited_once()


def test_scheduler_enabled_defaults_to_false(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """SCHEDULER_ENABLED is False when the environment variable is absent."""
    monkeypatch.delenv('SCHEDULER_ENABLED', raising=False)
    assert Settings().SCHEDULER_ENABLED is False


@pytest.mark.parametrize('value', ['true', '1', 't'])
def test_scheduler_enabled_parses_truthy_values(
    monkeypatch: pytest.MonkeyPatch, value: str
) -> None:
    """SCHEDULER_ENABLED accepts true/1/t as True."""
    monkeypatch.setenv('SCHEDULER_ENABLED', value)
    assert Settings().SCHEDULER_ENABLED is True


def test_scheduler_enabled_parses_false(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """SCHEDULER_ENABLED=false is parsed as False."""
    monkeypatch.setenv('SCHEDULER_ENABLED', 'false')
    assert Settings().SCHEDULER_ENABLED is False


def _lifespan_settings(**overrides: Any) -> SimpleNamespace:
    values: dict[str, Any] = {
        'ENVIRONMENT': 'production',
        'SCHEDULER_ENABLED': False,
        'WORKERS_COUNT': 1,
    }
    values.update(overrides)
    return SimpleNamespace(**values)


@pytest.mark.asyncio
async def test_lifespan_starts_scheduler_when_flag_enabled() -> None:
    """Enabled scheduler starts in non-testing environment with session factory."""
    app = FastAPI()
    patched_settings = _lifespan_settings(
        ENVIRONMENT='production',
        SCHEDULER_ENABLED=True,
        WORKERS_COUNT=1,
    )
    with (
        patch.object(main_module, 'settings', patched_settings),
        patch.object(main_module, 'configure_logging'),
        patch.object(main_module, 'init_redis', new=AsyncMock()),
        patch.object(main_module, 'close_redis', new=AsyncMock()),
        patch.object(main_module, 'setup_scheduler') as setup_mock,
        patch.object(main_module, 'logger') as logger_mock,
    ):
        async with lifespan(app):
            pass

    setup_mock.assert_called_once_with(app, main_module.AsyncSessionLocal)
    logger_mock.warning.assert_not_called()


@pytest.mark.asyncio
async def test_lifespan_does_not_start_scheduler_without_flag() -> None:
    """Default disabled flag prevents scheduler start even with multiple workers."""
    app = FastAPI()
    patched_settings = _lifespan_settings(
        ENVIRONMENT='production',
        SCHEDULER_ENABLED=False,
        WORKERS_COUNT=2,
    )
    with (
        patch.object(main_module, 'settings', patched_settings),
        patch.object(main_module, 'configure_logging'),
        patch.object(main_module, 'init_redis', new=AsyncMock()),
        patch.object(main_module, 'close_redis', new=AsyncMock()),
        patch.object(main_module, 'setup_scheduler') as setup_mock,
    ):
        async with lifespan(app):
            pass

    setup_mock.assert_not_called()


@pytest.mark.asyncio
async def test_lifespan_warns_when_enabled_with_multiple_workers() -> None:
    """Enabling scheduler with WORKERS_COUNT > 1 logs a warning and still starts."""
    app = FastAPI()
    patched_settings = _lifespan_settings(
        ENVIRONMENT='production',
        SCHEDULER_ENABLED=True,
        WORKERS_COUNT=2,
    )
    with (
        patch.object(main_module, 'settings', patched_settings),
        patch.object(main_module, 'configure_logging'),
        patch.object(main_module, 'init_redis', new=AsyncMock()),
        patch.object(main_module, 'close_redis', new=AsyncMock()),
        patch.object(main_module, 'setup_scheduler') as setup_mock,
        patch.object(main_module, 'logger') as logger_mock,
    ):
        async with lifespan(app):
            pass

    setup_mock.assert_called_once_with(app, main_module.AsyncSessionLocal)
    logger_mock.warning.assert_called_once()
    warning_message = logger_mock.warning.call_args.args[0]
    assert 'WORKERS_COUNT=2' in warning_message


@pytest.mark.asyncio
async def test_lifespan_does_not_start_scheduler_in_testing_environment() -> None:
    """Testing environment never starts scheduler even with enabled flag."""
    app = FastAPI()
    patched_settings = _lifespan_settings(
        ENVIRONMENT='testing',
        SCHEDULER_ENABLED=True,
        WORKERS_COUNT=1,
    )
    with (
        patch.object(main_module, 'settings', patched_settings),
        patch.object(main_module, 'configure_logging'),
        patch.object(main_module, 'init_redis', new=AsyncMock()),
        patch.object(main_module, 'close_redis', new=AsyncMock()),
        patch.object(main_module, 'setup_scheduler') as setup_mock,
    ):
        async with lifespan(app):
            pass

    setup_mock.assert_not_called()
