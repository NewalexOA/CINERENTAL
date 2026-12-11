import { format, isValid, parseISO } from 'date-fns';
import { ProjectStatus } from '../../../types/project';
import { BookingStatus } from '../../../services/bookings';
import { DATE_FORMAT, DATE_ONLY_RE } from '../../../lib/date-formats';

// The backend normalizes acceptance dates to Moscow (backend/core/timezone_utils.py)
// and serializes timestamptz as UTC, so the calendar day must be read in Moscow
// rather than in the viewer's zone.
const MOSCOW_DATE = new Intl.DateTimeFormat('ru-RU', {
  timeZone: 'Europe/Moscow',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
});

export type PositionStatusVariant =
  | 'success'
  | 'destructive'
  | 'outline'
  | 'secondary';

export interface PositionStatus {
  label: string;
  variant: PositionStatusVariant;
}

/**
 * Acceptance date as the project table shows it: `dd.MM.yyyy`.
 *
 * A date-only value (`YYYY-MM-DD`) is a calendar date, so it is parsed and
 * formatted in the local zone — both steps agree and the day is stable in
 * every timezone. Any other value is an instant and is rendered by its
 * Moscow calendar date, the zone the backend stores acceptance dates in.
 *
 * Returns null when the value is not a parseable date, so the caller can
 * still report the position as returned instead of hiding the fact.
 */
export function formatReturnDate(value: string): string | null {
  const parsed = parseISO(value);
  if (!isValid(parsed)) return null;

  if (DATE_ONLY_RE.test(value)) {
    return format(parsed, DATE_FORMAT);
  }

  const parts = MOSCOW_DATE.formatToParts(parsed).reduce<Record<string, string>>(
    (acc, part) => {
      acc[part.type] = part.value;
      return acc;
    },
    {},
  );
  const { day, month, year } = parts;
  if (!day || !month || !year) return null;
  return `${day}.${month}.${year}`;
}

/**
 * Moscow calendar day of an acceptance value, as a local `Date` the Calendar
 * widget can display.
 *
 * The acceptance date is a Moscow business-calendar date — the same zone the
 * badge reads it in — so the widget must not derive the day from the viewer's
 * zone. A date-only value is already a calendar date; an instant is read by its
 * Moscow day. The returned `Date` is local noon so DST transitions cannot move
 * the displayed day.
 *
 * Returns null for empty, null and unparseable values.
 */
export function moscowCalendarDay(value: string | null | undefined): Date | null {
  if (!value) return null;

  const parsed = parseISO(value);
  if (!isValid(parsed)) return null;

  if (DATE_ONLY_RE.test(value)) {
    const [year, month, day] = value.split('-').map(Number);
    if (!year || !month || !day) return null;
    return new Date(year, month - 1, day, 12, 0, 0);
  }

  const parts = MOSCOW_DATE.formatToParts(parsed).reduce<Record<string, string>>(
    (acc, part) => {
      acc[part.type] = part.value;
      return acc;
    },
    {},
  );
  const day = Number(parts.day);
  const month = Number(parts.month);
  const year = Number(parts.year);
  if (!day || !month || !year) return null;
  return new Date(year, month - 1, day, 12, 0, 0);
}

/**
 * Today's acceptance day in the Moscow business calendar, as a local noon
 * `Date` for the Calendar widget.
 */
export function moscowToday(): Date {
  return moscowCalendarDay(new Date().toISOString()) ?? new Date();
}

/**
 * Acceptance status of a position in the project equipment list.
 *
 * The priority is deliberate and ordered:
 *   1. an acceptance date wins over everything — a position accepted before
 *      the project was cancelled is still a fact of acceptance;
 *   2. a cancelled project or booking reads "Отменено";
 *   3. a completed booking without a date reads "Завершено";
 *   4. anything else is still out on rent.
 *
 * Pure: derives only from `project.status`, `booking.booking_status` and
 * `booking.actual_return_date`, never from equipment status.
 */
export function getPositionStatus(
  projectStatus: ProjectStatus | string | null | undefined,
  bookingStatus: BookingStatus | string | null | undefined,
  actualReturnDate: string | null | undefined,
): PositionStatus {
  if (actualReturnDate) {
    const date = formatReturnDate(actualReturnDate);
    return {
      label: date ? `Возвращено, ${date}` : 'Возвращено',
      variant: 'success',
    };
  }

  if (
    projectStatus === ProjectStatus.CANCELLED ||
    bookingStatus === BookingStatus.CANCELLED
  ) {
    return { label: 'Отменено', variant: 'destructive' };
  }

  if (bookingStatus === BookingStatus.COMPLETED) {
    return { label: 'Завершено', variant: 'outline' };
  }

  // Intentional fallback: the signature accepts `string` statuses, so any
  // value the API may send (PENDING, CONFIRMED, OVERDUE, or one added later)
  // reads as still rented rather than breaking the position.
  return { label: 'В аренде', variant: 'secondary' };
}
