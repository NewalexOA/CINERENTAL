# Plan: Cascading Booking Date Updates on Project Date Change

## Context

When editing a project's dates in the React frontend, bookings are NOT updated — only the project itself is patched. The legacy frontend has cascading logic: if project dates change, all bookings whose dates match the OLD project dates get updated to the NEW dates. Bookings with individual (custom) dates are skipped with a warning. This behavior needs to be ported to the React frontend.

## Decision: literal frontend port, no backend changes

This is a **port of existing legacy behavior to reach feature parity**, so we port it literally and keep it entirely on the frontend:

- **Scope:** Replicate the legacy approach in React — after patching the project, loop over matching bookings and update each via the **existing** single-booking call `bookingsService.update` (which issues `PUT /bookings/{id}`, `services/bookings.ts:104-107`). Sending only `{start_date, end_date}` is a partial update already relied on by `handleDateUpdate`, so it is parity, not new behavior. **Zero backend changes.**
- **Not building a batch endpoint.** A generic `PATCH /bookings/batch` would only replace N requests with 1, while adding new backend surface (ownership checks, per-item rollback, route ordering, error-leak hardening). No current feature needs a generic batch primitive — YAGNI.

### Why the literal port is the low-risk choice

The literal port reuses the battle-tested `bookingsService.update` (`PUT /bookings/{id}`) path and runs each update as an **independent HTTP request with its own DB session**. Consequences:

- **No dirty-state contamination.** A failed update can't leak ORM state into another update — separate requests, separate sessions.
- **No new ownership check / no HTTP-500 risk.** We update only bookings we already hold from `project.bookings`; the existing endpoint needs no project scoping (consistent with current behavior).
- **Semantically identical to legacy** on the things that matter: two-phase (project → bookings), non-atomic, partial success, per-booking availability check on the backend.

The one tradeoff is **N sequential requests** for N matching bookings — exactly what legacy does today, so it is parity, not a regression.

## How legacy does it (reference)

`frontend/static/js/project/project-form.js`:
- `handleEditSubmit`-equivalent (lines 388-428): PATCH the project, then if old≠new dates, `GET /projects/{id}` for fresh bookings and call `updateEquipmentBookingDates(...)`, then re-GET and refresh UI.
- `updateEquipmentBookingDates` (lines 451-523): loop bookings; match old project dates with `moment().isSame(bookingDate, 'minute')`; for each match `await api.patch('/bookings/{id}', {start_date, end_date})`; non-matches → skipped ("Индивидуальные даты"); per-item errors → skipped ("Ошибка обновления").
- `showBookingUpdateResults` (lines 530-564): three toasts — success / warning (some custom) / info (all custom).

We mirror this exactly, using React/TanStack idioms.

---

## Frontend changes

### Files to Modify

1. **`frontend-react/src/features/projects/pages/ProjectDetailsPage.tsx`** — cascading logic (the only file)

No service changes needed: `bookingsService.update(id, data)` already exists (`services/bookings.ts:104`).

### Implementation order (steps are interdependent — land together)

- **Step 1 + Step 5 together:** removing `isSameDay` from the import (Step 1) breaks line 345-346 until Step 5 migrates it. Apply both in the same change or you get an `isSameDay is not defined` error.
- **Step 3 is mandatory, not optional:** once `updateProjectMutation` loses its `onSuccess`/`onError`, the inline handlers on `handleSaveNotes` and the status `Select` MUST be added in the same change. A bare `.mutate()` with no error handler anywhere becomes an unhandled promise rejection in TanStack Query. The two callers (notes, status) are the only ones that use `.mutate()` directly.
- **Step 6 needs BOTH edits:** the Cancel-button `disabled` AND the `onOpenChange` guard. Together they cover all four close paths (Cancel button, the Radix `X` close, Esc, overlay-click — the latter three all route through `onOpenChange`).

### Step 1: Update imports (line 35)

```diff
-import { format, isSameDay, parseISO } from 'date-fns';
+import { format, isSameMinute, isValid, parseISO } from 'date-fns';
```

**Why `isSameMinute` and not legacy `isSameDay`:** both `project.*_date` and `booking.*_date` come from the same backend serialization, and inherited bookings copy the project string verbatim (`handleAddEquipment`, lines 166-167), so precision matches and minute boundaries align across timezones. `isSameMinute` is strictly *safer* — `isSameDay` would clobber a booking given a genuinely custom *time* on the same day; `isSameMinute` correctly treats it as custom and skips it. This also matches legacy's `moment().isSame(..., 'minute')`.

### Step 2: Add `isSubmitting` state (after line 61)

```typescript
const [isSubmitting, setIsSubmitting] = useState(false);
```

Not redundant with `updateProjectMutation.isPending`: `isPending` covers only the project PUT; the cascade loop calls `bookingsService.update` directly (not a mutation), so `isPending` would flip false during the loop and re-enable the button mid-operation. `isSubmitting` spans both phases.

### Step 3: Strip side effects from `updateProjectMutation` (lines 99-110)

`handleEditSubmit` must orchestrate the cascade *after* the project update resolves, so the mutation can no longer toast/close/invalidate on its own. Move those into each caller:

