/**
 * Acceptance draft — the per-shipment snapshot of the acceptance modal.
 *
 * The draft is a snapshot of the UI state, not a source of truth: it never
 * carries anything the project response cannot confirm, and it is intersected
 * with the current bookings on restore. It lives in `localStorage` only; a
 * storage failure never breaks the modal (callers get `false` and warn once).
 *
 * Each shipment has its own key (`shipment_acceptance_draft_{shipmentId}`).
 * The legacy per-project draft (`project_acceptance_draft_{projectId}`) is
 * migrated once into shipment number 1 on first open (requirement 30).
 */

import { DATE_ONLY_RE } from '../../../lib/date-formats';

export const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;

export interface AcceptanceDraft {
  /** Acceptance session date, `YYYY-MM-DD`. */
  acceptance_date: string;
  accepted_ids: number[];
  accepted_booking_dates?: Record<number, string>;
  reverted_ids: number[];
  /** ISO instant of the last write; the TTL is counted from it. */
  updated_at: string;
}

/** A draft to write: `updated_at` is stamped by `saveDraft`. */
export type AcceptanceDraftInput = Omit<AcceptanceDraft, 'updated_at'>;

const ISO_DATETIME = /^\d{4}-\d{2}-\d{2}T/;

/**
 * The acceptance date range the server's CHECK constraint accepts. A draft
 * outside it could never be submitted, so it is rejected on read.
 */
const MIN_ACCEPTANCE_YEAR = 2020;
const MAX_ACCEPTANCE_YEAR = 2100;

export function draftKey(shipmentId: number | string): string {
  return `shipment_acceptance_draft_${shipmentId}`;
}

/** Legacy key used before drafts were isolated per shipment. */
export function legacyProjectDraftKey(projectId: number | string): string {
  return `project_acceptance_draft_${projectId}`;
}

function isNumberArray(value: unknown): value is number[] {
  return (
    Array.isArray(value) &&
    value.every((item) => typeof item === 'number' && Number.isInteger(item))
  );
}

/** A `YYYY-MM-DD` value that is also a real calendar date (`2026-02-31` is not). */
function isCalendarDate(value: string): boolean {
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** A calendar date inside the range the server accepts (2020–2100). */
function isAcceptanceDate(value: string): boolean {
  if (!DATE_ONLY_RE.test(value) || !isCalendarDate(value)) return false;
  const year = Number(value.slice(0, 4));
  return year >= MIN_ACCEPTANCE_YEAR && year <= MAX_ACCEPTANCE_YEAR;
}

/** A booking id as it appears in a `accepted_booking_dates` key. */
function isBookingIdKey(id: string): boolean {
  const bookingId = Number(id);
  return Number.isInteger(bookingId) && bookingId > 0 && String(bookingId) === id;
}

function isValidDraft(value: unknown): value is AcceptanceDraft {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;

  const draft = value as Record<string, unknown>;
  if (
    typeof draft.acceptance_date !== 'string' ||
    !isAcceptanceDate(draft.acceptance_date) ||
    !isNumberArray(draft.accepted_ids) ||
    !isNumberArray(draft.reverted_ids) ||
    typeof draft.updated_at !== 'string' ||
    !ISO_DATETIME.test(draft.updated_at) ||
    !Number.isFinite(Date.parse(draft.updated_at))
  ) {
    return false;
  }

  // The two sets are disjoint by construction: one id cannot be both applied
  // as accepted and queued for revert in a single submit.
  const acceptedIds = draft.accepted_ids;
  const dates = draft.accepted_booking_dates;
  if (dates !== undefined) {
    if (!dates || typeof dates !== 'object' || Array.isArray(dates)) return false;
    const entries = Object.entries(dates);
    if (entries.length !== acceptedIds.length || !entries.every(([id, day]) =>
      isBookingIdKey(id) && acceptedIds.includes(Number(id)) &&
      typeof day === 'string' && isAcceptanceDate(day)
    )) return false;
  }
  const revertedIds = draft.reverted_ids;
  return !acceptedIds.some((id) => revertedIds.includes(id));
}

function parseDraft(raw: string | null): AcceptanceDraft | null {
  if (raw === null) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isValidDraft(parsed)) return null;
    return {
      ...parsed,
      accepted_ids: [...parsed.accepted_ids],
      reverted_ids: [...parsed.reverted_ids],
      updated_at: parsed.updated_at,
    };
  } catch {
    return null;
  }
}

function readRaw(key: string): string | null | undefined {
  try {
    return localStorage.getItem(key);
  } catch {
    return undefined;
  }
}

