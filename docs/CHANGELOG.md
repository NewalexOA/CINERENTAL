# ACT-Rental Changelog

This document lists notable changes to the ACT-Rental application.

## [0.18.0-beta.4] - 2026-12-18

Security maintenance: closes the 118 open Dependabot alerts — runtime and
build dependencies of the React frontend, the unused root npm tooling and
the Python test toolchain.

### Dependencies

- **Frontend security updates (`npm audit fix` within the existing semver ranges):** `axios` 1.18.0 → 1.22.0 with `follow-redirects` 1.16.0 → 1.16.3, `react-router-dom` / `react-router` 7.18.4 → 7.18.8, `vite` 8.2.2 → 8.4.4, `vitest` and `@vitest/*` 4.1.11 → 4.1.12, `undici` 7.29.0 → 7.30.5, `cross-spawn` 7.0.6 → 7.1.2, `brace-expansion` 1.1.18/2.1.4 → 1.1.22/2.1.8, `postcss-selector-parser` 6.1.4 → 6.1.6, `source-map-js` 1.2.1 → 1.3.0, plus accompanying patch updates (`postcss` 8.5.35, `ajv` 6.15.0, `semver` 7.8.6 and others). This closes 43 of the 47 `frontend-react` alerts while the `package.json` ranges stay as they were.
- **zod 3.25.76 → 4.6.7 and `@hookform/resolvers` 3.10.0 → 7.0.22:** the oversized-collection memory advisory has no v3 fix. `EquipmentFormDialog` types `useForm` with the schema input and output generics so `z.coerce.number()` matches the resolver contract; deprecated `z.string().email()` and `z.nativeEnum()` became `z.email()` and `z.enum()` in `ClientFormDialog` and `EquipmentFormDialog`. Together with the ESLint upgrade below this closes the remaining zod, glob and two minimatch alerts.
- **ESLint 8.57 → 10.17 with flat config:** `@typescript-eslint/parser` and `eslint-plugin` 7.3 → 8.76, `eslint-plugin-react-hooks` 4.6 → 7.1.1, `eslint-plugin-react-refresh` 0.4.6 → 0.5.8, plus `@eslint/js` and `globals`. `.eslintrc.cjs` is replaced by `eslint.config.js` with the previous rule set; `--ext` is dropped from the `lint` script. New findings cleared: empty interfaces became type aliases in `ui/command.tsx`, `ui/input.tsx`, `ui/textarea.tsx`, `sessionStorage.ts` preserves the caught error as `cause` (with `ES2022.Error` added to `tsconfig.json` lib), and the unused catch binding in `EquipmentDetailsPage` is gone. `npm audit` in `frontend-react` reports 0 vulnerabilities.
- **Root npm tooling removed:** `package.json` and `package-lock.json` at the repository root only listed `@musistudio/claude-code-router`, a local LLM router CLI not used by the app, scripts, CI or Docker; its transitive tree produced 70 alerts. The frontend keeps its own `frontend-react/package.json` and lockfile.
- **pytest 8 → 9.2.0 and test plugins:** `pytest` `^9.2.0` (the tmpdir handling advisory is fixed in 9.0.3), `pytest-asyncio` `^1.5.0`, `pytest-cov` `^7.1.0`, `pytest-mock` 3.17.0 and `pytest-playwright` 0.10.0 in `pyproject.toml` and `Dockerfile.test`. pytest-asyncio 1.x ignores custom `event_loop` fixtures, so `asyncio_default_fixture_loop_scope` and `asyncio_default_test_loop_scope` are set to `session` and the e2e marker uses `loop_scope="session"`.

### Bug Fixes

- **Booking Logging Broke Under pytest 9:** pytest 9 formats caught log records eagerly and exposed a stdlib logging call in `backend/services/booking.py` that used loguru-style `{}` placeholders with positional arguments (`TypeError: not all arguments converted during string formatting`). It now uses `%s` formatting.

### Testing

- `frontend-react`: `tsc --noEmit`, Vitest 295 passed, `vite build` clean, eslint 0 errors (2 pre-existing warnings in untouched files), `npm audit` 0 vulnerabilities.
- Backend in Docker: 422 passed, 1 skipped (unit and integration) plus 7 e2e passed; CI on PR #228 green (Lint and Type Check, Run Tests in Docker).
- Live stack rebuilt from the branch: web and frontend healthy; client, category and equipment form validation and the acceptance page checked in Chromium.

## [0.18.0-beta.3] - 2026-12-18

Restores the asynchronous SQLAlchemy dependency in the production image.

### Bug Fixes

- **Web Image Failed to Start on SQLAlchemy 2.1:** SQLAlchemy 2.1 moved `greenlet` behind the `sqlalchemy[asyncio]` extra (`greenlet>=1; extra == "asyncio"`). The `web` image installs the project from `pyproject.toml` with `uv pip install .`, so a freshly rebuilt image raised `ImportError: The SQLAlchemy asyncio module requires that the Python 'greenlet' library is installed` during startup and never became healthy. The Docker test image masked the gap because Playwright depends on `greenlet`, and `requirements.txt` already resolved `greenlet` 3.5.6 through SQLAlchemy. `pyproject.toml` now declares `sqlalchemy = {extras = ["asyncio"], version = "2.1.1"}`; `requirements.txt` is unchanged.

### Deployment

Rebuild the `web` image (`docker compose -f docker-compose.prod.yml up -d --build web`) — images built from `v0.18.0-beta.2` fail on a rebuild. No database migrations in this release.

### Testing

- Rebuilt `act-rental-web` and `act-rental-frontend` are healthy; `GET /api/v1/health` and the React app respond 200.
- Live Chromium check: client, category and equipment form validation; the acceptance page opens with the default date.
- Backend suites were green on beta.2 (422 passed, 1 skipped; 7 e2e); this release changes only the SQLAlchemy extras metadata.

## [0.18.0-beta.2] - 2026-12-18

A dependency refresh that moves the synchronous database driver from
psycopg2 to psycopg 3 and adopts SQLAlchemy 2.1.

### Dependencies

- **SQLAlchemy 2.0.51 → 2.1.1:** in 2.1 the default driver for a bare `postgresql://` URL became `psycopg` (v3), which the image did not install, so Alembic and the e2e database setup failed with `ModuleNotFoundError: No module named 'psycopg'` while every application test passed on `asyncpg`. The project now installs psycopg 3 instead of `psycopg2-binary` and no longer relies on the dialect default.
- **psycopg 2 → psycopg 3:** `psycopg = {extras = ["binary"], version = "^3.2"}` is a runtime dependency in `pyproject.toml` (resolved to 3.3.10 in `requirements.txt`); `psycopg2-binary` is removed from the dev group and both Dockerfiles. Synchronous URLs name the driver explicitly as `postgresql+psycopg://` in `backend/core/database.py`, `backend/core/config.py`, `tests/e2e/conftest.py` and the data extraction scripts.
- **Runtime:** `fastapi` 0.140.0 → 0.141.1, `anyio` 4.14.2 → 4.15.1, `websockets` 16.1.1 → 17.1, `watchfiles` 1.2.0 → 1.3.0, `hiredis` 3.4.1 → 3.4.2, `idna` 3.18 → 3.20, `mako` 1.3.12 → 1.4.3, `pillow` 12.3.0 → 13.0.0, `python-dotenv` 1.2.2 → 1.2.3, `setuptools` 84.0.0 → 84.1.0 (root and launcher). `websockets` is never imported by the application — it arrives only as a `uvicorn[standard]` extra — and the Pillow upgrade is exercised by the barcode image tests.
- **Tooling ranges widened:** `black` `^24.1.0` → `>=24.1,<27.0`, `faker` `^22.6.0` → `>=22.6,<41.0`.
- **npm:** `fast-uri` 3.1.6 → 3.1.8 and 4.1.3 → 4.2.1 in `package-lock.json`, covering the high-severity advisories fixed in 3.1.7 and the medium one fixed in 3.1.8.

### Deployment

The `web` image gains `psycopg[binary]` and drops `psycopg2-binary`, so the container must be rebuilt (`docker compose -f docker-compose.prod.yml up -d --build web`); a restart alone keeps the old dependencies. There are no database migrations in this release.

### Testing

- Backend in Docker on SQLAlchemy 2.1.1 and psycopg 3.3.10: 422 passed, 1 skipped (unit and integration) plus 7 e2e passed; the rebuilt web image imports both versions.
- CI on `develop` `431032ea`: Run Tests (unit, integration, e2e), Code Quality and Build Docker Image green.
- Frontend is unchanged since beta.1 apart from the `fast-uri` lockfile bump; Vitest 295 passed and `tsc && vite build` succeeded.

## [0.18.0-beta.1] - 2026-12-18

Equipment return becomes an editable acceptance page backed by a transactional
endpoint and a per-booking return date, alongside an in-app design system and a
rework of the project pages.

### Features

- **Equipment Return and Acceptance:** `bookings.actual_return_date` returns as a nullable `timestamptz` (the column dropped in March 2025), backfilled for bookings of completed projects with the project end date and guarded by a 2020–2100 year CHECK. `POST /api/v1/projects/{id}/acceptance` applies accepted and reverted booking deltas in one transaction: accepted bookings become `COMPLETED` with `actual_return_date` and free their equipment; reverted bookings return to `ACTIVE` and rent the equipment again. Per-booking dates travel in `accepted_booking_dates`, each mark records the session date at the moment of the click, and a rejected revert rolls back every accepted mark. `GET /projects/{id}` exposes `actual_return_date`, and the project table gains a position status badge with the approved priority: returned date, cancelled, completed without a date, otherwise in rent.
- **Acceptance Page:** acceptance leaves the modal for `/projects/:id/acceptance`: a scan bar shared with the add-equipment page, HID and focused-input scanning, a preview card with the full equipment composition, per-row mark buttons that carry the state in the button itself, a session summary with a submit forecast and a date chip. The session date starts on today's Moscow business day and the calendar applies a clicked day immediately with no «Готово» button. A localStorage draft per project lives 24 hours, restores fresh drafts silently, offers stale ones with «Восстановить»/«Начать заново», and drops marks the database no longer agrees with.
- **Add-Equipment Page and Cart:** adding equipment becomes `/projects/:id/add-equipment` with project context instead of an 85vh dialog. The catalogue drops the price column, shows serialized equipment at one unit, keeps new or incremented positions at the top of the cart, marks quantity > 1 with an amber tint and an «×N» badge, and leaves failed positions in the cart with their reason while successful ones leave it, so a repeated submit cannot double non-serial quantities. Below 1280 px the cart docks at the bottom with the summary and submit always visible.
- **In-App Design System:** `/design-system` documents and exercises the primitives the app actually imports: HSL tokens with `.dark` theming and a system-aware default, a comfortable/compact density switch, `StatusBadge`, `StatCard`, `PageHeader`, `Toolbar`, `DataTableShell`, `FormField`, `EmptyState` and `Skeleton`. Status text and tone for projects, equipment, bookings and acceptance now come from shared presentation maps instead of per-page copies.
- **Project Details and Navigation:** the dates and payment cards on the project page are replaced by one meta row with client, period and an inline payment status select with a four-digit confirmation code; the description sits below it and notes span the full width. The sidebar collapses to a 64 px rail and expands over the content on hover or keyboard focus, with the unused «Бронирования» item and the non-working bottom «Скан» button removed. Toasts move to the top-right so they no longer cover submit controls.
- **List Pages and Favicons:** equipment and bookings pages persist search and filters in the URL/localStorage, autofocus search, show explicit API error states with retry, and keep keyboard handling correct for Cmd+F, Enter on focused buttons and open dialogs. The React app adopts the legacy favicon set (`favicon.ico`, 180/192/512 PNGs, `site.webmanifest`) linked from `index.html`, with nginx serving the manifest as `application/manifest+json` and caching icons for a day.

