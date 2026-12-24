# План рефакторинга бэкенда CINERENTAL

Статус: **шаг 0 выполнен; шаг 1 (A1) — `451daef1`; шаг 2 (A2) — `90940322`; шаг 3 (A3) — `e07f4c65`; шаг 4 (A4) — `1f491147`; шаг 5 (B2) — `1c8fdd72`; шаг 6 (B1) — `cb1c7253`; шаг 7 (B3) — `1b5c8c96`; шаг 8 (B4) — `6898806e`; шаг 9 — `d6cf2b10`; шаг 10 — `e104097c`**.
Основание: внешний аудит `CINERENTAL-backend-audit-90d7e97` (архив вне репозитория,
`/Users/anaskin/Downloads/temp/CINERENTAL-backend-audit-90d7e97.zip`), база аудита
`90d7e97f894963d1897f3e13cd874d39ebe9069f`.
Сверка с текущим кодом: `HEAD d70a97a6` / `7c273610`; по `backend/`, `tests/`, `docker/`,
`migrations/` отличий от базы аудита нет, кроме конфигурации подключения к БД и
служебных скриптов.

## Принципы (`/ub-mode`)

1. **First Make it Work** — сначала убрать подтверждённые частичные записи минимальными
   правками, без изменения бизнес-правил и без нового архитектурного слоя.
2. **Then Make it Right** — один владелец транзакции на сценарий: сервис или
   HTTP-обработчик коммитит/откатывает, репозиторий только читает/пишет и делает
   `flush`. Внутренние `commit`/`rollback` в репозиториях недопустимы в путях с
   `commit=False`.
3. **Then Follow Practice** — тест фиксирует наблюдаемое поведение и итоговое состояние
   БД, а не вызовы методов. Изменения идут отдельными проверяемыми пакетами и
   отдельными коммитами.

## Правила, которые нельзя менять без отдельного решения

- `ProjectStatus`, `BookingStatus`, `EquipmentStatus`, `PaymentStatus` проекта и
  `PaymentStatus` брони — разные состояния; не объединять контракты.
- `actual_return_date` — факт возврата, `deleted_at` — архивирование, `COMPLETED`
  брони не доказывает физический возврат.
- Приёмка: дата на уровне позиции, повтор не перезаписывает дату; откат приёмки
  проверяет доступность периода и `OVERDUE`; при конфликте пакет не сохраняется
  частично.
- Оборудование освобождается только если его не удерживает другая `ACTIVE` или
  `OVERDUE` бронь.
- Порядок блокировок «оборудование → бронь» и перечитывание брони после ожидания
  сохранять.
- Явную таблицу переходов документа (`_is_valid_status_transition`) сохранять.
- Не менять схему БД, публичный формат ответа и правила проката под видом чистки.

## Открытые решения владельца

1. Решение 2026-12-23: оставить текущее поведение — каскад при завершении или отмене
   проекта меняет `booking_status` на `COMPLETED` и архивирует брони, но не освобождает
   оборудование и не заполняет `actual_return_date`.
2. Решение 2026-12-22: запретить статусы в `PATCH /api/v1/bookings/{id}` — отдельная
   схема `BookingPatch` без `booking_status`/`payment_status`, `extra='forbid'` → `422`;
   статусы менять через `PUT` или `/status`, `/payment`.
   Факты: React отправляет `PUT` (`frontend-react/src/services/bookings.ts:112`),
   legacy-фронтенд в `PATCH` передаёт только `quantity`, `start_date`, `end_date`.
3. Решение 2026-12-22: сброс `parent_id` категории в `null` разрешён; различать
   «поле не передано» и «передано `null`» через `model_fields_set`/`exclude_unset`
   и sentinel; проверять всю цепочку предков.
4. Решение 2026-12-22: истёкшая скан-сессия скрывается из списков сразу по
   `expires_at`; время приводить к timezone-aware UTC; фоновая очистка продолжает
   soft-delete.
5. Решение 2026-12-22: планировщик очистки запускается только по явному флагу
   включения (например, `SCHEDULER_ENABLED=true`); по умолчанию при `WORKERS_COUNT > 1`
   не запускается.

## Задачи

### Шаг 0. Исходный протокол и карта состояний

- [x] На одноразовом PostgreSQL 14 (целевая версия compose) и отдельном Redis,
  `TZ=UTC`, выполнить `tests/unit` и `tests/integration`.
