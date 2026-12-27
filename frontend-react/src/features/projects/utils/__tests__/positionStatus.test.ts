import { describe, it, expect } from 'vitest';
import { formatReturnDate, getPositionStatus, moscowCalendarDay } from '../positionStatus';
import { ProjectStatus } from '../../../../types/project';
import { BookingStatus } from '../../../../services/bookings';

// Wire format the backend emits for a picked date of 17.05 (Moscow midnight
// stored as UTC): the table must still read 17.05.2026.
const RETURNED_AT = '2026-05-16T21:00:00+00:00';

describe('formatReturnDate', () => {
  it('reads UTC midnight as the same Moscow day', () => {
    expect(formatReturnDate('2026-05-17T00:00:00+00:00')).toBe('17.05.2026');
  });

  it('reads Moscow midnight stored as UTC as the Moscow day', () => {
    expect(formatReturnDate(RETURNED_AT)).toBe('17.05.2026');
  });

  it('keeps an instant one second before the Moscow day boundary on that day', () => {
    expect(formatReturnDate('2026-05-17T20:59:59+00:00')).toBe('17.05.2026');
  });

  it('moves an instant at the Moscow day boundary to the next day', () => {
    expect(formatReturnDate('2026-05-17T21:00:00+00:00')).toBe('18.05.2026');
  });

  it('honours an explicit Moscow offset', () => {
    expect(formatReturnDate('2026-05-17T00:00:00+03:00')).toBe('17.05.2026');
  });

  it('renders a date-only value verbatim', () => {
    expect(formatReturnDate('2026-05-17')).toBe('17.05.2026');
  });

  it('renders the accepted return date as DD.MM.YYYY', () => {
    expect(formatReturnDate('2026-12-26T21:00:00+00:00')).toBe('27.12.2026');
    expect(formatReturnDate('2026-12-27T00:00:00+00:00')).toBe('27.12.2026');
  });

  it('returns null for an unparseable value', () => {
    expect(formatReturnDate('not-a-date')).toBeNull();
  });
});

describe('moscowCalendarDay', () => {
  it('reads a date-only value as that calendar day at local noon', () => {
    const day = moscowCalendarDay('2026-05-17');
    expect(day).not.toBeNull();
    expect(day?.getFullYear()).toBe(2026);
    expect(day?.getMonth()).toBe(4);
    expect(day?.getDate()).toBe(17);
    expect(day?.getHours()).toBe(12);
  });

  it('reads an instant by its Moscow day', () => {
    // 21:00 UTC on the 16th is Moscow midnight on the 17th.
    const day = moscowCalendarDay(RETURNED_AT);
    expect(day?.getFullYear()).toBe(2026);
    expect(day?.getMonth()).toBe(4);
    expect(day?.getDate()).toBe(17);
    expect(day?.getHours()).toBe(12);
  });

  it('returns null for an unparseable value', () => {
    expect(moscowCalendarDay('not-a-date')).toBeNull();
  });

  it('returns null for empty, null and undefined values', () => {
    expect(moscowCalendarDay('')).toBeNull();
    expect(moscowCalendarDay(null)).toBeNull();
    expect(moscowCalendarDay(undefined)).toBeNull();
  });
});

describe('getPositionStatus', () => {
  it('reports an accepted position with its date', () => {
    expect(
      getPositionStatus(ProjectStatus.ACTIVE, BookingStatus.COMPLETED, RETURNED_AT),
    ).toEqual({ label: 'Возвращено, 17.05.2026', tone: 'success' });
  });

  it('formats the acceptance date 27.12.2026 as «Возвращено, 27.12.2026»', () => {
    expect(
      getPositionStatus(
        ProjectStatus.ACTIVE,
        BookingStatus.COMPLETED,
        '2026-12-27T00:00:00+00:00',
      ),
    ).toEqual({ label: 'Возвращено, 27.12.2026', tone: 'success' });
  });

  it('lets a filled date win over a cancelled project', () => {
    expect(
      getPositionStatus(ProjectStatus.CANCELLED, BookingStatus.COMPLETED, RETURNED_AT),
    ).toEqual({ label: 'Возвращено, 17.05.2026', tone: 'success' });
  });

  it('reports a cancelled project without a date as cancelled', () => {
    expect(
      getPositionStatus(ProjectStatus.CANCELLED, BookingStatus.ACTIVE, null),
    ).toEqual({ label: 'Отменено', tone: 'danger' });
  });

  it('reports a cancelled booking in an active project as cancelled', () => {
    expect(
      getPositionStatus(ProjectStatus.ACTIVE, BookingStatus.CANCELLED, null),
    ).toEqual({ label: 'Отменено', tone: 'danger' });
  });

  it('reports a completed booking without a date as finished', () => {
    expect(
      getPositionStatus(ProjectStatus.ACTIVE, BookingStatus.COMPLETED, null),
    ).toEqual({ label: 'Завершено', tone: 'neutral' });
  });

  it('reports an active booking without a date as rented', () => {
    expect(
      getPositionStatus(ProjectStatus.ACTIVE, BookingStatus.ACTIVE, null),
    ).toEqual({ label: 'В аренде', tone: 'info' });
  });

  it('reports a completed project whose booking is still active as rented', () => {
    // The revert path of story 2 leaves the booking active with no date:
    // the equipment was not accepted back, so it is still out on rent.
    expect(
      getPositionStatus(ProjectStatus.COMPLETED, BookingStatus.ACTIVE, null),
    ).toEqual({ label: 'В аренде', tone: 'info' });
  });

  it('reports a TAILS project position as rented', () => {
    expect(
      getPositionStatus(ProjectStatus.TAILS, BookingStatus.PENDING, undefined),
    ).toEqual({ label: 'В аренде', tone: 'info' });
  });

  it('treats an empty date string as absent', () => {
    expect(
      getPositionStatus(ProjectStatus.ACTIVE, BookingStatus.ACTIVE, ''),
    ).toEqual({ label: 'В аренде', tone: 'info' });
  });

  it('falls back to rented for an unknown status string', () => {
    expect(
      getPositionStatus(ProjectStatus.ACTIVE, 'SOMETHING_NEW', null),
    ).toEqual({ label: 'В аренде', tone: 'info' });
  });

  it('still marks a position returned when the date is unparseable', () => {
    expect(
      getPositionStatus(ProjectStatus.ACTIVE, BookingStatus.COMPLETED, 'bad-date'),
    ).toEqual({ label: 'Возвращено', tone: 'success' });
  });
});
