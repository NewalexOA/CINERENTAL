import type { QueryClient } from '@tanstack/react-query';
import { isSameMinute, parseISO } from 'date-fns';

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

/** Period equality at minute precision, matching the shipment PATCH rule (AD-5). */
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
    Number.isNaN(fromA.getTime()) ||
    Number.isNaN(toA.getTime()) ||
    Number.isNaN(fromB.getTime()) ||
    Number.isNaN(toB.getTime())
  ) {
    return false;
  }
  return isSameMinute(fromA, fromB) && isSameMinute(toA, toB);
}

/** Inline period validation for the shipment PATCH. */
export function validateShipmentHeaderPeriod(
  start: string | null,
  end: string | null
): string | null {
  if (!start || !end) return 'Укажите обе даты периода отгрузки';
  if (!isValidShipmentPeriodRange(start, end)) {
    return 'Укажите корректный период отгрузки: от 1 часа до 365 дней';
  }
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
