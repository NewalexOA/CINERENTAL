import { describe, expect, it } from 'vitest';
import { resolveProjectPeriod } from '../projectPeriod';

describe('resolveProjectPeriod', () => {
  it('prefers the summary period over planned dates', () => {
    expect(
      resolveProjectPeriod({
        start_date: '2026-05-10T09:00:00Z',
        end_date: '2026-05-17T12:00:00Z',
        summary_start_date: '2026-05-12T09:00:00Z',
        summary_end_date: '2026-05-15T12:00:00Z',
      }),
    ).toEqual({
      start: '2026-05-12T09:00:00Z',
      end: '2026-05-15T12:00:00Z',
    });
  });

  it('falls back to planned dates when summary is absent', () => {
    expect(
      resolveProjectPeriod({
        start_date: '2026-05-10T09:00:00Z',
        end_date: '2026-05-17T12:00:00Z',
        summary_start_date: null,
        summary_end_date: null,
      }),
    ).toEqual({
      start: '2026-05-10T09:00:00Z',
      end: '2026-05-17T12:00:00Z',
    });
  });

  it('returns nulls when neither summary nor planned dates exist', () => {
    expect(
      resolveProjectPeriod({
        start_date: null,
        end_date: null,
        summary_start_date: null,
        summary_end_date: null,
      }),
    ).toEqual({ start: null, end: null });
  });

  it('falls back to planned dates when summary is partially missing', () => {
    expect(
      resolveProjectPeriod({
        start_date: '2026-05-10T09:00:00Z',
        end_date: '2026-05-17T12:00:00Z',
        summary_start_date: '2026-05-12T09:00:00Z',
        summary_end_date: null,
      }),
    ).toEqual({
      start: '2026-05-10T09:00:00Z',
      end: '2026-05-17T12:00:00Z',
    });
  });

  it('returns nulls when summary is partial and planned dates are partial', () => {
    expect(
      resolveProjectPeriod({
        start_date: '2026-05-10T09:00:00Z',
        end_date: null,
        summary_start_date: null,
        summary_end_date: '2026-05-15T12:00:00Z',
      }),
    ).toEqual({ start: null, end: null });
  });
});
