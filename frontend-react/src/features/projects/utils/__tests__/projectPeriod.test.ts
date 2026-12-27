import { describe, expect, it } from 'vitest';
import { resolveProjectPeriod } from '../projectPeriod';

describe('resolveProjectPeriod', () => {
  it('returns the planned dates', () => {
    expect(
      resolveProjectPeriod({
        start_date: '2026-05-10T09:00:00Z',
        end_date: '2026-05-17T12:00:00Z',
      }),
    ).toEqual({
      start: '2026-05-10T09:00:00Z',
      end: '2026-05-17T12:00:00Z',
    });
  });

  it('returns nulls when planned dates are absent', () => {
    expect(
      resolveProjectPeriod({
        start_date: null,
        end_date: null,
      }),
    ).toEqual({ start: null, end: null });
  });

  it('returns nulls when only one planned date is set', () => {
    expect(
      resolveProjectPeriod({
        start_date: '2026-05-10T09:00:00Z',
        end_date: null,
      }),
    ).toEqual({ start: null, end: null });
  });
});