### Bug Fixes

- **Concurrent Equipment Release:** `EquipmentService.change_status` checked whether other bookings still hold the equipment without locking the row, so two parallel completions could both skip the release and leave the item rented after the last commit. The equipment row is now locked and re-read before the occupancy check, and the current booking is excluded from it. Deleting an `OVERDUE` booking now releases equipment as deleting an `ACTIVE` one does.
- **Booking Updates Were Not Atomic:** `PUT /bookings/{id}` committed dates, quantity and status in separate steps, so a change rejected at the status or payment step still persisted the earlier fields. A `commit` flag is threaded through the repository and service updates; the endpoint commits once at the end and rolls back explicitly on any rejection. `StateError` now maps to 400 on PUT, matching PATCH `/status`.
- **Lost Update and Deadlock in the Mixed PUT:** two parallel PUTs could lose one requested value because the booking was loaded before the equipment lock and stayed stale in the identity map after the wait; acceptance plus a PUT could also deadlock on the equipment and booking rows. PUT now resolves `equipment_id` with a column-only read, takes the equipment row lock, and only then loads and validates the booking — the same equipment → booking order acceptance uses. Tests pin the lock order, the parallel accept/PUT scenario and the lost-update scenario.
- **Acceptance Conflicts and Revert Guards:** activating a booking is blocked while an overlapping booking is `OVERDUE`, and activating an accepted position requires reverting its acceptance first. Acceptance refuses to free equipment still held by another active or overdue booking, serializes equipment rows in id order inside the batch, and rejects foreign, cancelled, pending or conflicting bookings before mutating.
- **Moscow Business Day for Return Dates:** the year CHECK on `actual_return_date` was evaluated in UTC while the API validates the Moscow calendar day, so `2019-12-31T21:00:00Z` — 2020-01-01 00:00 in Moscow — passed one layer and failed the other. API validation and the database constraint now both use `AT TIME ZONE 'Europe/Moscow'`; the migration replaces the constraint and aborts with row counts and dates when existing rows are out of range.
- **Launcher Subprocess Encoding and DMG Build:** `DockerManager.run_command` decoded subprocess output with the py2app bundle's ASCII locale and crashed on em dashes in docker compose output; `subprocess.run`, the log monitor and the log file handler now use UTF-8. `build_app.sh` removed `build/` and `dist/` at the repository root instead of `src/build` and `src/dist`, so a stale DMG made `create-dmg` fail, and neither `setup.py py2app` nor `create-dmg` had its exit code checked.
- **Frontend Healthcheck Never Passed:** `wget` resolved `localhost` to `[::1]`, where nginx does not listen, so the compose frontend container reported unhealthy while serving HTTP 200 over IPv4. The probe now targets `127.0.0.1:5173`.
- **Scan, Draft and Preview Details:** a barcode lookup completing after a batch submit no longer alters the cart, scan bursts in the focused input follow the same rule as the global capture, drafts keep dates in id order and reject non-integer ids or years outside 2020–2100, and navigating between the project and acceptance pages no longer loses an unsaved project note.

### Database Migrations

- **`c4f1a7d92e60` — Return Date Restored and Backfilled:** adds nullable `bookings.actual_return_date` and fills it for `COMPLETED` bookings of `COMPLETED` (including soft-deleted) projects from `projects.end_date`, skipping cancelled bookings and projects; the backfill is idempotent via `actual_return_date IS NULL`. DDL runs under a 10-second `lock_timeout`, while the backfill switches to a 60-second `statement_timeout` with no lock wait cap.
- **`a2d73ec15b94` — Moscow Year Constraint:** replaces the UTC year CHECK on `actual_return_date` with the Moscow business-day expression after a preflight that reports violating rows; the same preflight guards the downgrade, and both are skipped when Alembic renders SQL offline (`--sql`).

### Testing

- Backend: 422 passed, 1 skipped, including the acceptance matrix, concurrent release, atomic PUT, parallel acceptance/PUT, lost-update and migration guard tests; the Chromium warehouse-return scenario is a pytest module that skips unless `WAREHOUSE_BROWSER_TEST=1`.
- Frontend: 30 files, 295 Vitest tests, plus `tsc && vite build`; the acceptance panel, add-equipment page, project details, design-system primitives, status maps, URL state and scanner shortcuts are covered.

### Chores

- **Codex Project Config and Feature Specs:** 11 Codex subagent definitions under `.codex/agents/`, `AGENTS.md` with repository guidance, and `.codex/config.toml` listing MCP servers with API keys passed through environment variables rather than literals. Five feature specs under `docs/features/` cover cascading booking dates, the category sort-path service, and the equipment-return design with the warehouse manager guide.
- **New Frontend Dev Dependency:** `@tailwindcss/container-queries` `^0.1.1` backs the container-aware layout in the design-system primitives.

## [0.17.0-beta.8] - 2026-09-28

A dependency batch, unblocked by fixing the test that had been failing it.

### Bug Fixes

- **Booking Date Filter Test Failed Overnight:** `test_filter_by_date_range` built its range from a naive `datetime.now()`. The API reads a naive datetime as Moscow time — `ensure_timezone_aware` in `backend/core/timezone_utils.py` — and stores UTC, so between 00:00 and 03:00 the subtraction rolled the date back a day and the assertion on the date prefix failed. Dependabot triggers its CI at about 01:50 UTC, so every one of its pull requests carried a red check for this reason alone while anything merged during the day passed. The range is now built with `datetime.now(MOSCOW_TZ)`, compared against the UTC date of the response, and passed through `params` — `isoformat()` on an aware datetime emits `+03:00`, and a raw `+` in a query string decodes to a space. Verified by running the container at UTC+7 with a local clock of 01:59, a harsher skew than CI's: the test fails there before the change and passes after.

### Dependencies

- **Runtime:** `starlette` 1.3.1 → 1.7.0, `alembic` 1.18.5 → 1.20.0, `pydantic` 2.13.4 → 2.13.5, `uvicorn` 0.51.0 → 0.53.0, `greenlet` 3.5.4 → 3.5.6, `typing-inspection` 0.4.2 → 0.4.4. The `starlette` jump is the one that warranted attention — 1.x dropped the legacy `TemplateResponse` argument order back in beta.5 and took every server-rendered page to a 500 — but the call sites have used the current signature since then, and `tests/integration/test_web_routes.py` covers them.
- **Tooling Ranges Widened:** `mypy` `^1.8.0` → `>=1.8,<3.0`, `isort` `^6.0.0` → `>=6,<10`, `pre-commit` `^3.6.0` → `>=3.6,<5.0`, `wheel` 0.47.0 → 0.48.0. Widening the `mypy` ceiling is the notable one, since a new major could surface type errors the pinned version never reported; the type check passes on the resolved version.

All ten bumps were merged only after their branches were rebased onto the fixed test and re-ran green — none of them required a source change, which is what confirms the failures were the test's own.

## [0.17.0-beta.7] - 2026-09-22

The printed equipment list becomes a handover act, and the pagination layer
is migrated to the API that `fastapi-pagination` 0.16 requires.

### Features

- **Project Print Form Is Now a Handover Act:** The heading reads `АКТ ВЫДАЧИ ОБОРУДОВАНИЯ от <дата> (<время>) №` with a ruled blank for the number, which is filled in by hand. The blank is an empty inline-block with a bottom border rather than a run of underscores, so its width is exact instead of depending on the font's underscore glyph and its spacing.
- **Liability Column Removed From the Print Form:** The printed list is handed to the client, so the per-item `Сумма ответственности` column no longer belongs on it. The category separator `colspan` drops from 6/5 to 5/4 to match the new column count, and `.col-name` widens from 42% to 54% so the table still spans the page. Both layouts were checked against rendered output: four columns without the dates column, five with it.

### Bug Fixes

- **Pagination Broke Under `fastapi-pagination` 0.16:** 0.16.0 made `paginate()` from `fastapi_pagination.ext.sqlalchemy` sync-only and moved async pagination to a new `apaginate()` coroutine. Passing an `AsyncSession` to `paginate()` raises `Coroutine AsyncSession.scalar is not allowed in sync flow`, taking every paginated endpoint to a 500. All five call sites across `bookings.py`, `projects.py` and `equipment.py` now use `apaginate`; the signature is unchanged and transformer lambdas were left alone, since `AsyncItemsTransformer` accepts sync callables. The floor is `>=0.16.0` rather than Dependabot's `>=0.15.15`, because `apaginate` does not exist in 0.15.x.
- **Print Form Timestamped in UTC:** `generated_at` was a naive `datetime.now()`. The container runs in UTC and the template filters convert only timezone-aware values to Moscow time, so `Документ сформирован` ran three hours early — and shortly before midnight would have carried the previous day's date. Making `generated_at` timezone-aware lets the existing `MOSCOW_TZ` conversion apply. A `format_time` filter joins `format_date` and `format_datetime`, following their string handling and timezone conversion.

### Dependencies

- **Runtime:** `fastapi` 0.140.0 → 0.141.1, `uvicorn` 0.51.0 → 0.53.0, `websockets` 16.1.1 → 17.1, `redis` 8.0.1 → 8.1.0, `hiredis` 3.4.0 → 3.4.1, `pydantic-core` 2.46.4 → 2.49.0, `pydantic-settings` 2.14.2 → 2.15.0, `annotated-doc` 0.0.4 → 0.0.5, `setuptools` 83.0.0 → 84.0.0. Each was merged only after CI ran against a current base; the runs originally attached to these pull requests had failed in July and August against an older `develop` and were stale rather than red.
- **`fastapi-pagination` 0.15.15 → 0.16.0:** Handled separately from the others, since the bump alone breaks the application — see Bug Fixes.
- **npm Security Groups:** 25 packages across the root and `frontend-react`, including `minimatch`, `brace-expansion`, `shell-quote`, `js-yaml`, `ws`, `undici`, `fastify` and `@babel/core`. The group also carried `react-router` 6.30.5 → 7.18.4, a major jump; `tsc && vite build` completes on the new version, so nothing broke at compile time, though no test exercises routing at runtime.

### Chores

- **Code Graph Ignore File:** `.code-review-graphignore` keeps vendored minified libraries in `frontend/static/{js,css}/lib` and build artefacts out of the code graph. The effect on the current graph is small — minified single-line files yield almost no AST nodes — so it is mainly insurance against `dist/`, `node_modules/` and `htmlcov/` landing there later.

## [0.17.0-beta.6] - 2026-07-27

Dependency housekeeping following the refresh in beta.5.

### Chores

- **`python-barcode` 0.15.1 → 0.16.1:** Raised in `pyproject.toml` with `requirements.txt` regenerated to match. The package backs barcode generation and image writing in `backend/services/barcode.py`, so the upgrade was verified by generating a Code128 barcode through `ImageWriter` on the new version in addition to the full suite.
- **Launcher Pins:** `PyQt5` 5.15.10 → 5.15.11, `py2app` 0.28.8 → 0.28.10, `wheel` 0.46.2 → 0.47.0. The launcher is a PyQt5 application built with py2app and is not exercised by the test suite, so these are patch-level bumps verified by nothing beyond a successful resolution.
- **Redundant Dependabot Entry Removed:** The `/ACT-Rental-Launcher` entry added in beta.5 was based on a wrong premise — the root `directory: "/"` entry already scans requirements files recursively and had covered the launcher since at least January. The extra entry produced two pull requests per launcher package against the same file.

## [0.17.0-beta.5] - 2026-07-26

Dependency refresh, carried out in two stages so that a regression could be
attributed to one or the other.

### Dependencies

