# Шаг 0. Исходный протокол и проверка тестовой БД

Дата выполнения: 2026-12-18.
Основание: `docs/specs/backend-refactoring-plan.md`, шаг 0.
Статус: шаг 0 выполнен; runtime-код не изменялся. Изменены только документы
`docs/specs/` (этот протокол, `backend-state-transition-table.md`,
`backend-refactoring-plan.md`).

## 1. Зафиксированный код

- Ветка: `refactoring`
- SHA: `87b21dc74a78d6e937bed47b7ae33e87f7122991`
- `git status --short` до создания документов шага 0: пусто.
- База внешнего аудита по плану: `90d7e97f894963d1897f3e13cd874d39ebe9069f`.
  План был сверен с `d70a97a6` / `7c273610`; протокол ниже снят на фактическом
  `HEAD 87b21dc74a78d6e937bed47b7ae33e87f7122991`.

## 2. Окружение запуска

| Компонент | Версия / параметры |
| --- | --- |
| Docker / Compose | Docker 29.10.2, Docker Compose v5.8.1 |
| PostgreSQL | 14.25 (`postgres:14-alpine`), одноразовый контейнер `crew-step0-pg`, `TZ=UTC`, `timezone=UTC`, данные в tmpfs `/var/lib/postgresql/data` |
| Redis | 6.2.24 (`redis:6-alpine`), отдельный контейнер `crew-step0-redis`, `TZ=UTC`, `--save "" --appendonly no` |
| Сеть | отдельная bridge-сеть `crew-step0-net` (алиасы `db`, `redis`) |
| Раннер тестов | образ `act-rental-test-test:latest` id `sha256:39062f6538d61d2d9942626b3fd0c760cc379a12b8b3b10855fa2479080dd966` |
| Python | 3.12.16 |
| pytest / pytest-asyncio | 9.2.0 / 1.5.0 |
| FastAPI / SQLAlchemy / asyncpg / pydantic | 0.141.1 / 2.1.1 / 0.31.0 / 2.14.4 |
| Переменные БД и Redis | `POSTGRES_SERVER=db`, `POSTGRES_PORT=5432`, `POSTGRES_USER=postgres`, `POSTGRES_PASSWORD=postgres`, `POSTGRES_DB=act_rental_test`, `REDIS_HOST=redis`, `REDIS_PORT=6379`, `REDIS_PASSWORD=`, `ENVIRONMENT=testing`, `SECRET_KEY=test-secret-key`, `TZ=UTC` |
| `TESTING` | не задавалась (специально, чтобы `create_test_database` создала одноразовую БД) |

Рабочий каталог запуска: `/Users/anaskin/orca/workspaces/CINERENTAL/main`.

## 3. Выполненные команды

### 3.1. Одноразовые PostgreSQL 14 и Redis

```bash
docker network create crew-step0-net
docker run -d --name crew-step0-pg --network crew-step0-net \
  --network-alias db --tmpfs /var/lib/postgresql/data \
  -e POSTGRES_USER=postgres -e POSTGRES_PASSWORD=postgres \
  -e POSTGRES_DB=postgres -e TZ=UTC \
  postgres:14-alpine -c timezone=UTC
docker run -d --name crew-step0-redis --network crew-step0-net \
  --network-alias redis -e TZ=UTC \
  redis:6-alpine redis-server --save "" --appendonly no
```

Проверка PostgreSQL: `SELECT version()` → `PostgreSQL 14.25`;
`SHOW timezone` → `UTC`.

### 3.2. `tests/unit`

```bash
docker run --name crew-step0-unit --network crew-step0-net \
  -v "$PWD/backend:/app/backend:ro" \
  -v "$PWD/tests:/app/tests:ro" \
  -v "$PWD/migrations:/app/migrations:ro" \
  -v "$PWD/docker:/app/docker:ro" \
  -v "$PWD/frontend:/app/frontend:ro" \
  -v "$PWD/alembic.ini:/app/alembic.ini:ro" \
  -v "$PWD/pyproject.toml:/app/pyproject.toml:ro" \
  -e POSTGRES_SERVER=db -e POSTGRES_PORT=5432 \
  -e POSTGRES_USER=postgres -e POSTGRES_PASSWORD=postgres \
  -e POSTGRES_DB=act_rental_test \
  -e REDIS_HOST=redis -e REDIS_PORT=6379 -e REDIS_PASSWORD= \
  -e ENVIRONMENT=testing -e SECRET_KEY=test-secret-key -e TZ=UTC \
  act-rental-test-test:latest python -m pytest tests/unit -q
```

### 3.3. `tests/integration`

Та же команда с заменой имени контейнера на `crew-step0-integration` и
аргумента `tests/integration -q`.

### 3.4. Миграции Alembic (отдельная одноразовая БД)

```bash
docker exec crew-step0-pg psql -U postgres \
  -c "CREATE DATABASE act_rental_migration_check"
docker run --name crew-step0-migrate --network crew-step0-net \
  -v "$PWD/backend:/app/backend:ro" \
  -v "$PWD/migrations:/app/migrations:ro" \
  -v "$PWD/alembic.ini:/app/alembic.ini:ro" \
  -v "$PWD/pyproject.toml:/app/pyproject.toml:ro" \
  -e POSTGRES_SERVER=db -e POSTGRES_PORT=5432 \
  -e POSTGRES_USER=postgres -e POSTGRES_PASSWORD=postgres \
  -e POSTGRES_DB=act_rental_migration_check \
  -e ENVIRONMENT=testing -e SECRET_KEY=test-secret-key -e TZ=UTC \
  act-rental-test-test:latest sh -c 'alembic upgrade head && alembic current'
```

