/**
 * Acceptance draft — the per-project snapshot of the acceptance modal.
 *
 * The draft is a snapshot of the UI state, not a source of truth: it never
 * carries anything the project response cannot confirm, and it is intersected
 * with the current bookings on restore. It lives in `localStorage` only; a
 * storage failure never breaks the modal (callers get `false` and warn once).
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

export function draftKey(projectId: number | string): string {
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

/**
 * Read the draft of a project.
 *
 * A missing draft reads as `null`; so does a damaged one, which is removed on
 * the spot so it cannot break the modal again. Staleness is not checked here —
 * an old draft is still readable and the caller decides what to offer.
 */
export function loadDraft(projectId: number | string): AcceptanceDraft | null {
  let raw: string | null;
  try {
    raw = localStorage.getItem(draftKey(projectId));
  } catch {
    return null;
  }

  if (raw === null) return null;

  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isValidDraft(parsed)) throw new Error('Acceptance draft has an invalid shape');

    return {
      ...parsed,
      accepted_ids: [...parsed.accepted_ids],
      reverted_ids: [...parsed.reverted_ids],
      updated_at: parsed.updated_at,
    };
  } catch {
    clearDraft(projectId);
    return null;
  }
}

/**
 * Write the draft of a project, stamping `updated_at` with the current moment.
 *
 * Marked ids and date-map keys are sorted so the stored value is stable and
 * easy to assert. Returns `false` on any storage error (`QuotaExceededError`
 * included) instead of throwing: the marks keep working in memory.
 */
export function saveDraft(
  projectId: number | string,
  input: AcceptanceDraftInput,
  updatedAt = new Date().toISOString(),
): boolean {
  const accepted_booking_dates = input.accepted_booking_dates
    ? Object.fromEntries(
        Object.entries(input.accepted_booking_dates).sort(([a], [b]) => Number(a) - Number(b)),
      )
    : undefined;

  const draft: AcceptanceDraft = {
    ...input,
    accepted_ids: [...input.accepted_ids].sort((a, b) => a - b),
    reverted_ids: [...input.reverted_ids].sort((a, b) => a - b),
    ...(accepted_booking_dates ? { accepted_booking_dates } : {}),
    updated_at: updatedAt,
  };

  try {
    localStorage.setItem(draftKey(projectId), JSON.stringify(draft));
    return true;
  } catch {
    return false;
  }
}

/** Remove the draft of a project. Returns `false` when storage refuses the write. */
export function clearDraft(projectId: number | string): boolean {
  try {
    localStorage.removeItem(draftKey(projectId));
    return true;
  } catch {
    // A draft is not worth failing a user action over, but the caller may warn.
    return false;
  }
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
