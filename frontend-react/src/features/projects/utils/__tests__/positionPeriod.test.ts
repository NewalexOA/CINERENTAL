import { describe, expect, it } from 'vitest';
import { ApiError } from '../../../../lib/axios';
import { AxiosError } from 'axios';
import {
  isDifferentFromShipmentPeriod,
  positionDateErrorMessage,
  POSITION_PERIOD_ERRORS,
  validatePositionPeriod,
} from '../positionPeriod';

describe('validatePositionPeriod', () => {
  it('requires both dates', () => {
    expect(validatePositionPeriod(null, null)).toBe(POSITION_PERIOD_ERRORS.missing);
    expect(
      validatePositionPeriod('2026-05-20T09:00:00Z', null),
    ).toBe(POSITION_PERIOD_ERRORS.missing);
  });

  it('rejects an unparseable date', () => {
    expect(
      validatePositionPeriod('not-a-date', '2026-05-20T09:00:00Z'),
    ).toBe(POSITION_PERIOD_ERRORS.invalidFormat);
  });

  it('rejects an end date that is not after the start date', () => {
    expect(
      validatePositionPeriod('2026-05-20T09:00:00Z', '2026-05-20T09:00:00Z'),
    ).toBe(POSITION_PERIOD_ERRORS.endNotAfterStart);
    expect(
      validatePositionPeriod('2026-05-21T09:00:00Z', '2026-05-20T09:00:00Z'),
    ).toBe(POSITION_PERIOD_ERRORS.endNotAfterStart);
  });

  it('enforces the one-hour minimum', () => {
    expect(
      validatePositionPeriod('2026-05-20T09:00:00Z', '2026-05-20T09:59:00Z'),
    ).toBe(POSITION_PERIOD_ERRORS.tooShort);
    expect(
      validatePositionPeriod('2026-05-20T09:00:00Z', '2026-05-20T10:00:00Z'),
    ).toBeNull();
  });

  it('enforces the 365-day maximum', () => {
    expect(
      validatePositionPeriod('2026-05-20T09:00:00Z', '2027-05-20T09:00:00Z'),
    ).toBeNull();
    expect(
      validatePositionPeriod('2026-05-20T09:00:00Z', '2027-05-20T09:01:00Z'),
    ).toBe(POSITION_PERIOD_ERRORS.tooLong);
  });
});

describe('isDifferentFromShipmentPeriod', () => {
  it('compares at minute precision', () => {
    expect(
      isDifferentFromShipmentPeriod(
        '2026-05-10T09:00:00Z',
        '2026-05-17T12:00:00Z',
        '2026-05-10T09:00:30Z',
        '2026-05-17T12:00:00Z',
      ),
    ).toBe(false);
  });

  it('returns true when either date differs', () => {
    expect(
      isDifferentFromShipmentPeriod(
        '2026-05-10T09:00:00Z',
        '2026-05-12T09:00:00Z',
        '2026-05-10T09:00:00Z',
        '2026-05-17T12:00:00Z',
      ),
    ).toBe(true);
  });

  it('returns false for an incomplete pair, matching SQL NULL semantics', () => {
    expect(
      isDifferentFromShipmentPeriod(
        '2026-05-10T09:00:00Z',
        null,
        '2026-05-10T09:00:00Z',
        '2026-05-17T12:00:00Z',
      ),
    ).toBe(false);
    expect(
      isDifferentFromShipmentPeriod(
        '2026-05-10T09:00:00Z',
        '2026-05-12T09:00:00Z',
        null,
        null,
      ),
    ).toBe(false);
  });
});

describe('positionDateErrorMessage', () => {
  it('maps availability conflicts, including 409 responses', () => {
    expect(
      positionDateErrorMessage(
        new ApiError('Equipment 100 is not available', 409, new AxiosError('Conflict')),
      ),
    ).toBe(POSITION_PERIOD_ERRORS.conflict);
    expect(positionDateErrorMessage(new Error('Equipment 100 is not available'))).toBe(
      POSITION_PERIOD_ERRORS.conflict,
    );
  });

  it('maps backend validation messages to Russian', () => {
    expect(
      positionDateErrorMessage(new Error('Dates of an accepted position cannot be changed')),
    ).toBe(POSITION_PERIOD_ERRORS.acceptedPosition);
    expect(
      positionDateErrorMessage(new Error('Dates of a closed position cannot be changed')),
    ).toBe(POSITION_PERIOD_ERRORS.closedPosition);
    expect(
      positionDateErrorMessage(
        new Error('Операция запрещена для отгрузки с ID 1 в статусе COMPLETED (shipment_status_forbidden)'),
      ),
    ).toBe(POSITION_PERIOD_ERRORS.closedShipment);
    expect(
      positionDateErrorMessage(new Error('Booking duration must be at least 1 hour(s)')),
    ).toBe(POSITION_PERIOD_ERRORS.tooShort);
    expect(
      positionDateErrorMessage(new Error('Booking duration cannot exceed 365 days')),
    ).toBe(POSITION_PERIOD_ERRORS.tooLong);
  });

  it('keeps a generic error message and falls back when none is present', () => {
    expect(positionDateErrorMessage(new Error('Сервер недоступен'))).toBe(
      'Сервер недоступен',
    );
    expect(positionDateErrorMessage(undefined)).toBe(POSITION_PERIOD_ERRORS.fallback);
  });
});