- [x] Зафиксировать SHA, версию PostgreSQL, применённую миграцию, команды, результат
  и известные сбои.
- [x] Проверить, что тестовый запуск направлен на временную БД: `tests/conftest.py`
  строит URL из `POSTGRES_DB`, а `create_test_database`/`engine` делают
  `drop_all/create_all`.
- [x] Составить таблицу переходов состояний: входная HTTP-точка, исходное состояние,
  условия, изменяемые строки, владелец коммита, результат повторного запроса.

Результаты шага 0: `docs/specs/backend-refactoring-step0-protocol.md`,
`docs/specs/backend-state-transition-table.md`.

Критерий: протокол и таблица состояний сохранены в репозитории; runtime-код не изменён.

### Шаг 1. A1 — атомарное завершение и отмена проекта

Точки входа:
- `backend/services/project/operations/crud_operations.py:303-349`
- `backend/repositories/booking.py:823-843`
- `backend/repositories/base.py:143-165`

- [x] Красные интеграционные тесты для `COMPLETED` и `CANCELLED`: при отказе на
  архивировании второй брони новой сессией проверить, что не изменились `status`
  проекта, `booking_status`, `deleted_at`, `actual_return_date` обеих броней.
- [x] Добавить `commit: bool = True` в `BaseRepository.soft_delete`; при
  `commit=False` только `flush`, без `commit` и без внутреннего `rollback`.
- [x] В каскаде вызывать `booking_repository.update(booking, commit=False)` и
  `booking_repository.soft_delete(booking.id, commit=False)`, оставить один `commit`
  в конце сценария и один `rollback` в `except`.
- [x] Проверить успешный сценарий: уже `COMPLETED`/`CANCELLED` брони не меняются,
  `actual_return_date` сохранён, все обработанные брони архивированы.

Фактически выполнен также guard `if commit: await self.session.rollback()` в
`BookingRepository.update` (решение гейта BMAD); `BaseRepository.update` не менялся
и оставлен на шаг 10. Отчёт A1: `_bmad-output/specs/backend-refactoring-a1/`.

### Шаг 2. A2 — атомарное удаление проекта

Точки входа:
- `backend/services/project/operations/crud_operations.py:370-409`
- `backend/repositories/project.py:258-274`
- `backend/repositories/base.py:143-165`

- [x] Отдельный красный тест: отказ на архивировании второй брони при `DELETE`
  проекта; ни проект, ни брони не меняются.
- [x] В цикле вызывать `soft_delete(..., commit=False)`; `ProjectRepository.delete`
  уже делает `flush`; один `commit` после удаления проекта.

Отчёт A2: `_bmad-output/specs/backend-refactoring-a2/`. Отдельный `flush` в
`delete_project` удалён как дублирующий; обе ветки `except` сохранены.

### Шаг 3. A3 — атомарное удаление отдельной брони

Точки входа:
- `backend/services/booking.py:492-518`
- `backend/repositories/base.py:114-128`
- `backend/services/equipment.py:622-728`

- [x] Красный тест: при отказе освобождения оборудования бронь не удалена, статус
  оборудования не изменён.
- [x] Добавить `commit: bool = True` в `BaseRepository.delete`; при `False` только
  `flush`.
- [x] В `BookingService.delete_booking`: удалить бронь с `commit=False`, вызвать
  `equipment_service.change_status(..., commit=False)`, один `commit` в конце;
  `rollback` на уровне сервиса.
- [x] Проверить правило последней `ACTIVE`/`OVERDUE` брони: другая активная бронь
  удерживает оборудование в `RENTED`.

Отчёт A3: `_bmad-output/specs/backend-refactoring-a3/`. Дополнительно в A3 добавлен
guard `if commit` для `rollback` в `BaseRepository.update` (путь `change_status(..., commit=False)`)
и убран дублирующий `rollback` из endpoint `DELETE /api/v1/bookings/{id}`; перед
удалением брони берётся блокировка строки оборудования `FOR UPDATE`.

### Шаг 4. A4 — атомарное обновление документа

Точки входа:
- `backend/api/v1/endpoints/documents.py:243-262`
- `backend/services/document.py:115-208`
- `backend/repositories/base.py:89-112`

- [x] Красный тест: `PUT` с новым `file_path` и запрещённым переходом
  `DRAFT → APPROVED` возвращает `400`, старый `file_path` и `DRAFT` сохраняются.
- [x] Проверять `_is_valid_status_transition` до записи любых полей; изменения
  `file_path`, `notes`, `status` выполнять в одной транзакции.