- **Within-major updates:** `uvicorn` 0.27.1 → 0.51.0, `websockets` 12.0 → 16.1.1, `sqlalchemy` 2.0.25 → 2.0.51, `asyncpg` 0.29.0 → 0.31.0, `aiofiles` 23.2.1 → 25.1.0, `python-multipart` 0.0.22 → 0.0.32. `uvicorn` and `websockets` are nominally major jumps but touch no application code: `uvicorn` is launched through CLI flags and `websockets` is never imported, arriving only as a `uvicorn[standard]` extra.
- **Major updates:** `fastapi` 0.115.14 → 0.140.0, `starlette` 0.46.2 → 1.3.1, `redis` 5.3.1 → 8.0.1, `fastapi-pagination` 0.12.34 → 0.15.15. Only starlette required source changes; the cache layer and the pagination call sites were unaffected despite the major jumps.
- **Production Requirements Cleanup:** Regenerating `requirements.txt` from `pyproject.toml` dropped `python-jose`, `ecdsa`, `pyasn1` and `cryptography`. `python-jose` had been commented out of `pyproject.toml` over an `ecdsa` CVE, but it and its dependency chain were still installed in production through `make install-prod`. `factory-boy` and `faker` were also dropped — test dependencies that had leaked into the production set.
- **Unused `passlib` Removed:** `passlib` and `types-passlib` are imported nowhere in the codebase. Like `python-jose`, they are left over from JWT authentication that was never implemented; removing them also drops the `bcrypt` chain.

### Bug Fixes

- **Server-Rendered Pages Broke Under starlette 1.x:** starlette 1.x dropped the legacy `TemplateResponse(name, context)` argument order in favour of `TemplateResponse(request, name, context)`. With the old calls the context dict landed where the template name belongs and Jinja raised `TypeError: unhashable type: 'dict'`, taking every page to a 500. All 15 call sites across 7 route modules now pass `request` first.
- **Private starlette Symbol:** `_TemplateResponse` is no longer exported by `starlette.templating`. It was only ever used as a return annotation, so handlers are annotated with `HTMLResponse` instead — which `TemplateResponse` subclasses, keeping the annotation accurate.

### Testing

- **Web Route Coverage:** The starlette break passed the entire suite — 371 tests green while every server-rendered page returned 500 — because no test touched a non-API route. `tests/integration/test_web_routes.py` now covers the eight list pages, the project detail page and the printable form.

### Chores

- **Dependabot Configuration:** Added a `/ACT-Rental-Launcher` entry; the launcher pins its own dependencies but only the repository root was configured, so updates for it were never proposed. Removed `auto-merge`/`auto-merge-conditions`, which are not part of the Dependabot schema and referenced a Jenkins check this repository does not run, and `reviewers`, which GitHub has removed in favour of CODEOWNERS — an invalid configuration file is rejected wholesale.
- **Launcher Dependency:** `setuptools` 78.1.1 → 83.0.0.

## [0.17.0-beta.4] - 2026-07-26

### Bug Fixes

- **Scan Session Quantity Lost on Handover:** Quantity of non-serialized equipment did not survive the path from a scan session to a created project, so every position arrived with quantity 1. The scanner handed session items to the cart one call per position while `addItem` always stored 1; it now takes an amount and adds it to an existing entry instead of incrementing by one.
- **Repeat Adds Duplicated Equipment Rows:** Adding equipment to an existing project always created a new booking, so adding the same non-serialized item twice left two rows instead of one with quantity 2. A booking covering the same equipment over the same period is now reused. Serialized equipment still gets one booking per item, and bookings whose dates were moved off the project period are left alone so an added unit cannot silently change period.
- **Project Equipment Order Diverged From the Print Form:** The list sorted by category name then equipment name, which ignored the category tree and the serial-number pass entirely. Live data nests up to five levels, so the two lists disagreed in practice. Ordering now reproduces the print route's three stable passes — category ancestry, then serial number, then name — verified against rendered print output for three projects (195, 174 and 154 positions).
- **Equipment `notes` Missing From GET Responses:** `notes` was not returned by equipment read endpoints.
- **Duplicate Cart Toasts:** Cart feedback ran inside a `setEntries` updater, and React StrictMode invokes updaters twice in development, so every add raised two toasts.
- **Docker Build Fetched `uv` Over the Network:** `Dockerfile` and `Dockerfile.test` installed `uv` through the astral.sh shell installer; both now install it from PyPI, removing a network dependency and an unpinned remote script from the build.

### Features

- **Equipment Cart on the Project Page:** Ported the legacy staging-cart flow to the React project page. Scanning or picking from the catalogue fills a cart instead of booking immediately; positions are unique per equipment with caps of 50 positions and 10 units each, and each position books either the project period or its own date range. The transfer runs as one batch: serialized equipment is availability-checked and rejected with its conflicts, non-serialized merges into a matching booking, a failing position no longer aborts the rest, and the project refreshes once at the end.
- **Barcode Capture Regardless of Focus:** Scans are captured even while a text field has focus, matching the legacy project page. The scanner-page hook deliberately ignores keystrokes aimed at inputs, so a scan made with the caret in the search box was previously swallowed by that field. Codes that fail validation are now surfaced instead of dropped silently.
- **Category Sort Path on Project Bookings:** `sort_path` — the category ancestry the print form orders by — is now exposed on `BookingInProject`, so clients can reproduce the print order. Built by `CategoryService.get_sort_path_map()` from a single query with an in-memory tree walk and a guard against `parent_id` cycles, rather than the per-category tree walk the print route uses.

### Testing

- **Scan Session Quantity Round-Trip:** Coverage for the only stored session field that cannot be re-derived from the equipment record — quantity survives create and update, and still defaults to 1 when omitted.
- **Cart, Batch Transfer and Scan Capture:** Unit coverage for cart limits and stacking rules, per-position dates, batch merging and conflict rejection, and the scan-capture heuristics including capture while an input has focus.
- **Sort Path Parity:** Unit and integration tests asserting the exposed ancestry equals the path the print form builds, since a divergence would silently reorder the project list.

### Chores