```typescript
const updateProjectMutation = useMutation({
  mutationFn: (data: Partial<ProjectCreate>) =>
    projectsService.update(projectId, { id: projectId, ...data }),
});
```

`handleSaveNotes` (line 196-198):

```typescript
const handleSaveNotes = () => {
  updateProjectMutation.mutate({ notes }, {
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['project', projectId] });
      toast.success('Заметки сохранены');
    },
    onError: () => toast.error('Ошибка сохранения заметок'),
  });
};
```

Status Select (line 253-254):

```typescript
onValueChange={(val) => updateProjectMutation.mutate(
  { status: val as ProjectStatus },
  {
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['project', projectId] });
      toast.success('Статус обновлен');
    },
    onError: () => toast.error('Ошибка обновления статуса'),
  }
)}
```

### Step 4: Replace `handleEditSubmit` (lines 200-209)

The cascade matches against the OLD `project.bookings` snapshot (a closure const from this render — `mutateAsync` cannot mutate it mid-function, so the match against OLD dates is reliable). Updates run **sequentially** (mirrors legacy; sequential avoids amplifying the same-equipment mid-loop conflict that parallel writes would worsen).

```typescript
const handleEditSubmit = async (e: React.FormEvent) => {
  e.preventDefault();
  if (!project || isSubmitting) return;

  setIsSubmitting(true);

  // Validate dates
  const parsedOldStart = parseISO(project.start_date);
  const parsedOldEnd = parseISO(project.end_date);
  const parsedNewStart = parseISO(editForm.start_date);
  const parsedNewEnd = parseISO(editForm.end_date);

  if (!isValid(parsedOldStart) || !isValid(parsedOldEnd) ||
      !isValid(parsedNewStart) || !isValid(parsedNewEnd)) {
    toast.error('Некорректный формат даты');
    setIsSubmitting(false);
    return;
  }

  const datesChanged =
    !isSameMinute(parsedNewStart, parsedOldStart) ||
    !isSameMinute(parsedNewEnd, parsedOldEnd);

  try {
    // 1. Update project
    await updateProjectMutation.mutateAsync({
      name: editForm.name,
      // Guard against Number('') === 0 wiping client_id if the field is empty
      client_id: editForm.client_id ? Number(editForm.client_id) : project.client_id,
      start_date: editForm.start_date,
      end_date: editForm.end_date,
      description: editForm.description,
    });

    // 2. Cascade booking dates if project dates changed
    if (datesChanged && project.bookings?.length) {
      const matching = project.bookings.filter(b =>
        isSameMinute(parseISO(b.start_date), parsedOldStart) &&
        isSameMinute(parseISO(b.end_date), parsedOldEnd)
      );
      const customDatesCount = project.bookings.length - matching.length;

      let updatedCount = 0;
      let failedCount = 0;

      // Sequential loop — one PUT /bookings/{id} per matching booking
      for (const b of matching) {
        try {
          await bookingsService.update(b.id, {
            start_date: editForm.start_date,
            end_date: editForm.end_date,
          });
          updatedCount += 1;
        } catch (err) {
          failedCount += 1;
          console.error(`Failed to cascade booking ${b.id}:`, err);
        }
      }

      // Results (mirrors legacy showBookingUpdateResults)
      if (failedCount > 0) {
        // Reconciliation: some dates may have diverged — surface it loudly
        toast.error(
          `Не удалось обновить ${failedCount} позиций — даты могут быть рассинхронизированы`
        );
      }
      if (updatedCount > 0 && customDatesCount === 0 && failedCount === 0) {
        toast.success(`Обновлены даты для ${updatedCount} позиций`);
      } else if (updatedCount > 0 && customDatesCount > 0 && failedCount === 0) {
        toast.warning(
          `Обновлено: ${updatedCount}. Индивидуальные даты: ${customDatesCount}`
        );
      } else if (updatedCount === 0 && customDatesCount > 0 && failedCount === 0) {
        toast.info(`${customDatesCount} позиций имеют индивидуальные даты`);
      }
    } else {
      toast.success('Проект обновлен');
    }

    // Always refresh from server so the UI reflects true post-update state
    queryClient.invalidateQueries({ queryKey: ['project', projectId] });
    setIsEditProjectOpen(false);
  } catch (err) {
    // Project update failed — keep dialog open, form preserved
    toast.error('Ошибка при обновлении проекта');
    console.error(err);
  } finally {
    setIsSubmitting(false);
  }
};
```

**Conscious product decision:** a cascade failure (after the project already updated) closes the dialog, refetches, and shows an error toast — it does not block editing. Only a *project-update* failure keeps the dialog open with the form preserved.

**Optional (closer to legacy):** legacy re-fetches `GET /projects/{id}` before matching, so it matches against fresh DB rows rather than the in-memory snapshot. The snapshot is reliable here (closure const), so this is not required; add a refetch only if bookings are expected to change between page load and edit.

