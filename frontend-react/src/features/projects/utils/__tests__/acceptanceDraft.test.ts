import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  DRAFT_TTL_MS,
  clearDraft,
  draftKey,
  isFreshDraft,
  isStaleDraft,
  legacyProjectDraftKey,
  loadDraft,
  migrateLegacyProjectDraft,
  saveDraft,
  type AcceptanceDraft,
} from '../acceptanceDraft';

const SHIPMENT_ID = 42;
const KEY = 'shipment_acceptance_draft_42';

const baseDraft: AcceptanceDraft = {
  acceptance_date: '2026-05-16',
  accepted_ids: [],
  reverted_ids: [],
  updated_at: '2026-05-17T10:00:00.000Z',
};

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('acceptanceDraft', () => {
  it('derives the storage key from the shipment id', () => {
    expect(draftKey(SHIPMENT_ID)).toBe(KEY);
    expect(draftKey('abc')).toBe('shipment_acceptance_draft_abc');
  });

  it('saves and loads a draft with sorted arrays and a fresh timestamp', () => {
    const before = Date.now();

    expect(
      saveDraft(SHIPMENT_ID, {
        acceptance_date: '2026-05-17',
        accepted_ids: [5, 2, 9],
        reverted_ids: [7, 3],
      }),
    ).toBe(true);

    const stored = JSON.parse(localStorage.getItem(KEY) ?? '{}') as AcceptanceDraft;
    expect(stored.acceptance_date).toBe('2026-05-17');
    expect(stored.accepted_ids).toEqual([2, 5, 9]);
    expect(stored.reverted_ids).toEqual([3, 7]);
    expect(Date.parse(stored.updated_at)).toBeGreaterThanOrEqual(before);
    expect(Date.parse(stored.updated_at)).toBeLessThanOrEqual(Date.now());

    expect(loadDraft(SHIPMENT_ID)).toEqual(stored);
  });

  it('restores individual dates and rejects incomplete or invalid date maps', () => {
    const draft = {
      ...baseDraft, accepted_ids: [2, 5],
      accepted_booking_dates: { 2: '2026-05-14', 5: '2026-05-16' },
    };
    localStorage.setItem(KEY, JSON.stringify(draft));
    expect(loadDraft(SHIPMENT_ID)).toEqual(draft);
    for (const dates of [{ 2: '2026-05-14' }, { 2: '2026-02-31', 5: '2026-05-16' }]) {
      localStorage.setItem(KEY, JSON.stringify({ ...draft, accepted_booking_dates: dates }));
      expect(loadDraft(SHIPMENT_ID)).toBeNull();
    }
  });

  it('sorts the accepted_booking_dates keys by booking id in the stored draft', () => {
    saveDraft(SHIPMENT_ID, {
      acceptance_date: '2026-05-16',
      accepted_ids: [10, 2, 5],
      accepted_booking_dates: { 10: '2026-05-16', 2: '2026-05-14', 5: '2026-05-15' },
      reverted_ids: [],
    });

    const raw = localStorage.getItem(KEY) ?? '';
    expect(JSON.parse(raw).accepted_booking_dates).toEqual({
      2: '2026-05-14',
      5: '2026-05-15',
      10: '2026-05-16',
    });
    // One canonical representation for one set of marks.
    expect(Object.keys(JSON.parse(raw).accepted_booking_dates)).toEqual(['2', '5', '10']);
    expect(raw.indexOf('"2"')).toBeLessThan(raw.indexOf('"5"'));
    expect(raw.indexOf('"5"')).toBeLessThan(raw.indexOf('"10"'));
  });

  it('rejects fractional ids and fractional date-map keys', () => {
    const drafts = [
      // a fractional accepted id
      JSON.stringify({ ...baseDraft, accepted_ids: [1.5] }),
      // a fractional reverted id
      JSON.stringify({ ...baseDraft, reverted_ids: [2.5] }),
      // a fractional key of the date map
      JSON.stringify({
        ...baseDraft,
        accepted_ids: [1],
        accepted_booking_dates: { '1.5': '2026-05-14' },
      }),
      // zero and negative date-map keys
      JSON.stringify({ ...baseDraft, accepted_ids: [0], accepted_booking_dates: { 0: '2026-05-14' } }),
      JSON.stringify({
        ...baseDraft,
        accepted_ids: [-1],
        accepted_booking_dates: { '-1': '2026-05-14' },
      }),
    ];

    for (const raw of drafts) {
      localStorage.setItem(KEY, raw);

      expect(loadDraft(SHIPMENT_ID)).toBeNull();
      expect(localStorage.getItem(KEY)).toBeNull();
    }
  });

  it('accepts dates from 2020 to 2100 and rejects anything outside', () => {
    const withDate = (date: string, dates?: Record<number, string>) =>
      JSON.stringify({
        ...baseDraft,
        acceptance_date: date,
        accepted_ids: dates ? Object.keys(dates).map(Number) : [],
        ...(dates ? { accepted_booking_dates: dates } : {}),
      });

    for (const date of ['2020-01-01', '2026-12-31', '2100-12-31']) {
      localStorage.setItem(KEY, withDate(date));
      expect(loadDraft(SHIPMENT_ID)).not.toBeNull();
    }

    for (const raw of [
      withDate('2019-12-31'),
      withDate('0000-01-01'),
      withDate('2101-01-01'),
      // the date map obeys the same range
      withDate('2026-05-16', { 1: '2101-01-01' }),
      withDate('2026-05-16', { 1: '0000-01-01' }),
    ]) {
      localStorage.setItem(KEY, raw);

      expect(loadDraft(SHIPMENT_ID)).toBeNull();
      expect(localStorage.getItem(KEY)).toBeNull();
    }
  });

  it('reads a missing draft as null without creating anything', () => {
    expect(loadDraft(SHIPMENT_ID)).toBeNull();
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it('treats 23:59:59 as fresh and exactly 24 hours as stale', () => {
    const now = Date.parse('2026-05-17T12:00:00.000Z');
    const almostADay = { ...baseDraft, updated_at: new Date(now - DRAFT_TTL_MS + 1000).toISOString() };
    const exactlyADay = { ...baseDraft, updated_at: new Date(now - DRAFT_TTL_MS).toISOString() };

    expect(isFreshDraft(almostADay, now)).toBe(true);
    expect(isStaleDraft(almostADay, now)).toBe(false);

    expect(isFreshDraft(exactlyADay, now)).toBe(false);
    expect(isStaleDraft(exactlyADay, now)).toBe(true);
  });

  it('does not treat a timestamp in the future as fresh', () => {
    const now = Date.parse('2026-05-17T12:00:00.000Z');
    const inOneMinute = { ...baseDraft, updated_at: new Date(now + 60_000).toISOString() };
    const inHalfAnHour = { ...baseDraft, updated_at: new Date(now + 30 * 60_000).toISOString() };

    // A small skew is tolerated, a draft written ahead of the clock is not.
    expect(isFreshDraft(inOneMinute, now)).toBe(true);
    expect(isFreshDraft(inHalfAnHour, now)).toBe(false);
    expect(isStaleDraft(inHalfAnHour, now)).toBe(true);
  });

  it('removes a draft that is not valid JSON and returns null', () => {
    localStorage.setItem(KEY, '{not json');

    expect(loadDraft(SHIPMENT_ID)).toBeNull();
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it('removes a draft with the wrong shape and returns null', () => {
    const wrongShapes = [
      // acceptance_date is not YYYY-MM-DD
      JSON.stringify({
        acceptance_date: '17.05.2026',
        accepted_ids: [],
        reverted_ids: [],
        updated_at: baseDraft.updated_at,
      }),
      // acceptance_date is not a real calendar date
      JSON.stringify({ ...baseDraft, acceptance_date: '2026-02-31' }),
      // acceptance_date month 0 does not exist
      JSON.stringify({ ...baseDraft, acceptance_date: '2026-00-01' }),
      // ids are strings
      JSON.stringify({ ...baseDraft, accepted_ids: ['1'] }),
      // a non-finite id (JSON `1e999` parses to Infinity)
      '{"acceptance_date":"2026-05-16","accepted_ids":[1e999],"reverted_ids":[],"updated_at":"2026-05-17T10:00:00.000Z"}',
      // a missing array
      JSON.stringify({
        acceptance_date: '2026-05-16',
        accepted_ids: [],
        updated_at: baseDraft.updated_at,
      }),
      // an array instead of an object
      JSON.stringify([baseDraft]),
      // updated_at is a date, not an ISO datetime
      JSON.stringify({ ...baseDraft, updated_at: '2026-05-17' }),
      // the same id in both sets
      JSON.stringify({ ...baseDraft, accepted_ids: [1], reverted_ids: [1] }),
    ];

    for (const raw of wrongShapes) {
      localStorage.setItem(KEY, raw);

      expect(loadDraft(SHIPMENT_ID)).toBeNull();
      expect(localStorage.getItem(KEY)).toBeNull();
    }
  });

  it('removes a draft whose updated_at cannot be parsed', () => {
    localStorage.setItem(
      KEY,
      JSON.stringify({ ...baseDraft, updated_at: 'not-a-date' }),
    );

    expect(loadDraft(SHIPMENT_ID)).toBeNull();
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it('returns false instead of throwing when storage rejects the write', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
    });

    const input = {
      acceptance_date: '2026-05-16',
      accepted_ids: [1],
      reverted_ids: [],
    };

    expect(() => saveDraft(SHIPMENT_ID, input)).not.toThrow();
    expect(saveDraft(SHIPMENT_ID, input)).toBe(false);
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it('clears the draft, reports success and returns false on storage errors', () => {
    saveDraft(SHIPMENT_ID, {
      acceptance_date: '2026-05-16',
      accepted_ids: [1],
      reverted_ids: [],
    });

    expect(clearDraft(SHIPMENT_ID)).toBe(true);
    expect(localStorage.getItem(KEY)).toBeNull();

    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new Error('storage unavailable');
    });

    expect(() => clearDraft(SHIPMENT_ID)).not.toThrow();
    expect(clearDraft(SHIPMENT_ID)).toBe(false);
  });

  it('migrates the legacy project draft once into shipment 1, keeping live marks and dates', () => {
    const legacyKey = legacyProjectDraftKey(42);
    expect(legacyKey).toBe('project_acceptance_draft_42');
    const updatedAt = '2026-05-17T10:00:00.000Z';
    localStorage.setItem(
      legacyKey,
      JSON.stringify({
        ...baseDraft,
        accepted_ids: [1, 2],
        accepted_booking_dates: { 1: '2026-05-14', 2: '2026-05-15' },
        reverted_ids: [3, 4],
        updated_at: updatedAt,
      }),
    );

    const result = migrateLegacyProjectDraft({
      projectId: 42,
      shipmentId: 99,
      shipmentNumber: 1,
      liveBookingIds: [1, 3, 999],
    });

    expect(result.migrated).toBe(true);
    expect(result.removedLegacy).toBe(true);
    expect(localStorage.getItem(legacyKey)).toBeNull();
    expect(result.draft).toEqual({
      acceptance_date: '2026-05-16',
      accepted_ids: [1],
      accepted_booking_dates: { 1: '2026-05-14' },
      reverted_ids: [3],
      updated_at: updatedAt,
    });
    expect(loadDraft(99)).toEqual(result.draft);

    // A second run is a no-op: the legacy key is already gone.
    const again = migrateLegacyProjectDraft({
      projectId: 42,
      shipmentId: 99,
      shipmentNumber: 1,
      liveBookingIds: [1, 3],
    });
    expect(again).toEqual({ draft: null, migrated: false, removedLegacy: false });
    expect(loadDraft(99)?.updated_at).toBe(updatedAt);
  });

  it('removes the legacy key without overwriting an existing shipment draft', () => {
    const legacyKey = legacyProjectDraftKey(42);
    localStorage.setItem(
      legacyKey,
      JSON.stringify({ ...baseDraft, accepted_ids: [1] }),
    );
    localStorage.setItem(
      KEY,
      JSON.stringify({ ...baseDraft, acceptance_date: '2026-05-20', accepted_ids: [7] }),
    );
    const existing = localStorage.getItem(KEY);

    const result = migrateLegacyProjectDraft({
      projectId: 42,
      shipmentId: SHIPMENT_ID,
      shipmentNumber: 1,
      liveBookingIds: [1, 7],
    });

    expect(result).toMatchObject({
      migrated: false,
      removedLegacy: true,
      draft: { acceptance_date: '2026-05-20', accepted_ids: [7] },
    });
    expect(localStorage.getItem(legacyKey)).toBeNull();
    expect(localStorage.getItem(KEY)).toBe(existing);
  });

  it('keeps the legacy key when the shipment write fails', () => {
    const legacyKey = legacyProjectDraftKey(42);
    localStorage.setItem(
      legacyKey,
      JSON.stringify({ ...baseDraft, accepted_ids: [1, 2] }),
    );
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
    });

    const result = migrateLegacyProjectDraft({
      projectId: 42,
      shipmentId: SHIPMENT_ID,
      shipmentNumber: 1,
      liveBookingIds: [1],
    });

    expect(result.migrated).toBe(false);
    expect(result.removedLegacy).toBe(false);
    expect(result.draft?.accepted_ids).toEqual([1]);
    expect(localStorage.getItem(legacyKey)).not.toBeNull();
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it('does not touch the legacy key for a shipment other than number 1', () => {
    const legacyKey = legacyProjectDraftKey(42);
    const raw = JSON.stringify({ ...baseDraft, accepted_ids: [1] });
    localStorage.setItem(legacyKey, raw);

    const result = migrateLegacyProjectDraft({
      projectId: 42,
      shipmentId: 100,
      shipmentNumber: 2,
      liveBookingIds: [1],
    });

    expect(result).toEqual({ draft: null, migrated: false, removedLegacy: false });
    expect(localStorage.getItem(legacyKey)).toBe(raw);
    expect(localStorage.getItem(draftKey(100))).toBeNull();
  });

  it('drops a damaged legacy draft without writing a new key', () => {
    const legacyKey = legacyProjectDraftKey(42);
    localStorage.setItem(legacyKey, '{not json');

    const result = migrateLegacyProjectDraft({
      projectId: 42,
      shipmentId: SHIPMENT_ID,
      shipmentNumber: 1,
      liveBookingIds: [1],
    });

    expect(result).toEqual({ draft: null, migrated: false, removedLegacy: true });
    expect(localStorage.getItem(legacyKey)).toBeNull();
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it('keeps drafts of different shipments independent when one is cleared', () => {
    saveDraft(101, { acceptance_date: '2026-05-16', accepted_ids: [1], reverted_ids: [] });
    saveDraft(102, { acceptance_date: '2026-05-16', accepted_ids: [2], reverted_ids: [] });

    expect(clearDraft(101)).toBe(true);
    expect(loadDraft(101)).toBeNull();
    expect(loadDraft(102)?.accepted_ids).toEqual([2]);
  });
});
