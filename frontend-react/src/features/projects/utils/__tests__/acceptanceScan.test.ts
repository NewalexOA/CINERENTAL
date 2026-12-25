import { describe, expect, it } from 'vitest';

import { Booking, BookingStatus, PaymentStatus } from '../../../../services/bookings';
import {
  classifyScanMatch,
  findProjectBookingMatches,
  type ScanMatchKind,
} from '../acceptanceScan';

function makeBooking(overrides: Partial<Booking> & Pick<Booking, 'id'>): Booking {
  return {
    project_id: 10,
    shipment_id: 101,
    client_id: 1,
    equipment_id: overrides.id * 100,
    start_date: '2026-05-10T09:00:00Z',
    end_date: '2026-05-20T09:00:00Z',
    actual_return_date: null,
    quantity: 1,
    total_amount: 1000,
    booking_status: BookingStatus.ACTIVE,
    payment_status: PaymentStatus.PENDING,
    created_at: '2026-05-01T09:00:00Z',
    updated_at: '2026-05-01T09:00:00Z',
    equipment_name: `Оборудование ${overrides.id}`,
    client_name: 'Клиент',
    barcode: `BC-${overrides.id}`,
    ...overrides,
  };
}

const ids = (bookings: Booking[]) => bookings.map((booking) => booking.id);
const noIds = new Set<number>();

describe('findProjectBookingMatches', () => {
  it('matches the barcode exactly, ignoring case and surrounding spaces', () => {
    const bookings = [
      makeBooking({ id: 1, barcode: 'ABC-123' }),
      makeBooking({ id: 2, barcode: 'ABC-1234' }),
      makeBooking({ id: 3, barcode: 'abc-123 ' }),
    ];

    expect(ids(findProjectBookingMatches(bookings, '  aBc-123 '))).toEqual([1, 3]);
    expect(ids(findProjectBookingMatches(bookings, 'ABC-123'))).toEqual([1, 3]);
  });

  it('returns nothing for an empty code, a missing barcode or a non-match', () => {
    const bookings = [
      makeBooking({ id: 1, barcode: undefined }),
      makeBooking({ id: 2, barcode: 'ABC-123' }),
    ];

    expect(findProjectBookingMatches(bookings, '')).toEqual([]);
    expect(findProjectBookingMatches(bookings, '   ')).toEqual([]);
    expect(findProjectBookingMatches(bookings, 'ABC')).toEqual([]);
    expect(findProjectBookingMatches([], 'ABC-123')).toEqual([]);
  });

  it('returns every booking when several share one barcode', () => {
    const bookings = [
      makeBooking({ id: 1, barcode: 'DUP-1' }),
      makeBooking({ id: 2, barcode: 'DUP-1' }),
      makeBooking({ id: 3, barcode: 'DUP-2' }),
    ];

    expect(ids(findProjectBookingMatches(bookings, 'dup-1'))).toEqual([1, 2]);
  });
});

describe('classifyScanMatch', () => {
  const classify = (booking: Booking, accepted: number[] = [], reverted: number[] = []) =>
    classifyScanMatch(booking, new Set(accepted), new Set(reverted));

  const cases: Array<[BookingStatus, ScanMatchKind]> = [
    [BookingStatus.ACTIVE, 'accept'],
    [BookingStatus.OVERDUE, 'accept'],
    [BookingStatus.COMPLETED, 'accept'],
    [BookingStatus.PENDING, 'unavailable'],
    [BookingStatus.CONFIRMED, 'unavailable'],
    [BookingStatus.CANCELLED, 'unavailable'],
  ];

  it.each(cases)('classifies a fresh %s booking as %s', (status, expected) => {
    expect(classify(makeBooking({ id: 1, booking_status: status }))).toBe(expected);
  });

  it('treats an unacceptable status as unavailable even with an acceptance date', () => {
    const booking = makeBooking({
      id: 1,
      booking_status: BookingStatus.CANCELLED,
      actual_return_date: '2026-05-15T00:00:00Z',
    });

    expect(classify(booking)).toBe('unavailable');
  });

  it('classifies a booking accepted in the database as a duplicate', () => {
    const booking = makeBooking({
      id: 1,
      booking_status: BookingStatus.COMPLETED,
      actual_return_date: '2026-05-15T00:00:00Z',
    });

    expect(classify(booking)).toBe('duplicate');
  });

  it('classifies a booking marked in this session as a duplicate', () => {
    expect(classify(makeBooking({ id: 1 }), [1])).toBe('duplicate');
  });

  it('classifies a booking queued for revert as a revert cancellation', () => {
    const booking = makeBooking({
      id: 1,
      booking_status: BookingStatus.COMPLETED,
      actual_return_date: '2026-05-15T00:00:00Z',
    });

    expect(classify(booking, [], [1])).toBe('revert-cancel');
  });

  it('keeps a session mark and a revert mark disjoint in classification', () => {
    const booking = makeBooking({ id: 1 });

    expect(classifyScanMatch(booking, noIds, new Set([1]))).toBe('accept');
    expect(classifyScanMatch(booking, new Set([1]), new Set([1]))).toBe('revert-cancel');
  });
});