### 3.5. Проверка БД после запуска

```bash
docker exec crew-step0-pg psql -U postgres -tAc \
  "select datname from pg_database order by 1"
docker exec crew-step0-pg psql -U postgres -d act_rental_test -tAc \
  "select count(*) from information_schema.tables where table_schema='public'"
docker exec crew-step0-pg psql -U postgres -d postgres -tAc \
  "select count(*) from information_schema.tables where table_schema='public'"
docker exec crew-step0-pg psql -U postgres -d act_rental_migration_check -tAc \
  "select version_num from alembic_version"
```

## 4. Результаты

| Запуск | Команда pytest | Результат | Длительность | Код выхода |
| --- | --- | --- | --- | --- |
| Unit | `tests/unit -q` | 179 passed | 16.25 с | 0 |
| Integration | `tests/integration -q` | 244 passed, 1 skipped | 38.83 с | 0 |
| Миграции | `alembic upgrade head && alembic current` | `a2d73ec15b94 (head)` | — | 0 |

- Единственный пропуск: `tests/integration/test_warehouse_return_browser.py::test_warehouse_return_and_issue`
  — условие `WAREHOUSE_BROWSER_TEST == '1'` не выполнено (`tests/integration/test_warehouse_return_browser.py:39-42`).
- Известные сбои: отсутствуют (0 failed, 0 errors).
- Тесты создают схему через `Base.metadata.drop_all/create_all`
  (`tests/conftest.py:243-245`), а не через Alembic. Поэтому Alembic-миграция
  проверена отдельно на `act_rental_migration_check`.
- Применённая цепочка миграций: `30ff09a53c19` → `ce486ea5be90` →
  `00b8019900d4` → `2a58625a591b` → `f21be8dd14dc` → `43401ae3c3c4` →
  `ca195814c916` → `fa64e7c900f3` → `8a7f2b1c9d4e` → `b9c3e4f2a6d8` →
  `c4f1a7d92e60` → `a2d73ec15b94`; `alembic_version.version_num = a2d73ec15b94`.

## 5. Проверка направления тестового запуска на временную БД

Факты по коду `tests/conftest.py`:

1. `TEST_DATABASE_URL` собирается из `POSTGRES_USER/PASSWORD/SERVER/PORT/DB`
   (`tests/conftest.py:185-192`), то есть имя целевой БД берётся из
   `POSTGRES_DB`.
2. `create_test_database` (`tests/conftest.py:195-230`):
   - при `TESTING=1` сразу выходит (`return`, строки 206-207);
   - иначе подключается к служебной БД `postgres` (строки 209-215) и выполняет
     `DROP DATABASE IF EXISTS act_rental_test` / `CREATE DATABASE act_rental_test`
     (строки 218-226). Имя `act_rental_test` захардкожено и не равно
     `POSTGRES_DB`.
3. `engine` (`tests/conftest.py:233-252`) создаёт движок на `TEST_DATABASE_URL`
   и выполняет `Base.metadata.drop_all` и `Base.metadata.create_all`.
4. `cleanup_test_data` (`tests/conftest.py:374-420`) после каждого теста делает
   `TRUNCATE TABLE ... CASCADE` только для `documents`, `bookings`, `equipment`,
   `categories`, `clients`, `users`.

Проверка этим запуском:

- Заданы `POSTGRES_DB=act_rental_test` и `TESTING` не задана. Поэтому
  `create_test_database` пересоздала `act_rental_test` на одноразовом
  PostgreSQL, а `engine` выполнил `drop_all/create_all` именно в
  `act_rental_test`.
- После unit- и integration-прогонов список БД: `act_rental_test`, `postgres`,
  `template0`, `template1`; в `act_rental_test` таблиц в `public` — 0 (схема
  удалена `drop_all` в teardown `engine`), в `postgres` таблиц в `public` — 0.
- Вывод: при указанной конфигурации тесты работали с временной
  `act_rental_test`, а не с dev-БД `act-rental`.

Риск, который следует учитывать при следующих запусках (не исправлялся на
шаге 0): если `TESTING != 1`, а `POSTGRES_DB != act_rental_test` (например,
`POSTGRES_DB=act-rental` по умолчанию), то `create_test_database` пересоздаст
`act_rental_test`, но `engine` подключится к `POSTGRES_DB` и выполнит
`drop_all/create_all` в ней. В `docker-compose.test.yml` (`TESTING=1`,
`POSTGRES_DB=postgres`, tmpfs-контейнер `test_db`) это безопасно только потому,
 что БД контейнера одноразовая.

Наблюдение по изоляции тестов (не исправлялось на шаге 0): `cleanup_test_data`
не очищает таблицы `projects`, `scan_sessions`, `global_barcode_sequence`,
поэтому тесты могут оставлять строки в этих таблицах до teardown сессии; на
результат прогона это не повлияло.
