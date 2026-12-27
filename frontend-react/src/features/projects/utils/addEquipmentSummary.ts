import { format, isSameMinute, parseISO } from 'date-fns';
import { DATE_FORMAT } from '../../../lib/date-formats';
import { CartEntry, isSerialized } from './equipmentCart';
import { moscowCalendarDay } from './positionStatus';

/**
 * Text data for the «Добавить оборудование» page: Russian plurals, project
 * periods and the cart breakdown shown above the submit button.
 *
 * Pure functions only — the cart rules themselves stay in `equipmentCart.ts`.
 */

function isSingularCount(n: number): boolean {
  const abs = Math.abs(n);
  return abs % 10 === 1 && abs % 100 !== 11;
}

/** Russian plural form: 1 позиция, 2 позиции, 5 позиций. */
export function pluralize(n: number, one: string, few: string, many: string): string {
  const abs = Math.abs(n);
  if (isSingularCount(abs)) return one;
  const mod10 = abs % 10;
  const mod100 = abs % 100;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20)) return few;
  return many;
}

export const positionsWord = (n: number) => pluralize(n, 'позиция', 'позиции', 'позиций');

/** Genitive after «из»: из 1 позиции, из 21 позиции, из 14 позиций. */
export const positionsGenitive = (n: number) => (isSingularCount(n) ? 'позиции' : 'позиций');

/** One API date as the Moscow calendar day, `dd.MM.yyyy`. */
export function formatDay(value: string | null | undefined): string {
  const day = moscowCalendarDay(value);
  return day ? format(day, DATE_FORMAT) : '—';
}

/** `dd.MM.yyyy – dd.MM.yyyy`, the period format used across the page. */
export function formatPeriod(
  start: string | null | undefined,
  end: string | null | undefined
): string {
  if (!start && !end) return '—';
  return `${formatDay(start)} – ${formatDay(end)}`;
}

export interface CartBreakdown {
  /** Distinct cart rows. */
  positions: number;
  /** Sum of quantities. */
  units: number;
  serializedPositions: number;
  serializedUnits: number;
  nonSerializedPositions: number;
  nonSerializedUnits: number;
  /** Positions booked over the project period. */
  projectDatePositions: number;
  /** Positions booked over their own period. */
  customDatePositions: number;
}

/**
 * Counts what the cart will do, split by the two properties that change the
 * outcome: serialization (one physical unit vs. a quantity) and the period
 * (project vs. custom). Positions whose custom range happens to equal the
 * project period count as project-dated, matching the booking batch.
 */
export function cartBreakdown(
  entries: CartEntry[],
  projectStart: string | null | undefined,
  projectEnd: string | null | undefined
): CartBreakdown {
  const summary: CartBreakdown = {
    positions: entries.length,
    units: 0,
    serializedPositions: 0,
    serializedUnits: 0,
    nonSerializedPositions: 0,
    nonSerializedUnits: 0,
    projectDatePositions: 0,
    customDatePositions: 0
  };

  for (const entry of entries) {
    summary.units += entry.quantity;

    if (isSerialized(entry)) {
      summary.serializedPositions += 1;
      summary.serializedUnits += entry.quantity;
    } else {
      summary.nonSerializedPositions += 1;
      summary.nonSerializedUnits += entry.quantity;
    }

    if (entry.use_project_dates) {
      summary.projectDatePositions += 1;
      continue;
    }

    let matchesProjectPeriod = false;
    if (projectStart && projectEnd && entry.custom_start && entry.custom_end) {
      try {
        matchesProjectPeriod =
          isSameMinute(parseISO(entry.custom_start), parseISO(projectStart)) &&
          isSameMinute(parseISO(entry.custom_end), parseISO(projectEnd));
      } catch {
        matchesProjectPeriod = false;
      }
    }
    if (matchesProjectPeriod) {
      summary.projectDatePositions += 1;
    } else {
      summary.customDatePositions += 1;
    }
  }

  return summary;
}
