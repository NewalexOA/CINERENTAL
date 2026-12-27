import type { QueryClient } from '@tanstack/react-query';
import { isSameMinute, isValid, parseISO } from 'date-fns';

import { queryKeys } from '@/lib/queryKeys';

/**
 * Shared rules of the inline shipment header used by «Добавить оборудование»,
 * «Новая отгрузка» and «Приёмка»: period validation, date-conflict labels and
 * the AD-16 cache invalidation after a header PATCH.
 */

export const SHIPMENT_HEADER_SAVE_ERROR = 'Ошибка сохранения отгрузки';

export function shipmentHeaderErrorMessage(error: unknown): string {
  return error instanceof Error && error.message
    ? error.message
    : SHIPMENT_HEADER_SAVE_ERROR;
}

const MIN_PERIOD_MS = 60 * 60 * 1000;
const MAX_PERIOD_MS = 365 * 24 * 60 * 60 * 1000;

export function isValidShipmentPeriodRange(
  start: string | null | undefined,
  end: string | null | undefined
): boolean {
  if (!start || !end) return false;
  const startDate = parseISO(start);
  const endDate = parseISO(end);
  if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime())) return false;
  const duration = endDate.getTime() - startDate.getTime();
  return duration >= MIN_PERIOD_MS && duration <= MAX_PERIOD_MS;
}

/**
 * Exact timestamp equality, matching the backend shipment PATCH rule (AD-5 /
 * AD-15): even a seconds-only difference is a period change.
 */
export function sameShipmentPeriod(
  startA: string | null | undefined,
  endA: string | null | undefined,
  startB: string | null | undefined,
  endB: string | null | undefined
): boolean {
  if (!startA || !endA || !startB || !endB) {
    return (startA ?? null) === (startB ?? null) && (endA ?? null) === (endB ?? null);
  }
  const fromA = parseISO(startA);
  const toA = parseISO(endA);
  const fromB = parseISO(startB);
  const toB = parseISO(endB);
  if (
    !isValid(fromA) ||
    !isValid(toA) ||
    !isValid(fromB) ||
    !isValid(toB)
  ) {
    return false;
  }
  return (
    fromA.getTime() === fromB.getTime() && toA.getTime() === toB.getTime()
  );
}

function sameDisplayedMinute(
  value: string | null | undefined,
  original: string | null | undefined
): boolean {
  if (!value || !original) return false;
  const parsedValue = parseISO(value);
  const parsedOriginal = parseISO(original);
  return (
    isValid(parsedValue) &&
    isValid(parsedOriginal) &&
    isSameMinute(parsedValue, parsedOriginal)
  );
}

export interface ResolvedShipmentPeriodChange {
  start: string | null;
  end: string | null;
  changed: boolean;
}

/**
 * Build the period payload from the picker output (minute precision).
 *
 * Each boundary whose displayed minute did not change keeps its stored value
 * with the original seconds, and a period whose displayed minutes did not
 * change is reported as unchanged. `sameShipmentPeriod` is used only to detect
 * a real timestamp change after restoring seconds; period validity is checked
 * separately by `validateShipmentHeaderPeriod` (duration 1 hour .. 365 days).
 */
export function resolveShipmentPeriodChange(
  nextStart: string | null,
  nextEnd: string | null,
  originalStart: string | null | undefined,
  originalEnd: string | null | undefined
): ResolvedShipmentPeriodChange {
  const start =
    nextStart && sameDisplayedMinute(nextStart, originalStart)
      ? (originalStart as string)
      : nextStart;
  const end =
    nextEnd && sameDisplayedMinute(nextEnd, originalEnd)
      ? (originalEnd as string)
      : nextEnd;
  return {
    start,
    end,
    changed: !sameShipmentPeriod(start, end, originalStart, originalEnd)
  };
}

export const SHIPMENT_PERIOD_ERRORS = {
  missing: 'Укажите обе даты периода отгрузки',
  invalidFormat: 'Некорректный формат даты',
  endNotAfterStart: 'Дата окончания должна быть позже даты начала',
  tooShort: 'Минимальная длительность периода отгрузки — 1 час',
  tooLong: 'Максимальная длительность периода отгрузки — 365 дней',
} as const;

/** Inline period validation for the shipment PATCH. */
export function validateShipmentHeaderPeriod(
  start: string | null,
  end: string | null
): string | null {
  if (!start || !end) return SHIPMENT_PERIOD_ERRORS.missing;
  const startDate = parseISO(start);
  const endDate = parseISO(end);
  if (!isValid(startDate) || !isValid(endDate)) {
    return SHIPMENT_PERIOD_ERRORS.invalidFormat;
  }
  const duration = endDate.getTime() - startDate.getTime();
  if (duration <= 0) return SHIPMENT_PERIOD_ERRORS.endNotAfterStart;
  if (duration < MIN_PERIOD_MS) return SHIPMENT_PERIOD_ERRORS.tooShort;
  if (duration > MAX_PERIOD_MS) return SHIPMENT_PERIOD_ERRORS.tooLong;
  return null;
}

const DATE_CONFLICT_REASON_LABELS: Record<string, string> = {
  equipment_unavailable: 'Оборудование недоступно на выбранный период'
};

export function conflictReasonLabel(reason: string): string {
  return DATE_CONFLICT_REASON_LABELS[reason] ?? reason;
}

/**
 * Header PATCH invalidation (AD-16/AD-19): shipment families, project and
 * clients lists plus the equipment history of every position of the shipment.
 */
export async function invalidateShipmentHeaderCaches(
  queryClient: QueryClient,
  projectId: number,
  shipmentId: number,
  equipmentIds: Iterable<number>
): Promise<void> {
  const invalidations = [
    queryClient.invalidateQueries({
      queryKey: queryKeys.shipment.bookings(projectId, shipmentId)
    }),
    queryClient.invalidateQueries({
      queryKey: queryKeys.shipment.detail(projectId, shipmentId)
    }),
    queryClient.invalidateQueries({
      queryKey: queryKeys.shipments.list(projectId)
    }),
    queryClient.invalidateQueries({
      queryKey: queryKeys.project.detail(projectId)
    }),
    queryClient.invalidateQueries({ queryKey: queryKeys.projects.all() }),
    queryClient.invalidateQueries({ queryKey: queryKeys.bookings.all() }),
    queryClient.invalidateQueries({ queryKey: queryKeys.clients.projects() })
  ];
  for (const equipmentId of new Set(equipmentIds)) {
    invalidations.push(
      queryClient.invalidateQueries({
        queryKey: queryKeys.equipment.history(equipmentId)
      })
    );
  }
  await Promise.all(invalidations);
}
