# Plan: Universal Cached Category Sort-Path Service

## Context

Equipment lists need a **stable, hierarchy-aware order** in multiple places:

- **Print** (`backend/web/routes/projects.py:246-258`) already sorts equipment by `sort_path` (category ancestry, root→leaf IDs) → serial number → name. It computes `sort_path` per item via `CategoryService.get_print_hierarchy_and_sort_path` → `CategoryRepository.get_category_path_from_root` (a **recursive CTE per item**).
- **Project detail page** (React) currently has **no backend order** — `Project.bookings` is loaded via `selectinload` with no `order_by` (`backend/repositories/project.py:86`), so PostgreSQL returns rows unordered and the list re-shuffles after every `UPDATE`. A frontend `useMemo` sort by `category_name` was added as a stopgap (`ProjectDetailsPage.tsx`), which only approximates the print order.

Goal: make ordering a **single, cached, reusable service** so print, the project page, and future consumers share one source of truth, computed without per-request recursive CTEs.

> **Review status:** reviewed by backend/Redis, architecture, database, and caching specialists. No blocking disagreement; all approved the approach with the fixes folded in below. Two structural corrections from review materially changed the plan: (a) there is **no single booking-assembly point** — the helper must be applied at **two** convergence points; (b) the **paginated bookings endpoint cannot use `sort_path`** and is explicitly out of scope.

---

## Design

### Principle: sort on the backend, at the (two) convergence points

Sorting is a backend concern; the frontend renders as-received. **There is no single assembly point** (review corrected the earlier "sort once" framing). The booking list is built by three distinct paths — apply the helper accordingly:

| Path | Builder | Endpoints | Action |
|---|---|---|---|
| **DICT builder** | `formatters/formatters_operations.py` (`get_project_as_dict` → `get_project_bookings`, ~l.70-167) | `GET /projects/{id}` (→ `get_project_as_dict`), `PATCH /projects/{id}`, `GET /projects/{id}/bookings` | **apply helper** |
| **ORM `from_attributes`** | `crud_operations.get_project` → `ProjectWithBookings.model_validate` | `POST/DELETE /projects/{id}/bookings/{bid}`, print JSON `/print` | **apply helper** |
| **Flat SQL paginated** | `query_operations.py` (~l.190), `Page[ProjectBookingResponse]` | `GET /projects/{id}/bookings` (paginated, l.668) | **out of scope** (see note) |

**The React `ProjectDetailsPage` consumes `GET /projects/{id}` via `projectsService.getById` (confirmed: `services/projects.ts:35`, `ProjectDetailsPage.tsx:75`)** → the DICT builder path. So applying the helper there makes the page's "render as-received" goal work.

**Paginated endpoint — out of scope (documented inconsistency):** `get_project_bookings_paginated` orders in SQL (`Equipment.name, Booking.id`, `query_operations.py:240`) and is consumed via `paginate()`. `sort_path` is category-ancestry IDs, **not a SQL column**, so an in-memory sort after pagination would only reorder the current page and break global order. The React project page does **not** use this endpoint. It keeps its current name-order; the divergence from the `sort_path` order elsewhere is accepted. (A future SQL sort-key column / closure table could close it — not now.)

### Components

**1. Batch path builder (repository)**
`CategoryRepository.get_all_category_paths() -> dict[int, list[int]]`
- One `SELECT id, parent_id FROM categories WHERE deleted_at IS NULL`, build a `parent_id` map in Python, compute each category's root→leaf ID path by walking up. Categories are a small dimension table (tens–hundreds) — one cheap query, no recursive CTE.
- **Cycle guard (required):** `categories.parent_id` is a self-FK with no DB-level cycle prevention (`models/category.py:40-43`). Walk with a `visited: set[int]` (or depth cap); on a revisit, break, treat the partial chain as the path, and `logger.warning` the cycle. A single corrupt row must not hang the whole-table build.
- **Soft-delete parity:** the `WHERE deleted_at IS NULL` filter is load-bearing — it makes deleted ancestors genuinely absent from the map, so the walk truncates at the first live ancestor, **exactly matching** `get_category_path_from_root` (which filters `deleted_at IS NULL` on both base and recursive parts, `repositories/category.py:215,229`). Filter in the query, not after.
- Returns `{category_id: [root_id, ..., category_id]}`.