function removeKey(key: string): boolean {
  try {
    localStorage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

function buildDraft(
  input: AcceptanceDraftInput,
  updatedAt: string,
): AcceptanceDraft {
  const accepted_booking_dates = input.accepted_booking_dates
    ? Object.fromEntries(
        Object.entries(input.accepted_booking_dates).sort(([a], [b]) => Number(a) - Number(b)),
      )
    : undefined;

  return {
    ...input,
    accepted_ids: [...input.accepted_ids].sort((a, b) => a - b),
    reverted_ids: [...input.reverted_ids].sort((a, b) => a - b),
    ...(accepted_booking_dates ? { accepted_booking_dates } : {}),
    updated_at: updatedAt,
  };
}

function writeKey(
  key: string,
  input: AcceptanceDraftInput,
  updatedAt: string,
): boolean {
  const draft = buildDraft(input, updatedAt);
  try {
    localStorage.setItem(key, JSON.stringify(draft));
    return true;
  } catch {
    return false;
  }
}

/**
 * Read the draft of a shipment.
 *
 * A missing draft reads as `null`; so does a damaged one, which is removed on
 * the spot so it cannot break the modal again. Staleness is not checked here —
 * an old draft is still readable and the caller decides what to offer.
 */
export function loadDraft(shipmentId: number | string): AcceptanceDraft | null {
  const raw = readRaw(draftKey(shipmentId));
  if (raw === undefined) return null;
  const draft = parseDraft(raw);
  if (draft === null && raw !== null) {
    clearDraft(shipmentId);
  }
  return draft;
}

/**
 * Write the draft of a shipment, stamping `updated_at` with the current moment.
 *
 * Marked ids and date-map keys are sorted so the stored value is stable and
 * easy to assert. Returns `false` on any storage error (`QuotaExceededError`
 * included) instead of throwing: the marks keep working in memory.
 */
export function saveDraft(
  shipmentId: number | string,
  input: AcceptanceDraftInput,
  updatedAt = new Date().toISOString(),
): boolean {
  return writeKey(draftKey(shipmentId), input, updatedAt);
}

/** Remove the draft of a shipment. Returns `false` when storage refuses the write. */
export function clearDraft(shipmentId: number | string): boolean {
  try {
    localStorage.removeItem(draftKey(shipmentId));
    return true;
  } catch {
    // A draft is not worth failing a user action over, but the caller may warn.
    return false;
  }
}

export interface LegacyDraftMigrationOptions {
  projectId: number | string;
  shipmentId: number | string;
  /** Shipment number inside the project; only number 1 receives the legacy draft. */
  shipmentNumber: number;
  /** IDs of live (non-removed) positions of the selected shipment. */
  liveBookingIds: Iterable<number>;
}

export interface LegacyDraftMigrationResult {
  /** Existing shipment draft or the migrated draft for the selected shipment. */
  draft: AcceptanceDraft | null;
  /** True when the legacy draft was written into the new shipment key. */
  migrated: boolean;
  /** True when the legacy project key was removed. */
  removedLegacy: boolean;
}

const EMPTY_MIGRATION: LegacyDraftMigrationResult = {
  draft: null,
  migrated: false,
  removedLegacy: false,
};

/**
 * One-time migration of the legacy project draft into shipment number 1.
 *
 * Rules (requirement 30, AD-11):
 * - only shipment number 1 migrates; without it the legacy key is untouched;
 * - when the new shipment key already exists, the legacy key is removed
 *   without writing and the new key is never overwritten; the existing new
 *   draft is returned;
 * - otherwise the legacy draft is validated, filtered to live positions of
 *   this shipment, written to the new key preserving dates and marks, and the
 *   legacy key is removed only after a successful write; the filtered draft
 *   is returned;
 * - on a write error the legacy key stays in place and the filtered draft is
 *   returned for the session.
 */
export function migrateLegacyProjectDraft({
  projectId,
  shipmentId,
  shipmentNumber,
  liveBookingIds,
}: LegacyDraftMigrationOptions): LegacyDraftMigrationResult {
  if (shipmentNumber !== 1) return EMPTY_MIGRATION;

  const legacyKey = legacyProjectDraftKey(projectId);
  const legacyRaw = readRaw(legacyKey);
  if (legacyRaw === undefined || legacyRaw === null) return EMPTY_MIGRATION;

  const newKey = draftKey(shipmentId);
  const existingNewRaw = readRaw(newKey);
  if (existingNewRaw === undefined) return EMPTY_MIGRATION;
  if (existingNewRaw !== null) {
    return {
      draft: parseDraft(existingNewRaw),
      migrated: false,
      removedLegacy: removeKey(legacyKey),
    };
  }

  const legacyDraft = parseDraft(legacyRaw);
  if (legacyDraft === null) {
    // A damaged legacy draft is dropped just like a damaged shipment draft.
    return {
      draft: null,
      migrated: false,
      removedLegacy: removeKey(legacyKey),
    };
  }

  const live = new Set(liveBookingIds);
  const acceptedIds = legacyDraft.accepted_ids.filter((id) => live.has(id));
  const revertedIds = legacyDraft.reverted_ids.filter((id) => live.has(id));

  let acceptedDates: Record<number, string> | undefined;
  if (legacyDraft.accepted_booking_dates !== undefined) {
    acceptedDates = {};
    for (const id of acceptedIds) {
      const day = legacyDraft.accepted_booking_dates[id];
      if (day !== undefined) acceptedDates[id] = day;
    }
  }

  const input: AcceptanceDraftInput = {
    acceptance_date: legacyDraft.acceptance_date,
    accepted_ids: acceptedIds,
    ...(acceptedDates !== undefined ? { accepted_booking_dates: acceptedDates } : {}),
    reverted_ids: revertedIds,
  };
  const filteredDraft = buildDraft(input, legacyDraft.updated_at);
  const written = writeKey(newKey, input, legacyDraft.updated_at);
  if (!written) {
    // Storage refused the write: keep the legacy draft and the marks in memory.
    return { draft: filteredDraft, migrated: false, removedLegacy: false };
  }

  return {
    draft: filteredDraft,
    migrated: true,
    removedLegacy: removeKey(legacyKey),
  };
}

/**
 * Whether the draft was written within the TTL (counted from `updated_at`).
 *
 * A timestamp slightly in the future is tolerated (clock skew between writes),
 * but a draft stamped further ahead is not fresh: its TTL cannot be trusted.
 */
export function isFreshDraft(draft: AcceptanceDraft, now: number = Date.now()): boolean {
  const age = now - Date.parse(draft.updated_at);
  return age >= -60_000 && age < DRAFT_TTL_MS;
}

/** Whether the draft is older than the TTL. */
export function isStaleDraft(draft: AcceptanceDraft, now: number = Date.now()): boolean {
  return !isFreshDraft(draft, now);
}