- **Dependency Security Updates:** Merged `cryptography` and `python-multipart` bumps from `main` (#139, #140).
- **Deprecated `baseUrl` Removed:** Dropped `baseUrl` from the React `tsconfig.json`; it stops functioning in TypeScript 7.0, and `paths` have resolved relative to `tsconfig.json` since TS 4.4, so the `@/` alias is unchanged.

## [0.17.0-beta.3] - 2026-04-23

### Bug Fixes

- **Year-Range Validator Broke Read Endpoints:** Fixed a regression introduced in 0.17.0-beta.2 where the Pydantic `@field_validator` on `ProjectBase`/`BookingBase` also ran when FastAPI serialized responses via `ProjectResponse`, `BookingResponse`, `ProjectWithBookings`, and `BookingWithDetails` (all inherit the Base classes with `from_attributes=True`). Any existing row with an out-of-range year (e.g. legacy `0026` rows from the pre-0.17.0-beta.2 bug) caused list endpoints to return 500 instead of data.

### Architectural Improvements

- **Reusable `YearRangeMixin`:** Replaced per-class duplicated validators with a single `YearRangeMixin` applied only to input schemas (`ProjectCreate`, `ProjectUpdate`, `BookingCreate`, `BookingUpdate`, `BookingCreateForProject`). Uses `check_fields=False` so the mixin works for both required and optional date fields without per-schema customization.
- **Base-Schema Documentation:** Added explicit docstring warnings on `ProjectBase` and `BookingBase` noting they must not be used directly as request body types.

### Database Migrations

- **Legacy Bad-Year Scrub (`8a7f2b1c9d4e`):** Alembic migration that remaps `projects`/`bookings` rows with `start_date` or `end_date` year in the narrow window `20..30` (matching the known bug signature of the early 2026 frontend regression) by adding 2000 years. Creates a dedicated audit table (`_scrub_8a7f2b1c9d4e_audit`) capturing original values per row so the change is persistent, queryable, and reversible. Pre-flight check rejects any row with year in `100..2019` or `> 2100` — these don't match the bug signature and need manual review before the follow-up CHECK migration can run. Emits `RAISE NOTICE` per affected row. Adds `lock_timeout`/`statement_timeout` guards against indefinite blocking.
- **Year-Range CHECK Constraints (`b9c3e4f2a6d8`):** Adds four database-level CHECK constraints (`projects_start_date_year_chk`, `projects_end_date_year_chk`, `bookings_start_date_year_chk`, `bookings_end_date_year_chk`) enforcing `EXTRACT(YEAR FROM column) BETWEEN 2020 AND 2100` as defense in depth against any application-layer bypass. Uses the `NOT VALID` + `VALIDATE CONSTRAINT` pattern — `ADD CONSTRAINT ... NOT VALID` holds `AccessExclusiveLock` only for the catalog write; `VALIDATE CONSTRAINT` then scans rows under `ShareUpdateExclusiveLock` which permits concurrent reads and writes.

### Testing

- **Regression Test Coverage:** Added `tests/unit/test_year_range_validation.py` covering (a) response schemas tolerating legacy bad-year data, (b) create/update schemas rejecting out-of-range years, (c) boundary cases (2019 rejected, 2020 accepted, 2100 accepted, 2101 rejected), and (d) `None` pass-through on optional update fields.

## [0.17.0-beta.2] - 2026-04-19

### Bug Fixes

- **Date Year Parsing Fix:** Fixed critical data integrity bug where project/booking dates in 2026 were being saved as year 0026 in the database. Root cause was asymmetric format/parse in `DateTimeRangePicker`: display format used 2-digit year (`dd.MM.yy`) while parser tried 4-digit format first, interpreting `26` as year `0026`. Changed `DISPLAY_FORMAT` to `dd.MM.yyyy HH:mm` and removed 2-digit year fallbacks from parse formats.

### Architectural Improvements

- **Centralized Date Format Constants:** Introduced `frontend-react/src/lib/date-formats.ts` exposing `DATE_FORMAT`, `DATE_TIME_FORMAT`, `DATE_SHORT_FORMAT`, and `DATE_PARSE_FORMATS`. Refactored 6 pages/components to import these constants instead of inline format strings, eliminating format drift.
- **Backend Year-Range Validation:** Added reusable Pydantic `field_validator` on `start_date`/`end_date` fields in `ProjectBase`, `ProjectUpdate`, `BookingBase`, `BookingUpdate`, and `BookingCreateForProject`, rejecting years outside 2020–2100 as defense in depth against future frontend bugs.
- **BookingsPage Year Display:** Booking list dates now include the year to disambiguate bookings spanning year boundaries.

### DevOps

- **Configurable Docker Host Ports:** Added `WEB_HOST_PORT`, `POSTGRES_HOST_PORT`, `REDIS_HOST_PORT`, `FRONTEND_HOST_PORT` environment variables to both `docker-compose.yml` and `docker-compose.prod.yml`. Defaults preserved — allows overriding host ports without modifying compose files when local services conflict (e.g. existing postgres on 5432). Prod file preserves `127.0.0.1:` binding for db/redis (security).
- **.gitignore Fix:** Added explicit negation `!frontend-react/src/lib/` to prevent the Python `lib/` ignore pattern from catching frontend library files.

## [0.17.0-beta.1] - 2026-02-19

### Complete React Frontend Migration

Full migration of all 6 core modules from legacy Jinja2/Bootstrap/Vanilla JS to React 18 + TypeScript + Vite + shadcn/ui. 94 commits, 183 files changed, ~29,500 lines added.

### Clients Module Migration

- **Full CRUD Implementation:** Migrated clients list with paginated table, detail pages, search, and delete confirmation dialogs to React with TanStack Query for server state management.
- **Client Form Dialog:** React Hook Form + Zod validation with all fields optional except name, matching the backend PATCH endpoint for partial updates.

### Categories Module Migration

- **Tree View with Split Panel:** Implemented hierarchical category management with CategoryTreeView, CategoryTreeNode, and CategoryEditPanel components. Collapsible tree nodes with inline editing and subcategories dialog.
- **Backend Enhancement:** Added subcategories API endpoint with hierarchical sorting, improved category sorting logic and error handling utilities.

### Equipment Module Migration

- **Full CRUD with Barcode System:** Migrated equipment list, detail pages, and form dialogs. Added client-side barcode generation using bwip-js and print dialog with DataMatrix/Code128 support.
- **Rental Status Badge:** Implemented RentalStatusBadge component with hover card showing active projects for rented equipment. Backend updated to include PENDING bookings in active project queries.
- **Scanner Integration:** Added equipment-to-scan-session button on equipment detail page for direct scanner workflow integration.

### Projects Module Migration

- **Dual View Modes:** Card and table views with localStorage persistence for view mode preference. Card view with collapsible status groups (DRAFT, ACTIVE, COMPLETED, CANCELLED) and controlled expand/collapse state.
- **Cart-Based Project Creation:** NewProjectPage with EquipmentPicker, item-level date management, and batch booking API integration. Inline booking editing on project details page.
- **Payment Status Management:** PaymentStatusChanger component with 4-digit captcha verification, matching the backend `PATCH /projects/{id}/payment-status` endpoint.
- **Client Filter:** Search-as-you-type client popover with debounced API search and quick selection.
- **URL State Persistence:** All filters (status, payment status, client, search, pagination) persisted in URL params for shareable links and browser back/forward support. See dedicated section below.

### Bookings Module Migration

- **Paginated List:** BookingsPage with status filters, date range selection, and configurable pagination. TanStack Query integration for automatic cache management.

### Scanner Module Migration

- **HID Barcode Scanner Integration:** Complete scanner page with barcode input capture, scan result cards with equipment details, and scan history feed with chronological event tracking.
- **Session Management:** Local scan sessions with server sync via REST API. Session table with item management (add/remove), normalized storage (equipment IDs only), and duplicate server session prevention on load.
- **UX Features:** Keyboard shortcuts for common operations, sound feedback for successful/failed scans, equipment history panel with rental information, status update sheet for equipment condition changes.
- **Compact Layout:** Flattened scanner page layout with compact session header, removed status card for cleaner interface. Full Russian localization.

### URL State Persistence Infrastructure

- **Generic `useUrlState` Hook:** TypeScript hook wrapping React Router's `useSearchParams` with localStorage sync. Typed schema definition with NaN-safe number parsing, `Number(null) === 0` guard, and synchronous initialization from localStorage via `useMemo` to prevent double API fetches.
- **Priority Chain:** URL params → localStorage → schema defaults. Page number excluded from localStorage (`persist: false`) to prevent stale page numbers on fresh navigation.
- **Debounced Search:** Search input with 300ms debounce and ref guard (`lastCommittedSearch`) to prevent feedback loops between URL state and input field. Browser back/forward properly restores search input value.
- **PaginationControls Refactor:** Removed internal `onPageChange(1)` from page size change handler. All 4 consumers (Equipment, Bookings, Clients, EquipmentPicker) updated to explicitly reset page on size change.
- **Card Group Persistence:** Collapsible StatusGroup component refactored from uncontrolled (`defaultOpen`) to controlled (`isOpen`/`onOpenChange`). Expanded/collapsed state persisted in localStorage via `useLocalStorage` hook.

### UI/UX Improvements

- **Project Status Badges:** Updated color scheme — active=green (`success`), completed=blue (`info` variant, new), cancelled=grey (`secondary`). Added `info` variant to Badge component (`bg-sky-500`).
- **Payment Status Indicators:** Replaced text badges with colored dot indicators — red-600 (unpaid), amber-400 (partially paid), green-500 (paid). Tooltip on hover for accessibility.
- **Uniform Badge Width:** `min-w-[70px]` with centered text on status badges in both card and table views for visual alignment.
- **Date Range Picker Fixes:** Fixed inability to change start date after initial selection. Fixed cleared selection reset causing stale state.
- **Shared Components:** MainLayout with sidebar navigation and dynamic page titles, ConfirmDeleteDialog, DateTimeRangePicker, PaginationControls with configurable page sizes.

### Testing Infrastructure

- **Vitest Setup:** Installed vitest 4.x, @testing-library/react, @testing-library/jest-dom, @testing-library/user-event, jsdom. Created `vitest.config.ts` with path aliases and jsdom environment. Added `npm run test` and `npm run test:watch` scripts.
- **useUrlState Tests (16):** Defaults, URL parsing, NaN protection, `Number(null)` guard, clean URLs, unknown param preservation, batch updates, localStorage write/restore/priority/cleanup/corruption recovery, setParams stability, nullable strings.
- **PaginationControls Tests (6):** Rendering, page navigation, page size change interactions.
- **StatusGroup Tests (3):** Controlled open/close behavior, empty state rendering.

### DevOps & Docker

- **React Frontend Containerization:** Added `Dockerfile` (production with nginx) and `Dockerfile.dev` (development with Vite HMR) for the React frontend. Updated `docker-compose.yml` and `docker-compose.prod.yml` with frontend service configuration. Added nginx.conf for SPA routing.
- **Docker Cache Optimization:** Enabled Docker layer caching for faster image rebuilds in macOS launcher. Fixed Docker build failures in py2app macOS bundle.
- **Healthcheck Tuning:** Updated healthcheck intervals and removed python-jose dependency (CVE mitigation).

### Backend Changes

- **Clients API:** Added PATCH endpoint for partial client updates with optional fields (all except name).
- **Categories API:** New subcategories endpoint with hierarchical sorting.
- **Scan Sessions:** Server sync improvements with atomic session loading, duplicate prevention, and normalized storage.
- **Trailing Slash Standardization:** Standardized trailing slash convention across all API routes and Jinja2 templates for consistent behavior.
- **Equipment Repository:** PENDING bookings now included in active project queries for accurate rental status display.
- **Barcode:** Added quiet zone padding to DataMatrix barcode for improved scanner readability.

### macOS Launcher

- **Backup Portability:** Fixed cross-machine backup restore issues with absolute path handling and Docker volume restoration.
- **Build Fixes:** Resolved Docker build failures in py2app bundle with proper PATH environment setup.

### Technical Improvements & Bug Fixes (0.17.0-beta.1)

- Initialized React 18 frontend with Vite, TypeScript, TanStack Query, React Router, and shadcn/ui component library
- Resolved ESM path alias issues with relative imports and URL-based resolution in Vite config
- Fixed TypeScript type issues across React components with proper generic typing
- Added comprehensive `.gitignore` and `.dockerignore` for React frontend
- Fixed import loops and missing UI components (tabs, collapsible, command, hover-card, sheet, drawer, radio-group)
- Implemented compact UI with configurable pagination across all list pages
- Fixed dynamic page titles in MainLayout using React Router location
- Fixed client name display and date formatting on projects page
- Removed node_modules from git tracking and configured proper gitignore patterns
- Fixed lint issues in calendar component and service files
- Added migration status tracking document (MIGRATION_STATUS.md)
- Added scanner migration plan documentation with legacy analysis

## [0.16.0-beta.2] - 2026-01-07

### Project Payment Status Tracking System

- **New Payment Status Feature:** Added independent `ProjectPaymentStatus` enum (UNPAID, PARTIALLY_PAID, PAID) with PostgreSQL ENUM type, database index, and migration. Existing COMPLETED projects automatically set to PAID status for data consistency.
- **Secure Status Updates:** Implemented captcha-protected payment status changes via new `PATCH /projects/{id}/payment-status` API endpoint. Backend validates 4-digit code from environment variable with `CaptchaError` exception and `X-Error-Type` header for frontend error differentiation.
- **Visual Status Indicators:** Added color-coded payment status badges (green/yellow/red) in project header, list table view, and card view. CSS animations provide visual feedback on status updates.
- **Payment Status Filtering:** Extended projects list API and frontend with payment status filter dropdown. Full-stack implementation from repository through service to API and JavaScript.

### Client Search Enhancement

- **Server-Side Client Search:** Migrated clients list search from client-side to server-side with hardened UI state management. Improved search reliability and sorting logic for better user experience.

### Development Infrastructure

- **Mypy Configuration Sync:** Synchronized mypy versions (v1.14.1) and dependencies between pre-commit and CI workflow. Added `sqlalchemy[mypy]==2.0.45` to both configurations for consistent type inference. Resolved redundant-cast/unused-ignore conflicts with `getattr()` pattern.
- **Type Stubs Alignment:** Added missing type stubs (types-passlib, types-python-jose, types-python-dateutil, etc.) to CI workflow matching pre-commit configuration.

### Technical Improvements & Bug Fixes (0.16.0-beta.2)

- Added `ProjectPaymentStatus` enum to models with proper PostgreSQL ENUM type registration
- Created `CaptchaError` exception class with validation error inheritance
- Implemented `update_payment_status` service method with captcha validation
- Added payment status to `ProjectResponse` schema and `get_project_as_dict` helper
- Extended repository and service layers with payment_status filtering
- Created `payment-status.js` module with inline captcha UI and dot progress indicators
- Added `payment-status.css` with status badge colors and captcha styling
- Fixed Select2 callback in projects-list.js for proper client dropdown initialization
- Removed unused `payment_status` field from `ProjectUpdate` schema

## [0.16.0-beta.1] - 2025-09-29

### Timezone Normalization and Cart Enhancement

### Moscow Timezone Infrastructure Implementation

- **Backend Timezone Utilities:** Added `backend/core/timezone_utils.py` with Moscow TZ constants and normalization functions for consistent datetime handling across the application. Implemented `ensure_timezone_aware()` to handle naive datetimes and `normalize_project_period()` to preserve explicit times while defaulting end-of-day to 23:59.
- **Service Layer Integration:** Enhanced BookingService.create_booking() and CrudOperations.create_project() with timezone utils integration, replacing UTC assumptions with proper Moscow timezone handling. Added conditional normalization in BookingOperations.create_project_with_bookings() ensuring all datetime objects are timezone-aware before database storage.
- **Timezone Consistency:** Resolved timezone shifts in booking and project operations by applying Moscow timezone normalization throughout the system, eliminating booking time discrepancies and ensuring accurate local time representation.

### Frontend DateTime Enhancement

- **Centralized DateTime Utilities:** Created `frontend/static/js/utils/datetime.js` with date normalization functions replacing scattered manual time manipulations. Added `clampStartIfDateOnly()` and `clampEndIfDateOnly()` for proper time boundaries and `toApiIso()` for consistent API datetime serialization.
- **Project Integration:** Updated projects-new.js to use new datetime utilities, eliminating manual hour(0)/hour(23) calls and ensuring consistent date/time flow across project creation workflow. Implemented time preservation logic maintaining user-specified times for hourly rentals.
- **API Serialization:** Standardized datetime formatting through centralized utilities ensuring consistent communication between frontend and backend components.

### Universal Cart System Improvements

- **Enhanced Date Parsing:** Improved cart-integration.js with universal date parsing removing daterangepicker dependency limitations. Added support for multiple date formats (DD.MM.YYYY HH:mm and DD.MM.YYYY) with robust fallback parsing mechanisms and custom date handling fixes.
- **Event Delegation Enhancement:** Extended event delegation to table body elements for dynamic content in cart-event-handler.js, improving container-level delegation for dynamically rendered cart elements. Enhanced cart-ui.js table body binding fixes for embedded table mode operations.
- **Quantity Control Optimization:** Fixed quantity control buttons with proper type="button" specifications in cart-templates.js and improved cart-renderer.js daterangepicker initialization for table mode with existing value parsing from input fields.

### UI Workflow Optimization

- **Deprecated Element Removal:** Removed "Add to Project" button from projects/view.html template enforcing cart-based workflow as the single equipment addition pathway. Cleaned up event handlers removing deprecated addToProjectBtn references from equipment/index.js, equipment/ui.js, and equipment/availability.js.
- **Workflow Enforcement:** Streamlined equipment addition interface through cart system eliminating multiple conflicting workflow paths. Enhanced template simplification and availability check optimization removing unused button availability logic.

### Technical Improvements & Bug Fixes (0.16.0-beta.1)

- Enhanced timezone handling preventing booking conflicts and scheduling errors through consistent Moscow TZ application
- Improved cart functionality with universal date parsing and enhanced event delegation for dynamic content support
- Streamlined project workflows reducing complexity through enforced cart-based equipment addition process
- Fixed custom_start_date/custom_end_date assignment issues in cart integration with comprehensive debugging integration
- Optimized daterangepicker initialization and event handling for improved user experience across all cart modes
- Enhanced code maintainability through centralized datetime and timezone utilities replacing scattered logic throughout the system

## [0.15.2-beta.1] - 2025-09-25

### Equipment Booking History - Complete Rental Lifecycle Visibility

### Soft-Delete Support Implementation

- **Complete Booking History:** Implemented comprehensive soft-delete support across repository, service, and API layers to resolve critical production issue where completed equipment rentals were missing from booking history. Added configurable `include_deleted` parameter with optimized default behavior to show complete rental lifecycle.
- **Repository Layer Enhancement:** Added `include_deleted: bool = False` parameter to `get_by_equipment` and `get_paginatable_query` methods with conditional WHERE clause construction. Maintained backward compatibility while enabling flexible data access patterns and preserving query performance for standard use cases.
- **Service Layer Integration:** Enhanced `get_filtered_bookings_query` and `get_by_equipment` service methods with parameter propagation architecture. Implemented consistent parameter passing through service layer to repository methods while preserving existing business logic and validation patterns.
- **API Endpoint Enhancement:** Modified equipment booking endpoints to include soft-deleted records by default (`include_deleted=True`), resolving missing booking data for equipment ID 45 and similar production cases. Enhanced user experience through comprehensive information display while maintaining existing API response format and pagination structure.

### Production Issue Resolution

- **Missing Data Recovery:** Fixed critical production issue where completed equipment rentals were not displayed in booking history, affecting operational decision-making and equipment utilization analysis. Restored complete audit trail visibility for all equipment rental operations.
- **Performance Optimization:** Implemented conditional filtering with efficient WHERE clause construction to optimize database query performance. Added pagination support with soft-delete awareness while maintaining query execution efficiency across all booking-related operations.
- **Operational Insights:** Enabled comprehensive equipment rental history tracking supporting maintenance planning, usage optimization, and compliance requirements. Enhanced decision support through complete equipment performance data and rental lifecycle visibility.

### Technical Improvements & Architecture (0.15.2-beta.1)

- Enhanced booking repository with configurable soft-delete filtering maintaining backward compatibility
- Implemented three-layer parameter propagation (API → Service → Repository) for consistent behavior
- Added conditional query optimization preventing unnecessary filtering overhead when soft-deleted records not needed
- Fixed equipment booking history completeness resolving critical production data visibility gaps
- Maintained existing API contracts while defaulting to comprehensive data display for improved user experience
- Enhanced audit trail preservation supporting compliance and operational analysis requirements

## [0.15.1-beta.1] - 2025-09-24

### Barcode System UI/UX Enhancements & Validation Flexibility

### Enhanced Print & Preview System

- **Responsive Modal Design:** Increased barcode preview modal width by ~30% (650px max-width) with proper mobile compatibility and responsive breakpoints. Enhanced preview container dimensions (225px width) for improved visibility and user experience.
- **Professional Print Typography:** Implemented adaptive font sizing to prevent text wrapping in print layouts, with dynamic font adaptation based on barcode length. Added consistent typography across Code128 and DataMatrix formats with proper spacing and alignment.
- **Dual-Content DataMatrix Labels:** Enhanced DataMatrix print system to display both barcode value and serial number on separate lines when available. Implemented intelligent content composition with fallback to single-line display for equipment without serial numbers.
- **Overflow Prevention:** Added nowrap/ellipsis handling for long barcode values in preview displays, preventing layout breaks and maintaining clean visual appearance across all barcode formats.

### Equipment Detail Page Stability

- **Runtime Error Resolution:** Fixed critical undefined 'barcode' reference errors by implementing data source prioritization (EQUIPMENT_DATA.barcode over DOM content) with robust fallback mechanisms. Eliminated page crashes during barcode operations and equipment detail navigation.
- **State Synchronization:** Enhanced barcode regeneration workflow to update both DOM display and in-memory data structures, preventing inconsistent state after barcode updates. Fixed booking history pagination initialization to prevent crashes on equipment detail pages.
- **Event Handler Optimization:** Cleaned up duplicate event listeners and removed references to undefined functions, improving page load performance and reducing memory usage. Streamlined event management for better maintainability.

### Flexible Backend Validation

- **Enhanced String Support:** Relaxed validation in barcode image generation endpoints to accept any non-empty string, enabling support for complex barcode formats like "K2.0000071-7114" with dots and extended character sets.
- **API Consistency:** Maintained strict validation for core generation/validation APIs while providing flexibility for image generation use cases. Enhanced type safety with proper string validation and trimming throughout the barcode service layer.
- **Pattern Recognition:** Updated frontend barcode scanner validation to support alphanumeric characters, hyphens, and dots, expanding compatibility with various barcode format standards used in equipment management.

### UI/UX Improvements

- **Mobile Responsiveness:** Implemented responsive design patterns for barcode modals maintaining functionality across all device sizes with proper margin handling and viewport optimization.
- **Visual Consistency:** Standardized spacing, typography, and layout elements across all barcode-related interfaces for cohesive user experience. Enhanced preview boxes with improved dimensions and professional appearance.
- **Error Prevention:** Added comprehensive fallback mechanisms throughout the barcode system to prevent runtime errors and ensure graceful degradation when data is unavailable or incomplete.

### Technical Improvements & Bug Fixes (0.15.1-beta.1)

- Enhanced barcode pattern validation regex to support dot characters in complex equipment identifiers
- Improved print system with adaptive font sizing preventing overflow in various barcode formats
- Fixed equipment detail page barcode handling with proper data source prioritization and fallbacks
- Streamlined event listener management removing duplicate handlers and undefined function references
- Updated CSS for responsive modal sizing and improved mobile compatibility across barcode interfaces
- Enhanced API validation flexibility while maintaining backward compatibility for existing integrations

## [0.15.0-beta.2] - 2025-08-27

### Comprehensive Backup and Restore System

- **Automated Backup Infrastructure:** Added `create_backup.sh` script for automated full system backups with PostgreSQL database dumps, version detection, and validation. Docker volume backups (postgres, redis, media) with compression and timestamped backup directories with comprehensive metadata. External storage in `~/Documents/ACT-Rental-Backups/` with configurable retention policies.
- **Volume-Based Restoration:** Replaced SQL-based restore with Docker volume restoration for improved reliability and eliminated database migration conflicts. Container lifecycle management with proper cleanup procedures, absolute path handling for Docker Compose operation, and exact state restoration preserving Alembic versions.
- **Desktop Launcher Integration:** BackupManager and BackupService with caching, performance optimizations, and comprehensive validation. BackupInfo dataclass with formatted properties and system readiness checks. Integrated backup UI components in MainWindow with progress tracking, real-time status monitoring, and automated backup operations with confirmation dialogs.

### CI/CD Pipeline Stabilization and Docker Improvements

- **Docker Build Fixes:** Resolved Alpine Linux package compatibility issues for Playwright dependencies with correct accessibility package names (`libatk1.0-0`, `libatk-bridge2.0-0`, `libatspi2.0-0`). Reverted to Debian-based image for better Playwright wheel compatibility and added missing dependencies (`libcairo2`, `libpango-1.0-0`). Enhanced package installation with aptitude for better dependency resolution.
- **Build Context Improvements:** Added README.md to Docker build context for Poetry compatibility, fixed script execution order and file permissions. Resolved "Readme path does not exist" error during package installation and updated Debian sources to use bookworm (latest stable).
- **Pre-commit Integration:** Added convenient Makefile targets (`make pre-commit-install`, `make pre-commit`, `make pre-commit-check`) for automated code quality checks. Fixed Black formatting issues across backend and test files, installed and configured pre-commit hooks for enhanced development workflow.

### Enhanced Business Logic and System Integration

- **Flexible Date Validation:** Removed restrictive past date validation to enable retrospective data entry and historical booking creation. Updated booking service to allow past dates while maintaining data integrity and comprehensive test coverage for past date scenarios.
- **Production Configuration:** Fixed default project path from `~/Github/CINERENTAL` to `~/Documents/GitHub/CINERENTAL` with updated DockerManager initialization and correct fallback paths. Enhanced project path selection dialog with proper defaults and consistent path handling across launcher components.
- **Docker Compatibility:** Enhanced PATH environment setup for macOS with Docker Desktop integration, added fallback methods (docker ps, HTTP health check) for container detection. Comprehensive logging for Docker detection and **BREAKING CHANGE:** Production apps require Docker in standard macOS locations.

### Technical Improvements & Bug Fixes (0.15.0-beta.2)

- Enhanced error handling with improved JSON parsing and subprocess management with UTF-8 encoding support
- Automatic status refresh after backup restore operations with timeout and error handling
- Fixed missing type annotations, unused imports, and standardized quote usage across codebase
- Updated .gitignore to exclude CLAUDE.md and .claude files from version control
- Enhanced backup system integration with DockerManager for consistent status checking
- Improved system reliability with comprehensive validation and monitoring capabilities

## [0.15.0-beta.1] - 2025-07-11

### Universal Cart System & Equipment Management Transformation

- **Universal Cart Foundation Infrastructure:** Implemented comprehensive cart-based equipment management system with UniversalCart class for item management and validation, CartStorage class with localStorage persistence and data migration, and CartUI class with Bootstrap-based responsive interface. Support for multiple cart configurations and types (add, return, transfer) with event-driven design and comprehensive JSDoc documentation.
- **Modular Architecture Transformation:** Refactored monolithic 1291-line file into 11 specialized modules following Single Responsibility Principle with 4476 lines across focused modules. Created new modular directory structure with core business logic (UniversalCart, CartStorage), UI components (CartTemplates, CartRenderer, CartDialogs), event handling (CartEventHandler), configuration (cart-configs), and integration modules (cart-integration).

### Scanner Integration & Direct Cart Addition

- **Enhanced Barcode Scanner Workflow:** Implemented direct equipment addition to cart upon scanning for both HID and camera scanners with automatic cart integration and smart fallback to search functionality. Streamlined scanning workflow eliminating search-only limitations with immediate cart addition instead of traditional search-only workflow.
- **Multi-Selection & Search Integration:** Added cart-integration.js with multi-selection and bulk operations, checkbox-based equipment selection in search results, and "Select All" functionality. Real-time cart controls with dynamic item count display and comprehensive validation with error handling (584 lines across 2 integration modules).

### Dual Rendering Modes & Project Integration

- **Embedded Mode Implementation:** Seamless integration with project view templates through inline cart container between equipment sections, table mode rendering matching project equipment layout, and daterangepicker integration for period inputs with validation. Automatic project context detection and data extraction with date range validation and formatting for booking creation.
- **Floating Mode & UI Enhancement:** Traditional overlay cart for equipment search pages with Bootstrap modal integration, outside click and Escape key handling, mobile-responsive progress indicators, and confirmation dialog integration with cart UI for seamless workflow integration.

### Batch Operations & API Integration

- **Batch Bookings API:** New `/api/v1/bookings/batch` POST endpoint for mass booking creation supporting up to 100 bookings per request with comprehensive validation. Transactional processing with automatic rollback on failures and graceful degradation for partial failures with detailed response including success/failure counts.
- **Smart Equipment Addition Logic:** Two-step booking creation process (create booking → add to project) with smart duplicate detection for equipment without serial numbers. Equipment with same ID and matching dates now increases quantity instead of creating duplicates, with automatic UI refresh after equipment addition and comprehensive error handling.

### Equipment Rental Status System

- **Backend Rental Status Implementation:** Added get_active_projects_for_equipment method to EquipmentRepository and get_equipment_list_with_rental_status method to EquipmentService. Implemented proper layered architecture with repository pattern using two-query approach for optimal performance with comprehensive error handling and validation.
- **Interactive Frontend Status Display:** Updated equipment list template with rental status column, JavaScript functions for rental status badge generation, and interactive popover for on-project status. Color-coded project timeline (gray=past, blue=current, black=future) with chronological sorting by start_date and proper accessibility attributes with keyboard navigation.

### Technical Improvements & Bug Fixes (0.15.0-beta.1)

- Fixed modal handling and focus management in equipment session management with proper Bootstrap modal instance reuse
- Corrected frontend scan module method calls from `addToSession` to `addEquipment` and exported `addToScanSession` function globally
- Enhanced date handling and logging in cart operations with detailed debug logging for item processing
- Optimized resource allocation in docker-compose configuration and set default client status in seed data
- Fixed project classification in rental status popovers with proper null date handling to prevent Unix epoch dates

## [0.14.0-beta.1] - 2025-06-19

### Pagination System Overhaul & API Fixes

- **FastAPI Pagination Fixes:** Resolved critical ValidationError issues in multiple paginated endpoints by replacing manual Page object creation with proper fastapi-pagination transformer patterns. Fixed HTTP 422/500 errors in `/projects/{project_id}/bookings/paginated` endpoint using paginate() function with lambda transformers.
- **Pagination System Standardization:** Removed problematic "show all" option from all pagination components across the application. Standardized page sizes to 20, 50, 100 items for consistent behavior and improved performance. Fixed pagination defaults conflict when "all" page size was persisted in localStorage.

### Equipment Booking History Pagination

- **New Equipment Pagination Feature:** Added comprehensive pagination to equipment booking history with dedicated `/equipment/{id}/bookings/paginated` API endpoint. Integrated universal Pagination class with synchronized top and bottom pagination controls, configurable page sizes, and localStorage persistence.
- **Enhanced Error Handling:** Implemented robust error handling for pagination initialization with try-catch blocks, user-friendly toast notifications, and graceful API failure management. Fixed page size consistency between UI display and actual loaded data.

### Architecture & Code Quality Improvements

- **Data Architecture Fixes:** Resolved non-existent method references in seed_data.py by replacing `get_overlapping_bookings` with proper `check_availability` following DDD principles. Added safe fallback values for enum status types (BookingStatus, PaymentStatus, ClientStatus, EquipmentStatus, ProjectStatus) to prevent AttributeError exceptions.
- **Frontend Stability:** Fixed null reference errors in equipment search setup with comprehensive DOM element validation. Resolved CSS `:has()` selector compatibility issues for older browsers by replacing with `closest()` method. Improved quantity UI handling and filter operations with proper error boundaries.

### Documentation & Development Experience

- **Comprehensive Documentation Updates:** Updated pagination documentation to reflect show_all_option removal and added comprehensive English code style guide translated from Russian. Enhanced pagination logging and debugging capabilities with detailed calculation information and consistent logging format.
- **GitHub Workflow Improvements:** Improved issue auto-closing logic in GitHub Actions with enhanced regex matching, existence validation, and proper error handling for 404 cases.

### Technical Improvements & Bug Fixes (0.14.0-beta.1)

- Fixed equipment count synchronization lag in project filters by passing total count from API responses
- Resolved pagination calculation errors when itemsPerPage is undefined with proper fallback mechanisms
- Improved JavaScript promise rejection handling in pagination initialization
- Enhanced enum handling throughout the application with defensive programming practices
- Cleaned up obsolete comments and references to removed "show all" functionality

## [0.13.0-beta.1] - 2025-06-14

### Project Search & Unified Filters

- **Backend Project Name Search:** Added case-insensitive search by project name using ILIKE in the repository layer. All project endpoints now support an optional query parameter for name filtering, following the equipment search pattern for consistency.
- **Frontend Real-Time Search:** Implemented responsive search input with 300ms debounce, loading spinner, and clear button. Search and filters are unified in a single row with optimized Bootstrap grid proportions. Accessibility features (ARIA labels, keyboard navigation) and Material Design principles applied for a consistent user experience.
- **Unified Filters Row:** Merged search and filters into a compact, responsive row. Integrated inline clear button, reduced filter widths, and ensured full compatibility with existing JavaScript and mobile devices.

### Bookings API Modernization & SQL-Level Pagination

- **Repository & Service Pagination:** Introduced efficient SQL OFFSET/LIMIT pagination in the booking repository and service layers, reducing memory usage from O(n) to O(page_size). All existing filtering parameters are preserved, and query/result separation enables fastapi-pagination integration.
- **API & Frontend Pagination:** Switched bookings API to `Page[BookingResponse]` format with full pagination metadata. Updated frontend to handle new response structure, including Bootstrap pagination UI, state management, and metadata display. All integration tests updated and passing (14/14 booking, 329/329 total).

### Modular ProjectService & Advanced Booking Filtering

- **Modular Architecture:** Refactored ProjectService into a modular facade with CRUD, query, booking, and formatter operations. Introduced `DateFilterType` enum for advanced booking filtering (ALL, DIFFERENT, MATCHING). API endpoints updated for modular service and enhanced filtering. Achieved 69% code reduction and improved maintainability with 100% backward compatibility.
- **Booking Data Reliability:** Optimized booking data loading and seeding to prevent duplicates. Improved logging, import paths, and field mapping. Cleaned up validators directory and optimized import structure.

### Universal Frontend Pagination & Equipment List Modernization

- **Universal Pagination System:** Added reusable JavaScript utility and Jinja2 macro for pagination with persistent page size (localStorage). Supported multiple synchronized paginations per page (dual/quadruple controls). Migrated equipment and projects lists to the universal system with unified CSS and markup consistency.
- **UI/UX Enhancements:** Unified table column classes, implemented Bootstrap grid-based widths, and ensured mobile responsiveness. Optimized logging system and translated documentation to English.

### Critical Bug Fixes & Quality Improvements

- Fixed card view accordion DOM destruction and added empty state feedback for search results.
- Improved barcode scanner error handling and promise management.
- Resolved search spinner persistence and redundant query updates.
- Fixed action button event listeners after pagination and reduced minimum booking duration to 1 hour.
- Removed excessive logging and legacy code for improved maintainability.

### Technical Improvements & Documentation (0.13.0-beta.1)

- **Comprehensive Documentation:** Added and translated documentation for the universal pagination system, logging, and live search functionality. Updated all code comments and examples to English for international consistency.
- **Test Coverage:** All booking and project tests updated for new pagination and search features, with 100% pass rate.

## [0.12.0-beta.1] - 2025-06-10

### Equipment Search Revolution

- **Unified Search Interface:** Eliminated dual-tab navigation between scanner and catalog modes, replacing with single universal search field for streamlined user experience
- **Automatic Scanner Lifecycle:** HID barcode scanner now auto-starts on modal open and stops on close, removing manual intervention requirements
- **Intelligent Search Logic:** Implemented barcode-first search with automatic fallback to catalog search for seamless equipment discovery
- **Real-Time Availability:** Added immediate availability checking for all search results with parallel API calls for optimal performance
- **Zero-Click Workflow:** Reduced user interaction from 2 clicks to 0 for equipment search with Enter key support for instant execution
- **Smart Pagination:** Hidden pagination when results ≤20 items, automatically shown for larger datasets
- **Enhanced Error Handling:** Added graceful fallback when daterangepicker unavailable, using today/tomorrow as default dates with comprehensive try-catch blocks

### Advanced Project Management System

- **Paginated API Infrastructure:** New `/projects/paginated` endpoint with full pagination support, proper joins, and backward compatibility with existing `/projects` endpoint
- **Service Layer Enhancement:** Added `get_projects_list_query()` method for building optimized paginated queries with `get_paginatable_query()` repository method
- **Intelligent Date Filtering:** Replaced exact date containment logic with interval overlap logic - projects now show when partially intersecting with filter periods
- **Status-Based Collapsible Sections:** Converted static project groups to independent collapsible sections (DRAFT, ACTIVE, COMPLETED, CANCELLED) using Bootstrap collapse
- **Color-Coded Visual Hierarchy:** Implemented color-coded headers (gray, green, blue, red) matching project statuses with chevron rotation animations
- **Smart Project Sorting:** Status priority ordering (DRAFT → ACTIVE → COMPLETED → CANCELLED) with chronological secondary sort by start date
- **Enhanced Navigation:** Added clickable client links in project details with Bootstrap styling, hover effects, and proper fallback handling
- **UI Optimization:** Compact card layout with optimized padding (0.5rem 0.75rem), reduced typography (0.95rem), and smaller status badges (0.8rem)

### Production-Ready Data Loading Infrastructure

- **ID Mapping System:** Comprehensive mapping infrastructure for clients, categories, equipment, projects, and bookings with foreign key constraint resolution
- **Hierarchical Category Loading:** Multi-pass dependency resolution for parent-child relationships with proper validation and error handling
- **Extended Data Support:** JSON file loading with automatic ID remapping for production datasets, enabling seamless migration from existing systems
- **Smart Docker Integration:** Automatic detection of extended vs basic data with fallback mechanisms in startup scripts
- **SQL Dump Processing:** Added `extract_from_sql_dump.sh` and `extract_extended_data.py` utilities for PostgreSQL dump extraction and JSON conversion
- **Zero Data Loss:** All valid records preserved with correct relationships, invalid references logged and gracefully skipped
- **Comprehensive Documentation:** Step-by-step workflow guides and troubleshooting documentation for data migration processes

### System Reliability & Performance

- **API Response Consistency:** PATCH endpoints now return complete data including bookings, preventing frontend equipment list clearing issues
- **Enhanced Error Handling:** Comprehensive validation with fallback protection for undefined/unknown statuses throughout the system
- **Performance Optimization:** Reduced console logging volume, parallel API calls, and optimized database queries for better performance
- **Type Safety Improvements:** Proper `Page[ProjectResponse]` return type annotations and enhanced type checking throughout pagination system
- **Backward Compatibility:** All existing API endpoints preserved with seamless migration paths for current integrations

### UI/UX Enhancements

- **Modern Collapsible Interface:** Bootstrap-based independent sections with smooth expand/collapse animations and proper ARIA attributes
- **Status Color Consistency:** Unified status badge colors across all project views and tables for visual consistency
- **Interactive Elements:** Smooth CSS transitions, hover effects, and focus management throughout the interface
- **Responsive Design:** Optimized spacing, typography, and layout for different screen sizes
- **Enhanced Loading States:** Project counters, loading indicators, and improved user feedback throughout client detail pages

### Technical Improvements & Bug Fixes (0.12.0-beta.1)

- **Client Name Display:** Fixed JavaScript code to use correct API field `client_name` instead of `project.client?.name`
- **Equipment List Clearing:** Resolved issue where equipment list disappeared after saving project notes by updating PATCH response models
- **Status Mapping:** Corrected status mapping to use `booking_status` instead of generic `status` field in client project history
- **Table Layout:** Removed unnecessary Actions columns from project tables and fixed colspan values for cleaner interface
- **Logging Optimization:** Replaced detailed JSON logging with concise console.debug() for better development experience

## [0.10.0-beta.1] - 2025-05-30

### Scanner Enhancements

- **Real-Time Session Search:** Implemented search functionality within scanner sessions with debouncing, multi-field filtering (name, category, serial, barcode), and search term highlighting
- **Enhanced Session Validation:** Added validation for session items and improved error handling in increment/decrement operations
- **Modular Architecture:** Extracted search functionality to dedicated `session-search.js` module with ES6+ patterns

### Equipment Management

- **Recursive Category Filtering:** Enhanced equipment filtering to automatically include all subcategories when filtering by parent categories
- **Category Service Enhancement:** Added `get_all_subcategory_ids()` method for complete hierarchy traversal with backward compatibility
- **Improved Error Handling:** Better validation for invalid category IDs with graceful fallbacks

### Testing & Development

- **Comprehensive Testing:** Added 9 unit tests with 100% coverage for category subcategory functionality using real database fixtures
- **Development Tools:** Added `dev` target to Makefile for quick environment setup with automated docker compose workflows
- **Documentation:** Created comprehensive module documentation and planned architecture for future scalability

## [0.9.0-beta.1] - 2025-01-26

### Equipment Management & Status System

- **Enhanced Equipment Status Management:** Removed RENTED status from manual selection in edit forms, keeping it as system-managed only. Added BROKEN and RETIRED status options for manual assignment while maintaining RENTED availability in filter options for viewing.
- **Flexible Status Transitions:** Completely removed equipment status transition restrictions, allowing any status changes between all equipment statuses including transitions from RETIRED back to service. This improves equipment lifecycle management flexibility and simplifies status management logic.
- **Equipment Status UI Consistency:** Updated status badge color mapping across all JavaScript modules to include BROKEN (danger) and RETIRED (secondary) statuses. Fixed MAINTENANCE status color from info to danger for visual consistency throughout the application.

### Equipment Booking & Duplication Fixes

- **Smart Equipment Addition Logic:** Fixed critical issue where equipment without serial numbers (cables, consumables) created duplicate entries instead of incrementing quantity when added to projects. Modified `addSelectedEquipmentToProject` function to check for existing bookings and update quantity via PATCH API.
- **Improved User Workflow:** Removed auto-close behavior from equipment addition interface to keep it open after adding items, allowing users to add multiple equipment pieces without repetitive modal opening.

### Soft Delete System Implementation

- **Comprehensive Soft Delete Architecture:** Implemented system-wide soft delete functionality by adding `SoftDeleteMixin` to `Booking` and `Project` models with `deleted_at` timestamps. Updated all repository methods to automatically exclude soft-deleted records using `deleted_at.is_(None)` checks.
- **Data Integrity & Recovery:** Modified services to use soft delete instead of physical deletion, preserving data for potential recovery while maintaining clean user interfaces. All related queries and services updated to respect soft delete status.

### HID Barcode Scanner Integration

- **Advanced Scanner Management:** Implemented comprehensive HID-keyboard barcode scanner support with automatic activation/deactivation based on tab switching between Scanner and Catalog views. Created specialized functions: `initializeHIDScanner()`, `startHIDScanner()`, and `stopHIDScanner()` in dedicated `scanner.js`.
- **Seamless User Experience:** Integrated scanner with existing `BarcodeScanner` class from `main.js` for consistent keypress event handling. Auto-starts scanner if Scanner tab is active on page load, providing immediate functionality without manual activation.
- **Clean Interface Design:** Removed misleading camera button with `id="toggleScannerBtn"` from scanner tab and expanded input field to full width, eliminating confusion about actual device connectivity detection.

### Technical Improvements & Bug Fixes (0.9.0-beta.1)

- **Project Management:** Fixed project deletion button functionality by correcting ID mismatch between JavaScript selector (`deleteProjectBtn`) and HTML element (`deleteProject`). Replaced browser `confirm()` with Bootstrap modal workflow for consistent UI experience.
- **Code Optimization:** Removed unused imports (Dict, Set) from typing module in equipment service after simplifying status transition logic. Cleaned up complex validation methods that are no longer needed.
- **Event Handling Enhancement:** Improved tab switching event listeners to properly manage scanner state transitions, ensuring scanner is only active when the appropriate interface tab is selected.

## [0.8.0-beta.1] - 2025-05-26

### UI & Equipment Management

- **Enhanced Project Equipment Table:** Added clickable equipment name links to detailed equipment pages and barcode icons before barcode text for improved visual hierarchy and navigation. Equipment names now serve as primary navigation points while barcodes remain informational only.
- **Robust Booking Object Handling:** Improved code resilience for different booking object structures with fallback to `equipment_id` when direct `equipment` object is unavailable, ensuring stable functionality across various data scenarios.

### Equipment Availability System

- **Smart Availability for Non-Serialized Equipment:** Implemented logic to skip availability checks for equipment without serial numbers, enabling unlimited concurrent bookings for consumables like cables, adapters, and other non-tracked items. This maintains existing availability validation for serialized equipment while allowing flexible handling of bulk rental items.

### Date Management & Bug Fixes

- **Fixed Date Display Inconsistency:** Resolved critical issue where equipment booking end dates appeared one day later than project end dates due to DateRangePicker's 23:59:59 time setting causing next-day display.
- **Standardized Date Validation:** Updated backend date validation logic from `start_date >= end_date` to `start_date > end_date` across all services (booking, equipment, project) and API endpoints to properly support same-day projects and bookings.
- **Frontend Date Normalization:** Implemented consistent date handling using `startOf('day')` for start dates (00:00:00) and `startOf('day').add(1, 'second')` for end dates (00:00:01) to ensure proper validation while avoiding display issues.

### Code Maintenance

- **Documentation Cleanup:** Removed obsolete and redundant project documentation files from `.cursor/ai-docs/` and `docs/` directories, including outdated architecture, business logic, code style, database schema, migrations, deployment guides, and API examples to reduce maintenance overhead and prevent confusion.

## [0.7.0-beta.2] - 2025-05-20

### UI & Event Handling

- **Modernized Event Handling:** Replaced all inline `onclick` JavaScript handlers across equipment management pages with a robust event delegation pattern using `data-*` attributes. This significantly improves UI reliability, maintainability, and handles special characters in data more effectively.
- **Centralized Logic:** Global event listeners are now centralized in `main.js`, with specialized handlers in `equipment-detail.js` and `equipment-list.js` for better code organization.

### Scanning System

- **Refined Scan Storage Logic:** `scan-storage.js` now returns specific string codes (`item_added`, `quantity_incremented`, `duplicate_serial_exists`) to provide clear feedback on equipment addition operations.
- **Improved Serialized Item Handling:** Prevents duplicate entries for equipment with identical serial numbers within the same scan session.
- **Accurate Quantity Tracking:** Enabled correct quantity incrementation for non-serialized equipment when scanned multiple times.
- **Enhanced User Feedback:** `scanner.js` updated to interpret new result codes from scan storage, improving feedback messages to the user during scanning.

### Dependencies & Build Process

- **Optimized Dependency Management:** The `Faker` library has been moved to development-specific dependencies.
- **Efficient Docker Builds:** `Dockerfile` updated to conditionally install `Faker` only for `dev` and `test` environments, reducing production Docker image size.
- **Configuration Cleanup:** `Faker` removed from the base dependencies list in `pyproject.toml`.

## [0.7.0-beta.1] - 2025-05-16

### Print System & Category Management

- **Dynamic Multi-Level Category Hierarchy for Print Forms:**
  - Implemented a flexible system to display nested categories in project print forms.
  - Categories can now be marked with `show_in_print_overview` to control their visibility in printed documents.
  - `EquipmentPrintItem` schema updated for dynamic category depth using `PrintableCategoryInfo`.
  - `CategoryService` enhanced with `get_print_hierarchy_and_sort_path` for determining sort order and displayable categories based on visibility flags.
  - `print/project.html` template revamped for dynamic rendering of category headers and consistent item indentation.
  - Sorting in print forms now prioritizes category hierarchy, then serial number.
  - Added database migration for the new `show_in_print_overview` column in `categories`.
- **UI for Category Print Visibility:**
  - Added "Show in print overview" checkbox in category management UI.
  - JavaScript updated to handle this new field for API requests.
- **Print Form Appearance:**
  - Improved CSS for category indentation and background color display in print.

### API & Data Handling

- **Booking Data Enrichment:**
  - `BookingInProject` Pydantic schema now includes `barcode` and `category_name`.
  - `ProjectService.get_project_bookings` updated to provide these fields directly in the API response, simplifying frontend data access.

### Frontend UI (Scanner & Project View)

- **Scanner Page Enhancements:**
  - Resolved `formatCurrency` JavaScript error.
  - Added a "Category" column to the scanned items table, with data populated from `item.category_name`.
- **Project View Page Improvements:**
  - Added "Category" and "Quantity" columns to the equipment table.
  - JavaScript logic in `project/equipment/ui.js` updated to:
    - Populate new category and quantity cells.
    - Consistently hide table headers.
    - Remove redundant quantity display `(xN)` from the equipment name.
    - Ensure quantity update buttons remain functional by adding `quantity` class to the new cell.

## [0.6.0-beta.2] - 2025-05-13

### Fixed (0.6.0-beta.2)

- **Project Cancellation Logic:** Ensured that bookings associated with a 'Cancelled' project are now correctly transitioned to 'Completed' and soft-deleted, mirroring the behavior for 'Completed' projects. (PR #63, PR #64)
- **Print View Sorting:** Changed equipment category sorting in the project print view from alphabetical by name to numerical by `category_id` for consistent ordering. (PR #65)

### Refactored (0.6.0-beta.2)

- **Scanner JavaScript Modularity:** Migrated `scan-storage.js` and its consumers (`equipment-list.js`, `scanner.js`) to use standard ES6 modules, improving code organization and resolving script loading issues. HTML templates updated to load scripts with `type="module"`. (PR #64)

## [0.6.0-beta.1] - 2025-05-09

### Added (0.6.0-beta.1)

- **Hierarchical Category Display:** Implemented tree-like display for categories in equipment list filter, add modal, and edit modal. (`feat: implement hierarchical category display in select dropdowns`)
- **Project Print Form Category Grouping:** Equipment items are now grouped by category in the project print form, improving readability. (`feat: group equipment by category in project print form`)
- **Scanner UI Table Layout:** Replaced list view with a table for scanned items in the scanner UI, including a quantity column. (`feat: improve scanner UI with table layout`)
- **Project UI Quantity Column:** Added a dedicated quantity column to the equipment table in the "New Project" view. (`feat: improve projects UI with separate quantity column`)
- **Shared UI Utilities:** Created `buildCategoryTree` and `renderCategoriesRecursive` in `ui-helpers.js`.

### Changed (0.6.0-beta.1)

- **Scanner Session Summary:** Session summaries now display total item count (units) and unique positions. (`feat: improve scanner UI with table layout`)
- **Project UI Equipment Display:** Removed quantity display from equipment names in the new project view, relying on the new dedicated column. (`feat: improve projects UI with separate quantity column`)

### Fixed (0.6.0-beta.1)

- **Script Loading (`type="module"`):** Ensured correct loading of JavaScript as ES6 modules in `projects/index.html`, `projects/new.html`, and `scanner.html`. (`fix: add type module to script tags in projects/index.html`, `refactor(scripts): update script loading to use ES6 modules`, `feat(scan-storage): integrate API module and update script loading`)

### Refactored (0.6.0-beta.1)

- **ES6 Module Migration:** Continued migrating frontend JavaScript files (`scan-storage.js`, `scanner.js`, `projects-new.js`, `projects-common.js`, etc.) to use ES6 modules. (`refactor(scripts): update script loading to use ES6 modules`, `feat(scan-storage): integrate API module and update script loading`, `fix: add type module to script tags in projects/index.html`)
- **Category UI Logic:** Centralized category tree building and rendering logic into `ui-helpers.js`. (`feat: implement hierarchical category display in select dropdowns`)
- **Scan Storage:** Integrated API module into `scan-storage.js`. (`feat(scan-storage): integrate API module and update script loading`)

## v0.6.0-alpha.1

### B2B Booking Model

- Removed all booking status transition restrictions to support flexible B2B workflows.
- Decoupled payment status from booking status changes, allowing post-rental payments.
- Renamed ambiguous "status" field to "booking_status" for better code clarity.
- Implemented consistent field naming across schemas, repositories, and API endpoints.
- Added cascade booking completion when projects are marked as completed.

### API Enhancements

- Added "active_only" query parameter to bookings API for filtering active bookings.
- Fixed quantity and serial number handling in project bookings API responses.
- Added proper equipment data retrieval in ProjectService for accurate display.
- Enhanced error logging and traceability throughout booking and project APIs.
- Updated backend category repository and services for better maintainability.

### Frontend Architecture

- Migrated all JavaScript files to ES6 module syntax for improved code organization.
- Created a dedicated utils directory for common helper modules (api.js, common.js).
- Updated all HTML templates to use module imports with type="module".
- Removed outdated inline scripts and non-modular code for cleaner templates.
- Implemented consistent event handling patterns across all components.

### UI/UX Improvements

- Added "Active Only" checkbox to bookings table for filtering active bookings.
- Added and reordered status/payment columns in booking tables for better visibility.
- Implemented stable equipment sorting in project view to prevent UI jumps after updates.
- Added confirmation dialogs for equipment quantity changes and removals with clear messages.
- Created new equipment management zone in project view for direct equipment addition.
- Added equipment searching and barcode scanning capabilities to project view.
- Implemented real-time equipment availability checking with date selection.

### Other Improvements (v0.6.0-alpha.1)

- Updated all tests to reflect the new B2B booking model and status transition logic.
- Commented out verbose booking creation logs in seed data for cleaner development.
- Improved documentation with typo fixes and clearer test command examples.
- Enhanced equipment quantity display logic for both serialized and non-serialized items.
- Refactored category management with modular architecture for better maintainability.

## v0.5.1-alpha.1

### Schemas & Data Layer

- **BookingWithDetails Schema**: Added optional `client_name` field for direct client name reference in booking details.
- Improved schema documentation for clarity and maintainability.

### Repository Logic

- Implemented robust extraction of client names from related objects in the booking repository.
- Standardized logger formatting using `{}` placeholders.
- Fixed type issues by separating model validation and field assignment.
- Enhanced error handling for client data processing.

### API Refactor

- Converted `_booking_to_response` function to async for improved scalability.
- Added database lookup for missing client names and implemented cascading fallback system.
- Updated all relevant API endpoints to use the new async logic.
- Improved logging with a standardized format.

### Frontend & UI

- Simplified bookings table by removing the ID column and action buttons.
- Improved client name display with better fallback text.
- Enhanced error handling in the projects UI.
- Added fallback to `sessionStorage` when `scanStorage` is unavailable.
- Fixed column count in empty state messages for better UI consistency.

### Templates & Scanning Tools

- Updated bookings list template to match the new table structure.
- Improved equipment list and projects templates for better error handling and display.
- Fixed error handling and session management in `scan-storage.js`.
- Enhanced `scanner.js` with improved error recovery.

### Other Improvements (v0.5.1-alpha.1)

- All changes tested and verified for compatibility with existing database instances.
- No database migration required for this update.
- No new dependencies introduced in this release.
- Updated frontend assets and improved asset management.

## v0.5.0-alpha.4

### Projects & UI

- Added toggle between table and card views for projects, with state persistence and instant filtering.
- Unified UI: consistent form control heights, square toggle buttons, improved Select2 and DateRangePicker styling, and updated project card/group header design.
- Refactored and improved client list controls and view toggling.

### Equipment

- Implemented server- and client-side pagination for equipment list with advanced filtering and improved performance.
- Updated frontend and backend to support paginated equipment API responses.

### Bookings & Clients

- Enhanced booking API: filtering by status, detailed booking schema, and improved client booking endpoints.
- Added bookings count to client data and improved client repository logic.

### Core & Frontend

- Refactored and modularized frontend JavaScript, improved error handling and notifications.
- Updated and added required frontend libraries and assets.
- Improved logging with Loguru.

### Documentation & Dependencies

- Added OpenAPI specification for frontend.
- Added `fastapi-pagination` to dependencies.

## v0.5.0-alpha.3

### UI & Select2 Integration

- **Client Search**: Integrated Select2 for the client dropdown on the project creation page, enabling fast and user-friendly client search
- **Unified Styles**: Added `select2-bootstrap-fix.css` to visually align Select2 dropdowns with the app's Bootstrap-based form controls
- **Base Template Update**: Updated `base.html` to use local Select2 assets and custom styles for consistent appearance

### Static Libraries & Asset Management

- **Local Static Assets**: Added local versions of `select2.min.js`, `select2.min.css`, `moment.min.js`, and `daterangepicker.min.js` for reliable frontend functionality
- **.gitignore Update**: Explicitly allowed tracking of `static/js/lib` to ensure required JS libraries are properly versioned

### Documentation & Repository Improvements

- **Implementation Plan Update**: Updated implementation plan documentation to reflect completed and partial tasks
- **Changelog Enhancement**: Expanded `CHANGELOG.md` with detailed descriptions of new features
- **Repository Hygiene**: Removed `implementation_plan.md` from the repository to comply with `.gitignore`

### Other Improvements (v0.5.0-alpha.3)

- **User Experience**: Enhanced client selection with searchable dropdowns that match the app's design
- **Reliability**: Critical frontend libraries now served locally for consistent behavior regardless of network conditions
- **Documentation**: Improved planning and changelog documentation for better project tracking
- **Testing**: All 247 tests pass successfully with 78% code coverage

## v0.5.0-alpha.2

### Equipment Management Improvements (v0.5.0-alpha.2)

- **New Feature**: Added "+" and "-" buttons for managing non-serialized equipment quantities
- **Improved Display**: Equipment categories now shown in the equipment list
- **Counter Enhancement**: Total equipment count now includes quantity information
- **UX Improvement**: Minus button changes to delete button when quantity is 1
- **Bug Fix**: Fixed quantity handling when creating projects from scanning sessions
- **Optimized Booking**: Improved logic for creating multiple bookings for items with quantity > 1
- **Interface Cleanup**: Removed redundant edit period button, using calendar picker exclusively
- **Safety Feature**: Added confirmation dialog when removing equipment
- **Better Feedback**: Added toast notifications for equipment removal

### Booking Conflict Management (v0.5.0-alpha.2)

- **Enhanced Conflict Display**: Added detailed conflict information section with affected projects
- **Single-day Bookings**: Added support for single-day equipment bookings
- **Improved Feedback**: Show clear conflict details with project names and dates
- **API Compatibility**: Fixed API compatibility issues for single-day booking availability checks

### Booking Quantity Management (v0.5.0-alpha.2)

- **Database Enhancement**: Added quantity field to Booking model and database table
- **API Support**: Updated booking endpoints to handle quantity parameter
- **Backend Logic**: Modified services to properly handle booking quantities
- **Improved UI**: Updated project view to display booking quantities
- **Dynamic Controls**: Added quantity increase/decrease buttons in project view
- **Server Synchronization**: Booking quantity changes now properly sync with server
- **UI Feedback**: Display updates dynamically reflect actual quantity from server
- **Non-Serial Equipment**: Quantity management restricted to non-serialized equipment
- **Project Creation**: Added quantity support when creating projects with multiple items
- **Backward Compatibility**: Default quantity of 1 for backward compatibility

### Scanner Interface Improvements (v0.5.0-alpha.2)

- **Bug Fix**: Fixed barcode scanning session handling and modal dialogs
- **Session Management**: Improved scanner session persistence across page navigations
- **Modal Accessibility**: Fixed issues with modal dialogs stacking and background interaction
- **Toast Notifications**: Enhanced toast notification system for scanner feedback
- **Error Handling**: Better error handling for scanner connectivity issues

### Print System Enhancements (v0.5.0-alpha.2)

- **Quantity Support**: Updated print forms to properly display equipment quantities
- **Cost Calculation**: Fixed liability amount calculation to consider equipment quantities
- **Currency Formatting**: Improved currency display to use whole numbers without decimal places
- **Form Layout**: Enhanced printable project form layout for better readability

### Other Improvements (v0.5.0-alpha.2)

- **Documentation**: Updated CHANGELOG.md with detailed feature descriptions
- **Type Checking**: Enhanced mypy configuration for FastAPI and migrations
- **Testing**: Improved test coverage with additional test cases for new features
- **Performance**: Optimized database queries for equipment with quantities
- **API Consistency**: Standardized API response formats for equipment operations
- **Form Layout**: Enhanced printable project form layout for better readability

## v0.5.0-alpha.1

### Equipment Management Improvements (v0.5.0-alpha.1)

- **New Feature**: Added "+" and "-" buttons for managing non-serialized equipment quantities
- **Improved Display**: Equipment categories now shown in the equipment list
- **Counter Enhancement**: Total equipment count now includes quantity information
- **UX Improvement**: Minus button changes to delete button when quantity is 1
- **Bug Fix**: Fixed quantity handling when creating projects from scanning sessions
- **Optimized Booking**: Improved logic for creating multiple bookings for items with quantity > 1
- **Interface Cleanup**: Removed redundant edit period button, using calendar picker exclusively
- **Safety Feature**: Added confirmation dialog when removing equipment
- **Better Feedback**: Added toast notifications for equipment removal

### Booking Conflict Management (v0.5.0-alpha.1)

- **Enhanced Conflict Display**: Added detailed conflict information section with affected projects
- **Single-day Bookings**: Added support for single-day equipment bookings
- **Improved Feedback**: Show clear conflict details with project names and dates
- **API Compatibility**: Fixed API compatibility issues for single-day booking availability checks

### Booking Quantity Management (v0.5.0-alpha.1)

- **Database Enhancement**: Added quantity field to Booking model and database table
- **API Support**: Updated booking endpoints to handle quantity parameter
- **Backend Logic**: Modified services to properly handle booking quantities
- **Improved UI**: Updated project view to display booking quantities
- **Dynamic Controls**: Added quantity increase/decrease buttons in project view
- **Server Synchronization**: Booking quantity changes now properly sync with server
- **UI Feedback**: Display updates dynamically reflect actual quantity from server
- **Non-Serial Equipment**: Quantity management restricted to non-serialized equipment
- **Project Creation**: Added quantity support when creating projects with multiple items
- **Backward Compatibility**: Default quantity of 1 for backward compatibility

### Scanner Interface Improvements (v0.5.0-alpha.1)

- **Bug Fix**: Fixed barcode scanning session handling and modal dialogs
- **Session Management**: Improved scanner session persistence across page navigations
- **Modal Accessibility**: Fixed issues with modal dialogs stacking and background interaction
- **Toast Notifications**: Enhanced toast notification system for scanner feedback
- **Error Handling**: Better error handling for scanner connectivity issues

### Print System Enhancements (v0.5.0-alpha.1)

- **Quantity Support**: Updated print forms to properly display equipment quantities
- **Cost Calculation**: Fixed liability amount calculation to consider equipment quantities
- **Currency Formatting**: Improved currency display to use whole numbers without decimal places
- **Form Layout**: Enhanced printable project form layout for better readability

### Other Improvements (v0.5.0-alpha.1)

- **Documentation**: Updated CHANGELOG.md with detailed feature descriptions
- **Type Checking**: Enhanced mypy configuration for FastAPI and migrations
- **Testing**: Improved test coverage with additional test cases for new features
- **Performance**: Optimized database queries for equipment with quantities
- **API Consistency**: Standardized API response formats for equipment operations