**2. Cache helpers (core) — non-optional**
This is the **first Redis consumer in the codebase** (`get_redis` is currently called nowhere outside `cache.py`). So we establish the caching contract properly rather than inlining: add small JSON helpers to `backend/core/cache.py` (or a `backend/core/cache_helpers.py`):
```python
async def cache_get_json(key: str) -> Optional[Any]: ...
async def cache_set_json(key: str, value: Any, ttl: int) -> None: ...
async def cache_delete(key: str) -> None: ...
```
Each swallows failures gracefully (see fallback contract below) so callers stay clean.

**3. Cached sort-path map (service)**
`CategoryService.get_sort_path_map() -> dict[int, list[int]]`
- Redis key `category:sort_path_map:v1` (versioned, so a future value-shape change can't feed stale-shaped JSON to new code).
- Redis runs with `decode_responses=True` (`core/cache.py:28`) → store/read JSON strings; JSON object keys are strings → **cast keys back to `int`** on read.
- On hit → return parsed map. On miss → compute via repository, best-effort `SET` with TTL, return.
- **Fallback contract (BLOCKER-level correctness):** the catch must cover **all three** failure modes:
  ```python
  except (RuntimeError, RedisError, ValueError) as e:
      logger.warning(f"sort_path_map cache unavailable, computing from DB: {e}")
      # compute from DB, return uncached
  ```
  - `RuntimeError` — `get_redis()` when Redis not initialized (`cache.py:52-53`).
  - `RedisError` — covers `redis.exceptions.ConnectionError` too (it is a subclass), so a single `RedisError` is the canonical catch; do **not** rely on the bare-name `ConnectionError` (import-shadowing trap, `cache.py:7`).
  - `ValueError` — `json.JSONDecodeError` (a `ValueError` subclass) from a corrupted/legacy cached value. **Without this, corrupted cache → 500, defeating the fallback.**
- Log Redis unavailability via loguru (don't fail silently — this is the first cache, outages must be visible).

**4. Cache invalidation (service)**
In `CategoryService.create_category` (l.44), `update_category` (l.88), `delete_category` (l.175): **after** the repository call (which commits internally — `base.py:83/105/158`, verified post-commit), best-effort `cache_delete('category:sort_path_map:v1')`, logging failures:
```python
except (RuntimeError, RedisError) as e:
    logger.warning(f"Failed to invalidate sort_path_map: {e}")
```
Only `parent_id`/create/delete affect ordering, but invalidating on every category mutation is simplest and cheap.

**5. TTL is a mandatory self-healing backstop (~1h)**
TTL is **not** optional. It is the only recovery path when: (a) a best-effort `DELETE` fails (Redis blip mid category-move), or (b) a category is mutated **outside** `CategoryService` (seed scripts, migrations, manual SQL) — neither invalidates. Since recompute is one cheap SELECT, use a short TTL (~1h) to bound worst-case stale ordering tightly at negligible cost. (Ordering is cosmetic, not data integrity — a short stale window is acceptable.)

**6. Shared sort helper**
New `backend/services/category/sorting.py` (or neutral `backend/services/sorting.py`) — **not** under `services/project/`: the helper is category-driven and used by both the print web route and the project service, so it must not force a `web → project` dependency (keep `web → category`, `project → category`). Pure, no I/O:
```python
T = TypeVar('T')

def sort_display_items(
    items: list[T],
    sort_path_map: dict[int, list[int]],
    *,
    get_category_id: Callable[[T], Optional[int]],
    get_serial: Callable[[T], Optional[str]],
    get_name: Callable[[T], str],
) -> list[T]: ...
```
- **Replicate print's exact 3 sequential stable sorts** (verified identical at `web/routes/projects.py:246-258`) — NOT a single composite key (the `reverse=True` on the serial sort cannot be reproduced by one key while keeping `sort_path` ascending):
  1. by `get_name(x).lower()` (asc)
  2. by serial key, `reverse=True`: empty → `(1, ' ')`, else → `(0, serial.lower())` → no-serial first, then serials descending
  3. by `sort_path_map.get(get_category_id(x), [])` (asc) — primary key (applied last, stable)
- **Serial parity:** `get_serial` must treat **both `None` and `''`** as empty (print does `... or ''` then keys `''`→`(1,' ')`). Test this.
- Type the callables (the codebase enforces strict hints / mypy).

**7. Per-shape accessors (apply step)**
The three booking shapes need different accessor closures (review corrected the earlier wrong claim that the dict has top-level `category_id`):
- **DICT builder:** `category_id` is **nested** in `equipment_data` (`formatters_operations.py:103`, `booking_dict['equipment']['category_id']`), and `equipment` is `{}` when equipment is None → accessor: `item.get('equipment', {}).get('category_id')`. Top-level `booking_dict` has only `category_name`.
- **ORM `Booking`:** `booking.equipment.category_id` (eager-loaded via `selectinload(...Equipment.category)`, `repositories/project.py:86-88` — no N+1).
- **Flat SQL Row:** `row.category_id` (selected as `Category.id.label('category_id')`, `query_operations.py:191`).

**8. Migrate print**
`backend/web/routes/projects.py` — source `sort_path` from the cached map (`get_sort_path_map()`) and order via `sort_display_items` instead of per-item `get_category_path_from_root`. **Keep** the per-item `printable_categories` computation (renders category-separator header rows, template `frontend/templates/print/project.html:63-83`). **Divergence guard:** `sort_path` (now cached) and `printable_categories` (live) derive from the same ancestry but via different code; lock parity with a test (incl. soft-deleted ancestors) so a row never sorts into a group whose header disagrees. (Batching `printable_categories` is a later optimization — print's per-item CTE for headers remains, so print's CTE cost is *reduced for ordering*, not fully eliminated.)

**9. Frontend simplification**
`frontend-react/.../ProjectDetailsPage.tsx` — remove the stopgap `useMemo` `sortedBookings` (and the `useMemo` import if now unused); render `project.bookings` as received (backend now orders the `GET /{id}` payload). Cascade/`bookingsService.update` logic untouched.

---

## Affected files

| File | Change |
|---|---|
| `backend/repositories/category.py` | + `get_all_category_paths()` (batch, one SELECT, **cycle guard**, `deleted_at IS NULL`) |
| `backend/core/cache.py` (or `cache_helpers.py`) | + non-optional JSON get/set/delete helpers (first cache consumer → establish contract) |
| `backend/services/category.py` | + `get_sort_path_map()` (cached, fallback catches `RuntimeError`/`RedisError`/`ValueError`, logs); invalidate in `create/update/delete_category` |
| `backend/services/category/sorting.py` (**new**, neutral location) | shared `sort_display_items` (typed callables; 3 stable sorts; None/'' serial parity) |
| `backend/services/project/operations/crud_operations.py` | apply helper to ORM `ProjectWithBookings.bookings` (add/remove booking, print JSON) |
| `backend/services/project/formatters/formatters_operations.py` | apply helper to dict booking lists (accessor: nested `equipment.category_id`) |
| `backend/web/routes/projects.py` | print: `sort_path` from cached map + shared helper; keep `printable_categories` |
| `frontend-react/src/features/projects/pages/ProjectDetailsPage.tsx` | remove stopgap `useMemo` sort; render as-received |
| tests | Redis mock + `redis_unavailable` fixtures (none exist — first consumer); cache hit/miss/invalidation; cycle/soft-delete/orphan path fixtures; sort parity vs print; ordering stability |

Out of scope: `get_project_bookings_paginated` (`query_operations.py`) — keeps SQL name-order.

---

## Risks & mitigations

| Risk | Severity | Mitigation |
|---|---|---|
| Corrupted cached JSON → 500 (bypasses fallback) | **was BLOCKER** | Catch `ValueError` (covers `json.JSONDecodeError`) alongside `RuntimeError`/`RedisError` |
| "Single assembly point" assumption | **was BLOCKER** | False — apply helper at **two** convergence points (dict builder + ORM list); table above |
| Paginated bookings can't use `sort_path` | **was BLOCKER** | Out of scope; React page doesn't use it; documented name-order divergence |
| `parent_id` cycle hangs whole-table walk | MAJOR | `visited` set / depth cap + `logger.warning` |
| First Redis consumer — no test infra | MAJOR | Add Redis mock + `redis_unavailable` fixtures; helpers non-optional |
| `sort_path`(cached) vs `printable_categories`(live) divergence | MAJOR | Same ancestry source; parity test incl. soft-deleted ancestors |
| Redis unavailable | medium | Graceful fallback to DB, uncached, logged; never fail the request |
| Multi-worker coherence | low | Prod default is **1 worker** (`docker/start.sh:39`, `WORKERS_COUNT:-1`) but app scales to N; Redis is shared, `DELETE` reaches all; **no** per-process in-memory cache |
| Invalidation miss (best-effort DELETE fails, or non-service mutation) | low | ~1h TTL backstop; ordering is cosmetic |
| Cache stampede on cold start / post-invalidation | low | Acceptable, no lock: recompute is one cheap SELECT, `SET` is idempotent (same value) |
| Stale window | low | Bounded by TTL on invalidation failure (not "zero" — read-recompute-set race exists; self-healing via TTL) |
| Tests asserting response shape/order | low | Update fixtures |

**Perf framing (corrected):** *Print* today runs **N recursive CTEs** per render (one per item for ordering) → after: **1 cached map fetch** + in-memory sort = real CTE elimination for ordering. *Project GET* today runs **zero** CTEs and doesn't sort at all → after: **+1 Redis GET + in-memory dict lookups** = a tiny *added* cost justified by **correctness** (stable order), not a saving. Net across both is positive on the already-present Redis infra.

---

## Verification

### Backend
1. `get_all_category_paths()` returns correct root→leaf paths for nested categories; equals per-item `get_category_path_from_root` for live categories. Fixtures: (a) soft-deleted leaf → `[]`, (b) soft-deleted mid-tree ancestor → path truncates at first live ancestor (same as CTE), (c) `parent_id` self-cycle / A→B→A → no hang, partial path + warning.
2. `get_sort_path_map()` returns same map on hit and miss; second call served from Redis (spy: no DB hit).
3. Category `create`/`update parent_id`/`delete` deletes the Redis key; next call recomputes.
4. **Redis down** (`redis_unavailable` fixture) → `get_sort_path_map()` returns a correct map from DB, no exception, warning logged.
5. **Corrupted cache** (`SET` key to `"garbage"`) → `get_sort_path_map()` falls back to DB, no 500.
6. Project GET (`ProjectWithBookings` via dict builder) returns bookings ordered identically to print for the same project (golden: equipment-ID order).
7. Project GET order is **stable** across a booking date `UPDATE` (no reshuffle).
8. Print output order unchanged vs current (snapshot regression).
9. `POST/DELETE /projects/{id}/bookings/{bid}` (ORM path) also return ordered bookings.
10. Serial parity: items with `None` vs `''` serial order identically; no-serial-first then descending matches print.

### Frontend
11. Project page renders bookings grouped by category, stable; matches print order.
12. Changing a booking's dates does not reorder the list.
13. Stopgap `useMemo` sort removed; render relies on backend order.

---

## Scope note

Backend refactor (beyond the earlier frontend-only cascade work), justified because ordering is needed in **many places** and is currently duplicated (print) / approximated (page stopgap). Outcome: one cached service + one sort helper; print and the project `GET /{id}` page converge on it; the frontend stopgap is removed. The paginated bookings endpoint stays on SQL name-order (out of scope).
