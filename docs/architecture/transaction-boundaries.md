# Transaction Boundaries

## Rule

Repositories do not call `commit` or `rollback`. They read, write, and
`flush` (plus `refresh` where needed).

The scenario boundary — a service method or an HTTP handler — owns the
transaction:

- exactly one `commit` on a successful scenario;
- `rollback` when the scenario fails.

Methods used inside a composite scenario accept `commit: bool = True`. With
`commit=False` they perform only `flush` (and `refresh`), never `commit` or an
internal `rollback`; exceptions propagate and the caller owns the transaction.
The boundary then commits all changes once, or rolls them back together.

New and changed code paths must follow this rule. Existing code that still
commits inside a repository or service is an explicit exception/debt listed
below and is not migrated as part of this change.

## Booking mutations (step 10)

`POST /api/v1/bookings/`, `PATCH /api/v1/bookings/{id}`,
`PATCH /api/v1/bookings/{id}/status`, and
`PATCH /api/v1/bookings/{id}/payment` are owned by their endpoint handlers:

- services are called with `commit=False`;
- `BaseRepository.create(..., commit=False)` and
  `BookingService.create_booking(..., commit=False)` only flush/refresh;
- the endpoint builds the response before committing, then executes a single
  `await db.commit()` on success; error branches that can follow a write
  (status/payment `NotFoundError`/`StateError` and unexpected exceptions)
  execute `await db.rollback()` before raising;
- `POST /bookings/` `AvailabilityError`/`ValidationError` fire before any write
  and keep the existing response without an explicit rollback (the
  request-scoped `get_db` session is closed afterwards).

`PATCH /api/v1/bookings/{id}/status` updates the booking and the equipment
status in the same transaction, so a failed booking update cannot leave a
committed equipment status change.

## Transaction owners and explicit exceptions

Verified against
`_bmad-output/specs/backend-refactoring-step10/transaction-boundary-inventory.md`
at baseline `4cb98fb3`.

| Owner / entry point | File:lines | Current behavior | Status |
| --- | --- | --- | --- |
| Scenario endpoints for booking mutations | `backend/api/v1/endpoints/bookings.py` (`create_booking`, `update_booking_status`, `update_payment_status`, `patch_booking`) | One boundary `commit`; `rollback` in error branches; services called with `commit=False` | Follows the rule |
| Booking service transaction entry points | `backend/services/booking.py` (`create_booking`, `update_booking`, `change_status`, `change_payment_status`) | Accept `commit`; pass `commit=False` through to repositories/equipment service; default `commit=True` for direct callers | Follows the rule |
| `BaseRepository.create` | `backend/repositories/base.py:67-97` | `commit: bool = True`; `False` = `flush`/`refresh` only, no `commit`/`rollback` | Compatibility default `commit=True` (see exception 1) |
| `BaseRepository.update` | `backend/repositories/base.py:99-129` | `commit: bool = True`; `False` = `flush`/`refresh` only, no `commit`/`rollback` | Compatibility default `commit=True` (see exception 1) |
| `BaseRepository.delete` | `backend/repositories/base.py:131-158` | `commit: bool = True`; `False` = `flush` only; no internal `rollback` in either mode | Compatibility default `commit=True` (see exception 1) |
| `BaseRepository.soft_delete` | `backend/repositories/base.py:173-205` | `commit: bool = True`; `False` = `flush`/`refresh` only, no `commit`/`rollback` | Compatibility default `commit=True` (see exception 1) |
| `BookingRepository.update` | `backend/repositories/booking.py:823-846` | `commit: bool = True`; `False` = `flush`/`refresh` only, no `commit`/`rollback` | Compatibility default `commit=True` (see exception 1) |
| `GlobalBarcodeSequenceRepository.increment_sequence` | `backend/repositories/global_barcode.py:42-73` (commit at line 64) | Commits the sequence inside the repository | Explicit exception (Q2-A) |
| `ScanSessionRepository.clean_expired` | `backend/repositories/scan_session.py:104-127` (commit at line 122) | One `commit` and `rollback` inside the repository | Explicit exception (decision B4, Q2-A) |
| `EquipmentService.regenerate_barcode` | `backend/services/equipment.py:572-605` (direct commit at line 599) | Sequence commit plus a direct `session.commit()` | Explicit exception (Q2-A) |
| `POST /api/v1/bookings/batch` (`create_bookings_batch`) | `backend/api/v1/endpoints/bookings.py:766-909` | Per-item commits through `BaseRepository.create`; partial success is intended | Explicit exception / non-goal (Q2-A) |
| `POST /projects/` with bookings (`create_project_with_bookings`) | `backend/services/project/operations/booking_operations.py:180-390` | Project and each successful booking commit separately; partial success is intended | Explicit exception / non-goal (Q2-A) |

`BaseRepository.delete` performs no internal `rollback` even with
`commit=True`; on exception it propagates to the caller in either mode.

### Explicit exceptions (Q2-A)

1. `BaseRepository.create/update/delete/soft_delete` and
   `BookingRepository.update` keep the default `commit=True`. Simple CRUD
   services (clients, categories, equipment, documents, scan sessions, some
   booking/service callers) rely on it. Do not change the default outcome in
   step 10; composite flows must pass `commit=False`.
2. `GlobalBarcodeSequenceRepository.increment_sequence`
   (`backend/repositories/global_barcode.py:64`) commits the barcode sequence
   itself; `BarcodeService.generate_barcode` and `EquipmentService` callers are
   unchanged.
3. `ScanSessionRepository.clean_expired`
   (`backend/repositories/scan_session.py:122-124`) owns its transaction by
   decision B4 and is tested directly.
4. `EquipmentService.regenerate_barcode`
   (`backend/services/equipment.py:599`) keeps its direct commit.
5. `POST /api/v1/bookings/batch` and `POST /projects/` with bookings keep
   per-item commits and partial success; changing them requires a separate
   decision about partial success.

## Already compliant paths (not changed)

- `PUT /api/v1/bookings/{id}` and `DELETE /api/v1/bookings/{id}`: one
  transaction owner (endpoint / `BookingService.delete_booking`).
- `ProjectRepository.create/update_project/delete`: `flush` only; the service
  boundary commits (`services/project/operations/*.py`).
- `PUT/PATCH/DELETE /projects/{id}` and `PATCH /projects/{id}/payment-status`:
  one boundary commit.
- `DocumentService.update_document`: `repository.update(..., commit=False)`
  and one `session.commit()`/`rollback`.
