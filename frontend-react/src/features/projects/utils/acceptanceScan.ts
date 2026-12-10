import { Booking, BookingStatus } from '../../../services/bookings';

/**
 * Statuses the acceptance endpoint accepts. Everything else (PENDING,
 * CONFIRMED, CANCELLED) cannot be marked either by a button or by a scan.
 */
export const ACCEPTABLE_SCAN_STATUSES: BookingStatus[] = [
  BookingStatus.ACTIVE,
  BookingStatus.OVERDUE,
  BookingStatus.COMPLETED,
];

/** Which branch a scanned project booking takes. */
export type ScanMatchKind = 'unavailable' | 'revert-cancel' | 'duplicate' | 'accept';

/**
 * Project bookings whose barcode equals the scanned code exactly
 * (case-insensitive, trimmed on both sides).
 *
 * Returns every match, not the first: two bookings sharing one barcode are an
 * ambiguity the dialog must report instead of silently marking one of them.
 */
export function findProjectBookingMatches(bookings: Booking[], barcode: string): Booking[] {
  const normalized = barcode.trim().toLowerCase();
  if (!normalized) return [];

  return bookings.filter(
    (booking) =>
      typeof booking.barcode === 'string' &&
      booking.barcode.trim().toLowerCase() === normalized,
  );
}

/**
 * Classification of a matched booking, in the order of the story matrix:
 *
 *   1. an unacceptable status wins over everything — the row has no toggle;
 *   2. a booking accepted in the database or marked in this session is either
 *      a duplicate or, when queued for revert, a revert cancellation;
 *   3. otherwise the scan marks it as accepted.
 */
export function classifyScanMatch(
  booking: Booking,
  acceptedIds: Pick<ReadonlySet<number>, 'has'>,
  revertedIds: ReadonlySet<number>,
): ScanMatchKind {
  if (!ACCEPTABLE_SCAN_STATUSES.includes(booking.booking_status)) {
    return 'unavailable';
  }

  const isAcceptedInDb = Boolean(booking.actual_return_date);
  if (isAcceptedInDb || acceptedIds.has(booking.id)) {
    return revertedIds.has(booking.id) ? 'revert-cancel' : 'duplicate';
  }

  return 'accept';
}
