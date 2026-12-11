"""Exercise the built warehouse UI against the isolated acceptance-test database."""

import asyncio
import os
import socket
from datetime import datetime, timezone, timedelta
from pathlib import Path
import pytest
import uvicorn
from fastapi import FastAPI
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from playwright.async_api import async_playwright, expect
from backend.main import app
from backend.models import BookingStatus, EquipmentStatus, Booking
from sqlalchemy import select
from tests.integration.test_project_acceptance_api import (
    acceptance_category,
    create_project_for_acceptance,
    create_equipment_for_acceptance,
    create_booking_for_acceptance,
)


@pytest.mark.skipif(
    os.getenv("WAREHOUSE_BROWSER_TEST") != "1",
    reason="Requires a built frontend and isolated test database",
)
@pytest.mark.asyncio
async def test_warehouse_return_and_issue(db_session, test_client, acceptance_category):
    project = await create_project_for_acceptance(db_session, test_client)
    project.end_date = datetime(2027, 2, 17, 12, tzinfo=timezone.utc)
    await db_session.commit()
    rows = []
    for _ in range(2):
        equipment = await create_equipment_for_acceptance(
            db_session, acceptance_category, EquipmentStatus.RENTED
        )
        booking = await create_booking_for_acceptance(
            db_session, test_client, equipment, project, BookingStatus.ACTIVE
        )
        rows.append((booking, equipment))
    extra = await create_equipment_for_acceptance(
        db_session, acceptance_category, EquipmentStatus.AVAILABLE
    )
    extra.serial_number = None
    await db_session.commit()
    site = FastAPI()
    dist = Path("frontend-react/dist")
    site.mount("/assets", StaticFiles(directory=dist / "assets"))

    @site.get("/{path:path}")
    async def index(path: str):
        return FileResponse(dist / "index.html")

    async def local(scope, receive, send):
        target = app if scope.get("path", "").startswith("/api/") else site
        await target(scope, receive, send)

    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    origin = f"http://127.0.0.1:{sock.getsockname()[1]}"
    server = uvicorn.Server(uvicorn.Config(local, lifespan="off", log_level="warning"))
    task = asyncio.create_task(server.serve(sockets=[sock]))
    try:
        while not server.started:
            await asyncio.sleep(0.05)
        async with async_playwright() as pw:
            browser = await pw.chromium.launch(
                executable_path=os.getenv("CHROMIUM_EXECUTABLE"),
                args=["--disable-background-networking"],
            )
            page = await browser.new_page(
                viewport={"width": 1440, "height": 1000}, timezone_id="Europe/Moscow"
            )
            await page.route(
                "**/*",
                lambda r: (
                    r.continue_()
                    if r.request.url.startswith(origin + "/")
                    else r.abort()
                ),
            )
            page.set_default_timeout(7000)
            posts = []
            page.on(
                "request",
                lambda req: (
                    posts.append(req.post_data_json)
                    if req.method == "POST" and req.url.endswith("/acceptance")
                    else None
                ),
            )
            await page.goto(f"{origin}/projects/{project.id}")
            await page.get_by_test_id("acceptance-open").click()
            first, second = rows
            await (
                page.get_by_test_id(f"acceptance-row-{first[0].id}")
                .get_by_role("button")
                .click()
            )
            await page.get_by_test_id("acceptance-date-chip").click()
            pop = page.get_by_test_id("acceptance-date-chip-popover")
            await pop.get_by_text("20", exact=True).click()
            await pop.get_by_text("Готово", exact=True).click()
            field = page.get_by_label("Сканирование и поиск позиций", exact=False)
            await field.fill("поиск")
            await field.press_sequentially(second[1].barcode, delay=2)
            await field.press("Enter")
            await expect(
                page.get_by_test_id(f"acceptance-row-{second[0].id}")
            ).to_contain_text("20.02.2027")
            await page.reload()
            for width in (1440, 1050):
                await page.set_viewport_size({"width": width, "height": 1000})
                for (row, _), date in zip(rows, ["17.02.2027", "20.02.2027"]):
                    await expect(
                        page.get_by_test_id(f"acceptance-row-{row.id}")
                    ).to_contain_text(date)
            await page.get_by_test_id("acceptance-submit").click()
            await expect(page.get_by_test_id("add-equipment-open")).to_be_visible()
            assert len(posts) == 1
            for (row, _), day in zip(rows, [17, 20]):
                await db_session.refresh(row)
                assert row.actual_return_date == datetime(
                    2027, 2, day, tzinfo=timezone(timedelta(hours=3))
                )
            await page.get_by_placeholder("Добавьте заметки к проекту...").fill(
                "Локальная заметка"
            )
            await page.get_by_test_id("add-equipment-open").click()
            await page.get_by_test_id("scan-input").fill(extra.barcode)
            await page.get_by_test_id("scan-input").press("Enter")
            await page.get_by_test_id("cart-dock-toggle").click()
            dock = page.get_by_test_id("cart-dock")
            await dock.get_by_role("checkbox").click()
            field = dock.get_by_role("textbox")
            await field.fill("15.02.2027 10:00 - 16.02.2027 12:00")
            await field.press("Tab")
            await dock.get_by_role(
                "button", name="Добавить в проект", exact=False
            ).click()
            await expect(
                page.get_by_placeholder("Добавьте заметки к проекту...")
            ).to_have_value("Локальная заметка")
            await db_session.refresh(project)
            assert not project.notes
            created = (
                await db_session.scalars(
                    select(Booking).where(Booking.equipment_id == extra.id)
                )
            ).one()
            assert created.start_date == datetime(2027, 2, 15, 7, tzinfo=timezone.utc)
            assert created.end_date == datetime(2027, 2, 16, 9, tzinfo=timezone.utc)
            await browser.close()
    finally:
        server.should_exit = True
        await task