Отчёт A4: `_bmad-output/specs/backend-refactoring-a4/`. Владелец транзакции —
`DocumentService.update_document`; endpoint `PUT` вызывает его один раз; `DocumentUpdate`,
`change_status` и `POST /documents/{id}/status` не менялись.

### Шаг 5. B2 — ошибка длины поиска в каталоге

Точка входа: `backend/api/v1/endpoints/equipment.py:297-301,337-341`.

- [x] Не пропускать `HTTPException` через общий `except Exception`: проверять длину
  до `try` или добавить `except HTTPException: raise` перед общим обработчиком.
- [x] HTTP-тесты: запрос длиной 255 → `200`, длиной 256 → `400` (не `500`).

Отчёт B2: `_bmad-output/specs/backend-refactoring-b2/`. Исправлены оба пагинированных
endpoint каталога (`/paginated` и `/paginated-with-rental-status`), проверка длины
вынесена до `try`; проверка `available_from >= available_to` на `/paginated` оставлена
с прежним поведением (вне B2).

### Шаг 6. B1 — контракт `PATCH /api/v1/bookings/{id}`

Точки входа:
- `backend/api/v1/endpoints/bookings.py:378-446` (`PUT`)
- `backend/api/v1/endpoints/bookings.py:697-756` (`PATCH`)
- `backend/services/booking.py:221-232`
- `backend/schemas/booking.py:61-90`

- [x] Решение владельца: запретить статусы в `PATCH` (принято 2026-12-22).
- [x] Введена отдельная схема `BookingPatch` без `booking_status`/`payment_status`
  и без `project_id`, `extra='forbid'`; фактический ответ при лишнем поле — `400`
  с `detail` (`type=extra_forbidden`) из глобального `validation_exception_handler`;
  статусы меняются через `PUT` или маршруты `/status`, `/payment`.
- [x] Если статусы поддерживаются — не применимо (решение: запретить).

Отчёт B1: `_bmad-output/specs/backend-refactoring-b1/`. `BookingUpdate`, `PUT`,
`PATCH /status`, `PATCH /payment`, `BookingService.update_booking` не менялись;
пересечение дат в `PATCH` остаётся `500` (вне B1).

### Шаг 7. B3 — дерево категорий

Точки входа:
- `backend/api/v1/endpoints/categories.py:56-64`
- `backend/services/category.py:127-148,245-260,354-381`

- [x] Решение владельца: сброс `parent_id: null` разрешён (принято 2026-12-22).
- [x] Различать «поле не передано» и «передано `null`» через
  `model_fields_set`/`exclude_unset` и sentinel в сервисе.
- [x] Проверять всю цепочку предков перед сменой родителя; защитить рекурсивный
  обход подкатегорий множеством посещённых узлов.
- [x] Тесты в `tests/integration/test_categories.py`,
  `tests/unit/test_category_subcategories.py`.

Отчёт B3: `_bmad-output/specs/backend-refactoring-b3/`. Sentinel `PARENT_ID_UNSET`
применён только к `parent_id`; `get_all_subcategory_ids` переведён на итеративный
DFS с `visited`; SQL recursive CTE не менялись.

### Шаг 8. B4 — скан-сессии и планировщик

Точки входа:
- `backend/repositories/scan_session.py:27-96`
- `backend/services/scan_session.py`
- `backend/core/scheduler.py:42-67`
- `backend/main.py:50-65`
- `backend/models/scan_session.py`

- [x] Решение владельца: истёкшая сессия скрывается сразу (принято 2026-12-22).
- [x] Если сразу — добавить `expires_at > now` в `get_all_active` и `get_by_user`;
  время привести к timezone-aware UTC.
- [x] `clean_expired` выполнять в одной транзакции; повторный вызов возвращает `0`.
- [x] Заменить `IntervalTrigger(days=1)` на `CronTrigger(hour=0)`; создавать
  сессию/репозиторий на каждый запуск и закрывать в `finally`.
- [x] Решить вопрос нескольких worker-процессов (флаг включения или межпроцессная
  блокировка): `SCHEDULER_ENABLED`, default `False` (решение 2026-12-22).

Отчёт B4: `_bmad-output/specs/backend-refactoring-b4/`. Проброс `SCHEDULER_ENABLED`
в `docker-compose*.yml`/env-примеры не входил в frozen-границы B4 и остаётся
эксплуатационной задачей (шаг 9).

