import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  DRAFT_TTL_MS,
  clearDraft,
  draftKey,
  isFreshDraft,
  isStaleDraft,
  loadDraft,
  saveDraft,
  type AcceptanceDraft,
} from '../acceptanceDraft';

const PROJECT_ID = 42;
const KEY = 'project_acceptance_draft_42';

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
  it('derives the storage key from the project id', () => {
    expect(draftKey(PROJECT_ID)).toBe(KEY);
    expect(draftKey('abc')).toBe('project_acceptance_draft_abc');
  });

  it('saves and loads a draft with sorted arrays and a fresh timestamp', () => {
    const before = Date.now();

    expect(
      saveDraft(PROJECT_ID, {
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

    expect(loadDraft(PROJECT_ID)).toEqual(stored);
  });

  it('restores individual dates and rejects incomplete or invalid date maps', () => {
    const draft = {
      ...baseDraft, accepted_ids: [2, 5],
      accepted_booking_dates: { 2: '2026-05-14', 5: '2026-05-16' },
    };
    localStorage.setItem(KEY, JSON.stringify(draft));
    expect(loadDraft(PROJECT_ID)).toEqual(draft);
    for (const dates of [{ 2: '2026-05-14' }, { 2: '2026-02-31', 5: '2026-05-16' }]) {
      localStorage.setItem(KEY, JSON.stringify({ ...draft, accepted_booking_dates: dates }));
      expect(loadDraft(PROJECT_ID)).toBeNull();
    }
  });

  it('sorts the accepted_booking_dates keys by booking id in the stored draft', () => {
    saveDraft(PROJECT_ID, {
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

      expect(loadDraft(PROJECT_ID)).toBeNull();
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
      expect(loadDraft(PROJECT_ID)).not.toBeNull();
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

      expect(loadDraft(PROJECT_ID)).toBeNull();
      expect(localStorage.getItem(KEY)).toBeNull();
    }
  });

  it('reads a missing draft as null without creating anything', () => {
    expect(loadDraft(PROJECT_ID)).toBeNull();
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

    expect(loadDraft(PROJECT_ID)).toBeNull();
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

      expect(loadDraft(PROJECT_ID)).toBeNull();
      expect(localStorage.getItem(KEY)).toBeNull();
    }
  });

  it('removes a draft whose updated_at cannot be parsed', () => {
    localStorage.setItem(
      KEY,
      JSON.stringify({ ...baseDraft, updated_at: 'not-a-date' }),
    );

    expect(loadDraft(PROJECT_ID)).toBeNull();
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

    expect(() => saveDraft(PROJECT_ID, input)).not.toThrow();
    expect(saveDraft(PROJECT_ID, input)).toBe(false);
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it('clears the draft, reports success and returns false on storage errors', () => {
    saveDraft(PROJECT_ID, {
      acceptance_date: '2026-05-16',
      accepted_ids: [1],
      reverted_ids: [],
    });

    expect(clearDraft(PROJECT_ID)).toBe(true);
    expect(localStorage.getItem(KEY)).toBeNull();

    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new Error('storage unavailable');
    });

    expect(() => clearDraft(PROJECT_ID)).not.toThrow();
    expect(clearDraft(PROJECT_ID)).toBe(false);
  });
});