**Date-string invariant:** the project and every cascaded booking must receive the **identical** date string (`editForm.start_date` / `editForm.end_date`). The cascade sends the same `editForm.*` strings to both, so they stay aligned for the next edit. Do not send `parsedNewStart.toISOString()` to one and the raw string to the other — that mismatch would break the next `isSameMinute` match if formats differed.

**Timezone caveat (verify manually):** the `DateTimeRangePicker` emits dates via `.toISOString()` (UTC `…Z`), while the project string from the backend may carry a `+offset`. `isSameMinute` matching survives this (parses to absolute instants, truncates to minute). But confirm the picker renders the entered minute back correctly when fed a UTC string — i.e. no local↔UTC display shift across an offset/DST boundary. Covered by Verification step 12.

### Step 5: Align `isDifferentDates` indicator (lines 344-346)

```diff
-                  !isSameDay(parseISO(booking.start_date), parseISO(project.start_date)) ||
-                  !isSameDay(parseISO(booking.end_date), parseISO(project.end_date));
+                  !isSameMinute(parseISO(booking.start_date), parseISO(project.start_date)) ||
+                  !isSameMinute(parseISO(booking.end_date), parseISO(project.end_date));
```

### Step 6: Disable submit + cancel + dialog-close during save

Submit button (line ~475):

```diff
-<Button type="submit">Сохранить</Button>
+<Button type="submit" disabled={isSubmitting}>
+  {isSubmitting ? 'Сохранение...' : 'Сохранить'}
+</Button>
```

Cancel button (line 474) → add `disabled={isSubmitting}`.

Dialog (line 414) → gate close while submitting:

```diff
-<Dialog open={isEditProjectOpen} onOpenChange={setIsEditProjectOpen}>
+<Dialog open={isEditProjectOpen} onOpenChange={(o) => { if (!isSubmitting) setIsEditProjectOpen(o); }}>
```

---

## What is NOT changing

- `NewProjectPage.tsx` — creation flow already works correctly
- `handleDateUpdate` / `updateBookingMutation` — individual booking date changes work fine and provide the exact `bookingsService.update` call the cascade reuses
- `handleAddEquipment` — correctly inherits project dates
- Backend — **no changes at all**
- Pre-existing project PUT partial-update semantics and `Number('') === 0` for empty `client_id` (out of scope)

## Design Decisions

1. **Literal port, frontend-only** — reaches parity with zero backend risk; reuses `bookingsService.update` (`PUT /bookings/{id}`). A generic batch primitive is YAGNI until a real consumer exists.
2. **Sequential updates, not parallel** — matches legacy; sequential avoids amplifying the same-equipment mid-loop conflict and DB contention.
3. **Per-request isolation** — each update is its own request/session, so a failure never contaminates another update.
4. **Availability checked per booking on the backend** — each `PUT /bookings/{id}` runs the existing `check_availability`; a conflicting booking simply fails and is reported, not auto-resolved.
5. **Match by `isSameMinute`** — safer than legacy `isSameDay`, equivalent to legacy `moment().isSame('minute')`.
6. **Reconciliation on any failure** — `failedCount > 0` triggers a loud "dates may be out of sync" toast + refetch, since this is the silent-divergence case.

## Known limitations (accepted for parity)

- **N sequential HTTP requests** for N matching bookings — same as legacy; acceptable for the project sizes in this domain.
- **Cross-call incoherent-state window** — project updates first; if the page/network dies before the loop finishes, project is on new dates while some bookings remain on old dates. Mitigated by the reconciliation toast + refetch. This is identical to legacy behavior.
- **Same-equipment mid-loop conflict** — moving two bookings of the same equipment into overlapping new dates can make the second fail against the first's just-saved row (order-dependent). Pre-existing in legacy; blast radius is small for pure date cascades (matched bookings already shared the old window), and the failing booking is reported via the reconciliation toast.

---

## Verification

### Frontend

1. Open project with multiple bookings having same dates as project.
2. Edit project dates → all matching bookings update (one PATCH each), toast "success".
3. Manually change one booking's dates to be different (custom).
4. Edit project dates again → custom booking skipped, rest updated, toast "warning" with the custom count.
5. Project with ALL bookings on custom dates → edit project dates → toast "info", no updates fired.
6. Submit button shows "Сохранение..." and is disabled during save; Cancel disabled; dialog cannot be closed mid-save via Cancel, the `X` button, Esc, OR overlay-click.
7. Status change and notes save still work with their own toasts (side effects moved out of the mutation).
8. Open edit dialog, don't change dates, save → no cascade triggered, plain "Проект обновлен".
9. Simulate network error on project update → dialog stays open, form preserved, error toast.
10. Simulate one booking update failing (e.g. availability conflict on new dates) → `failedCount > 0` → reconciliation error toast fires, project refetched; the other bookings still updated.
11. Confirm `isDifferentDates` badge uses minute precision (a same-day custom *time* now shows as different).
12. **Timezone round-trip:** edit project dates to a value near a day boundary, save, reopen edit → the picker shows the exact minute entered (no local↔UTC shift); the cascaded bookings show the same dates as the project.
13. Edit project where `client_id` was somehow empty in the form → save does NOT wipe the client (sends existing `project.client_id`, not `0`).