### Шаг 9. Эксплуатация (отдельный пакет)

Точки входа:
- `docker/start.sh`
- `backend/api/v1/endpoints/health.py:18-24`

- [x] Включить `set -euo pipefail` или проверять код возврата
  `alembic upgrade head`; завершать запуск при ошибке миграции.
- [x] Проверить health на соответствие ожидаемой ревизии схемы; сначала зафиксировать
  текущий контракт health.
- [x] Репетиция на одноразовом окружении: неуспешная миграция не поднимает приложение.

Отчёт шага 9: `_bmad-output/specs/backend-refactoring-step9/`. `GET /api/v1/health`
сохранён; добавлен `GET /api/v1/health/ready` (200/503 schema_mismatch/schema_unavailable);
`docker/start.sh` получил `set -euo pipefail` и fail-fast миграций; `SCHEDULER_ENABLED`
проброшен в `docker-compose.yml`, `.env.example`, `.env.prod-example`; в prod
`docker-compose.prod.yml` не изменён — значение берётся из `.env.production`.

### Шаг 10. Системная граница транзакций и локальная чистка

- [x] Зафиксировать правило: репозитории не вызывают `commit`/`rollback`, это делает
  граница сценария.
- [x] По мере правок переводить затронутые методы на `commit=False`/`flush`; удалять
  дублирующие коммиты в `endpoints/*.py`, `services/project/operations/*.py` и
  репозиториях по одному сценарию за раз.
- [x] Не объединять `check_availability`, статус оборудования и rental-status
  каталога без матрицы сценариев.
- [x] Не унифицировать блокировку клиента и удаление без фиксации статусов брони,
  которые их запрещают.
- [x] Локальная чистка сложности и дублей — только в изменённых функциях после
  стабилизации поведения; массовых переименований и нового слоя не вводить.

Отчёт шага 10: `_bmad-output/specs/backend-refactoring-step10/`. Правило и матрица
исключений: `AGENTS.md`, `docs/architecture/transaction-boundaries.md`; на единую
транзакцию переведены `POST /bookings/`, `PATCH /bookings/{id}`, `/status`, `/payment`.
Открытое решение владельца №1 (невозвращённое оборудование) остаётся открытым и в
шаг 10 не входило.

## Порядок приёмки

- Один сценарий на изменение; поведение до работ записано и помечено, меняется ли
  оно намеренно.
- Для дефекта: тест красный на исходной базе по ожидаемой причине, зелёный после
  фикса. Для рефакторинга: значимые тесты зелёные до и после.
- Конкурентные сценарии проверять независимыми сессиями PostgreSQL и повторным
  чтением, а не только HTTP-ответом.
- Не смешивать закрытие проекта, удаление проекта, удаление брони, документ и
  контрактные правки в одном коммите.
- Перед первым пакетом: протокол на изолированной БД → шаг 1 (A1).

## Журнал выполнения

