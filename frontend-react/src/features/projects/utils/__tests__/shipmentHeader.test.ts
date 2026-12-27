import { describe, expect, it } from 'vitest';

import {
  resolveShipmentPeriodChange,
  SHIPMENT_PERIOD_ERRORS,
  sameShipmentPeriod,
  validateShipmentHeaderPeriod,
} from '../shipmentHeader';

describe('shipmentHeader helpers', () => {
  it('compares periods by exact timestamp including seconds (AD-5 / AD-15)', () => {
    expect(
      sameShipmentPeriod(
        '2026-05-10T09:00:00.000Z',
        '2026-05-17T12:00:00.000Z',
        '2026-05-10T09:00:00Z',
        '2026-05-17T12:00:00Z',
      ),
    ).toBe(true);
    expect(
      sameShipmentPeriod(
        '2026-05-10T09:00:30.000Z',
        '2026-05-17T12:00:00.000Z',
        '2026-05-10T09:00:00.000Z',
        '2026-05-17T12:00:00.000Z',
      ),
    ).toBe(false);
    expect(
      sameShipmentPeriod(null, null, undefined, undefined),
    ).toBe(true);
    expect(
      sameShipmentPeriod('not-a-date', '2026-05-17T12:00:00Z', '2026-05-10T09:00:00Z', '2026-05-17T12:00:00Z'),
    ).toBe(false);
  });

  it('keeps stored seconds and reports no change for matching visible minutes', () => {
    expect(
      resolveShipmentPeriodChange(
        '2026-05-10T09:00:00.000Z',
        '2026-05-17T12:00:00.000Z',
        '2026-05-10T09:00:30.000Z',
        '2026-05-17T12:00:45.000Z',
      ),
    ).toEqual({
      start: '2026-05-10T09:00:30.000Z',
      end: '2026-05-17T12:00:45.000Z',
      changed: false,
    });
  });

  it('uses the changed start minute and preserves the seconds of the unchanged end', () => {
    const nextStart = '2026-05-11T10:00:00.000Z';
    const nextEnd = '2026-05-17T12:00:00.000Z';
    expect(validateShipmentHeaderPeriod(nextStart, nextEnd)).toBeNull();
    expect(
      resolveShipmentPeriodChange(
        nextStart,
        nextEnd,
        '2026-05-10T09:00:30.000Z',
        '2026-05-17T12:00:45.000Z',
      ),
    ).toEqual({
      start: nextStart,
      end: '2026-05-17T12:00:45.000Z',
      changed: true,
    });
  });

  it('preserves the seconds of the unchanged start when only the end changes', () => {
    const nextStart = '2026-05-10T09:00:00.000Z';
    const nextEnd = '2026-05-18T10:00:00.000Z';
    expect(validateShipmentHeaderPeriod(nextStart, nextEnd)).toBeNull();
    expect(
      resolveShipmentPeriodChange(
        nextStart,
        nextEnd,
        '2026-05-10T09:00:30.000Z',
        '2026-05-17T12:00:45.000Z',
      ),
    ).toEqual({
      start: '2026-05-10T09:00:30.000Z',
      end: nextEnd,
      changed: true,
    });
  });

  it('builds a new period when stored originals are null', () => {
    expect(
      resolveShipmentPeriodChange(
        '2026-05-10T09:00:00.000Z',
        '2026-05-17T12:00:00.000Z',
        null,
        null,
      ),
    ).toEqual({
      start: '2026-05-10T09:00:00.000Z',
      end: '2026-05-17T12:00:00.000Z',
      changed: true,
    });
  });

  it('returns distinct validation messages for each period error', () => {
    expect(validateShipmentHeaderPeriod(null, null)).toBe(
      SHIPMENT_PERIOD_ERRORS.missing,
    );
    expect(validateShipmentHeaderPeriod('not-a-date', '2026-05-17T12:00:00Z')).toBe(
      SHIPMENT_PERIOD_ERRORS.invalidFormat,
    );
    expect(
      validateShipmentHeaderPeriod(
        '2026-05-20T10:00:00Z',
        '2026-05-20T10:00:00Z',
      ),
    ).toBe(SHIPMENT_PERIOD_ERRORS.endNotAfterStart);
    expect(
      validateShipmentHeaderPeriod(
        '2026-05-20T10:00:00Z',
        '2026-05-20T10:30:00Z',
      ),
    ).toBe(SHIPMENT_PERIOD_ERRORS.tooShort);
    expect(
      validateShipmentHeaderPeriod(
        '2026-05-20T10:00:00Z',
        '2027-05-20T10:01:00Z',
      ),
    ).toBe(SHIPMENT_PERIOD_ERRORS.tooLong);
    expect(
      validateShipmentHeaderPeriod(
        '2026-05-20T10:00:00Z',
        '2026-05-20T11:00:00Z',
      ),
    ).toBeNull();
    expect(
      validateShipmentHeaderPeriod(
        '2026-05-20T10:00:00Z',
        '2027-05-20T10:00:00Z',
      ),
    ).toBeNull();
  });
});
