import { isSameMinute, isValid, parseISO } from 'date-fns';

/** Backend booking duration bounds: 1 hour .. 365 days. */
export const POSITION_MIN_DURATION_MS = 60 * 60 * 1000;
export const POSITION_MAX_DURATION_MS = 365 * 24 * 60 * 60 * 1000;

export const POSITION_PERIOD_ERRORS = {
  missing: 'Укажите обе даты периода позиции',
  invalidFormat: 'Некорректный формат даты',
  endNotAfterStart: 'Дата окончания должна быть позже даты начала',
  tooShort: 'Минимальная длительность периода позиции — 1 час',
  tooLong: 'Максимальная длительность периода позиции — 365 дней',
  conflict: 'Оборудование недоступно на выбранный период',
  acceptedPosition: 'Даты принятой позиции изменить нельзя',
  closedPosition: 'Даты закрытой позиции изменить нельзя',
  closedShipment:
    'Даты позиций завершённой или отменённой отгрузки изменить нельзя',
  fallback: 'Ошибка обновления дат позиции',
} as const;

/**
 * Validates a per-position booking period against the backend booking rules:
 * both dates present, end after start, duration from 1 hour to 365 days.
 */
export function validatePositionPeriod(
  start: string | null,
  end: string | null,
): string | null {
  if (!start || !end) return POSITION_PERIOD_ERRORS.missing;

  const from = parseISO(start);
  const to = parseISO(end);
  if (!isValid(from) || !isValid(to)) {
    return POSITION_PERIOD_ERRORS.invalidFormat;
  }

  const duration = to.getTime() - from.getTime();
  if (duration <= 0) return POSITION_PERIOD_ERRORS.endNotAfterStart;
  if (duration < POSITION_MIN_DURATION_MS) return POSITION_PERIOD_ERRORS.tooShort;
  if (duration > POSITION_MAX_DURATION_MS) return POSITION_PERIOD_ERRORS.tooLong;

  return null;
}

/** Minute-precision comparison, matching the backend `has_different_dates` rule. */
export function isDifferentFromShipmentPeriod(
  start: string | null | undefined,
  end: string | null | undefined,
  shipmentStart: string | null | undefined,
  shipmentEnd: string | null | undefined,
): boolean {
  if (!start || !end || !shipmentStart || !shipmentEnd) {
    // Matches the backend SQL `has_different_dates` expression: a NULL operand
    // makes the comparison NULL, so the row is not matched as "different".
    return false;
  }
  const from = parseISO(start);
  const to = parseISO(end);
  const shipFrom = parseISO(shipmentStart);
  const shipTo = parseISO(shipmentEnd);
  if (
    !isValid(from) ||
    !isValid(to) ||
    !isValid(shipFrom) ||
    !isValid(shipTo)
  ) {
    return true;
  }
  return !(isSameMinute(from, shipFrom) && isSameMinute(to, shipTo));
}

function errorStatus(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null || !('status' in error)) {
    return undefined;
  }
  const status = (error as { status?: unknown }).status;
  return typeof status === 'number' ? status : undefined;
}

/** Maps backend booking-update errors to clear user-facing messages. */
export function positionDateErrorMessage(error: unknown): string {
  const message =
    error instanceof Error && error.message ? error.message : '';

  if (errorStatus(error) === 409 || /not available/i.test(message)) {
    return POSITION_PERIOD_ERRORS.conflict;
  }
  if (/accepted position/i.test(message)) {
    return POSITION_PERIOD_ERRORS.acceptedPosition;
  }
  if (/closed position/i.test(message)) {
    return POSITION_PERIOD_ERRORS.closedPosition;
  }
  if (/shipment_status_forbidden/i.test(message)) {
    return POSITION_PERIOD_ERRORS.closedShipment;
  }
  if (/duration must be at least/i.test(message)) {
    return POSITION_PERIOD_ERRORS.tooShort;
  }
  if (/duration cannot exceed/i.test(message)) {
    return POSITION_PERIOD_ERRORS.tooLong;
  }
  if (/Start date must be earlier/i.test(message)) {
    return POSITION_PERIOD_ERRORS.endNotAfterStart;
  }

  return message || POSITION_PERIOD_ERRORS.fallback;
}