| Дата | Что сделано | Результат | Коммит |
| --- | --- | --- | --- |
| 2026-12-18 | Изучен аудит и сверен с кодом `d70a97a6` | Составлен план; код не менялся | — |
| 2026-12-18 | Шаг 0: прогон на одноразовых PostgreSQL 14.25 / Redis 6.2.24 (`TZ=UTC`) на `HEAD 87b21dc7`; миграция `a2d73ec15b94` на отдельной БД; проверка `tests/conftest.py`; таблица переходов состояний | `tests/unit`: 179 passed; `tests/integration`: 244 passed, 1 skipped; сбоев нет; runtime-код не менялся; созданы протокол и таблица состояний в `docs/specs/` | — |
| 2026-12-21 | Шаг 1 (A1): BMAD-спека и build, атомарное завершение/отмена проекта, четыре слоя ревью | Коммит `451daef1`; `BaseRepository.soft_delete(commit=False)`, guard `rollback` в `BookingRepository.update`, каскад `update_project` с одним `commit`/`rollback`; 24 новых теста; `tests/unit`: 189 passed; `tests/integration`: 258 passed, 1 skipped; сбоев нет | `451daef1` |
| 2026-12-22 | Шаг 2 (A2): BMAD-спека и build, атомарное удаление проекта, четыре слоя ревью | Коммит `90940322`; `delete_project` вызывает `soft_delete(..., commit=False)` в цикле, удалён дублирующий `flush`, один `commit` и `rollback` в обеих ветках `except`; 3 новых теста; `tests/unit`: 189 passed; `tests/integration`: 261 passed, 1 skipped; сбоев нет | `90940322` |
| 2026-12-22 | Шаг 3 (A3): BMAD-спека и build, атомарное удаление отдельной брони, четыре слоя ревью | Коммит `e07f4c65`; `BaseRepository.delete(commit=False)`, guard `rollback` в `BaseRepository.update`, `BookingService.delete_booking` с одним `commit`/`rollback`, блокировка оборудования `FOR UPDATE`, убран `rollback` из endpoint; 18 новых тестов; `tests/unit`: 197 passed; `tests/integration`: 271 passed, 1 skipped; сбоев нет | `e07f4c65` |
| 2026-12-22 | Шаг 4 (A4): BMAD-спека и build, атомарное обновление документа, четыре слоя ревью | Коммит `1f491147`; `DocumentService.update_document` проверяет переход до записи, обновляет `file_path`/`notes`/`status` с `repository.update(commit=False)` и одним `commit`/`rollback`; endpoint `PUT` вызывает сервис один раз; 57 новых тестов; `tests/unit`: 248 passed; `tests/integration`: 277 passed, 1 skipped; сбоев нет | `1f491147` |
| 2026-12-22 | Шаг 5 (B2): BMAD-спека и build, ошибка длины поиска в каталоге, четыре слоя ревью | Коммит `1c8fdd72`; проверка длины `query` вынесена до `try` в `/equipment/paginated` и `/equipment/paginated-with-rental-status`; 15 новых HTTP-кейсов; на исходном коде 2 failed/11 passed (500 вместо 400); `tests/unit`: 248 passed; `tests/integration`: 292 passed, 1 skipped; сбоев нет | `1c8fdd72` |
| 2026-12-22 | Шаг 6 (B1): BMAD-спека и build, контракт `PATCH /bookings/{id}`, четыре слоя ревью | Коммит `cb1c7253`; `BookingPatch` с `extra='forbid'` без статусов и `project_id`; лишние поля → `400 extra_forbidden`; 19 новых тестов; до фикса 3 failed (500 вместо 400); `tests/unit`: 254 passed; `tests/integration`: 305 passed, 1 skipped; сбоев нет | `cb1c7253` |
| 2026-12-22 | Шаг 7 (B3): BMAD-спека и build, дерево категорий, четыре слоя ревью | Коммит `1b5c8c96`; `PARENT_ID_UNSET` и проверка всей цепочки предков, `get_all_subcategory_ids` с `visited`; 38 новых тестов; до фикса 11 failed/31 passed; `tests/unit`: 268 passed; `tests/integration`: 329 passed, 1 skipped; сбоев нет | `1b5c8c96` |
| 2026-12-22 | Шаг 8 (B4): BMAD-спека и build, скан-сессии и планировщик, четыре слоя ревью | Коммит `6898806e`; фильтр `expires_at > now` в списках, `expires_at <= now` и UTC-нормализация в `get_expired`, транзакционный `clean_expired`, `CronTrigger(hour=0)` с `session_factory` и закрытием сессии, `SCHEDULER_ENABLED` default `False`; 62 новых теста; до фикса 18 failed/27 passed; `tests/unit`: 284 passed; `tests/integration`: 338 passed, 1 skipped; сбоев нет | `6898806e` |
| 2026-12-22 | Шаг 9: BMAD-спека и build, эксплуатация (fail-fast миграций, `/health/ready`, репетиция, `SCHEDULER_ENABLED`), четыре слоя ревью | Коммит `d6cf2b10`; `set -euo pipefail`, отдельный `/health/ready`, проброс `SCHEDULER_ENABLED` в dev compose и env-примеры; репетиция CAP-4 зелёная; 8 новых тестов; до фикса 6 failed; `tests/unit`: 284 passed; `tests/integration`: 346 passed, 1 skipped; сбоев нет | `d6cf2b10` |
| 2026-12-22 | Шаг 10: BMAD-спека и build, правило границы транзакций и единая транзакция мутаций броней, четыре слоя ревью | Коммит `e104097c`; `BaseRepository.create(commit=False)`, четыре endpoint броней с одним `commit`/`rollback`; обновлены `AGENTS.md` и `docs/architecture/transaction-boundaries.md`; 22 новых теста; до фикса unit 4 failed / integration 6 failed; `tests/unit`: 293 passed; `tests/integration`: 359 passed, 1 skipped; сбоев нет | `e104097c` |
