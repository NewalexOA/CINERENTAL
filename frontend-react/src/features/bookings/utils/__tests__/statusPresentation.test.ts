import { describe, expect, it } from 'vitest';
import { BookingStatus, PaymentStatus } from '@/services/bookings';
import {
  getBookingStatusPresentation,
  getPaymentStatusPresentation,
} from '../statusPresentation';

describe('booking status presentation', () => {
  it('uses one canonical tone per booking status', () => {
    expect(getBookingStatusPresentation(BookingStatus.PENDING).tone).toBe('neutral');
    expect(getBookingStatusPresentation(BookingStatus.CONFIRMED).tone).toBe('info');
    expect(getBookingStatusPresentation(BookingStatus.ACTIVE).tone).toBe('success');
    expect(getBookingStatusPresentation(BookingStatus.COMPLETED).tone).toBe('neutral');
    expect(getBookingStatusPresentation(BookingStatus.CANCELLED).tone).toBe('danger');
    expect(getBookingStatusPresentation(BookingStatus.OVERDUE).tone).toBe('danger');
  });

  it('labels unpaid and partially paid bookings explicitly', () => {
    expect(getPaymentStatusPresentation(PaymentStatus.PENDING)).toEqual({
      label: 'Не оплачен',
      tone: 'danger',
    });
    expect(getPaymentStatusPresentation(PaymentStatus.PARTIAL)).toEqual({
      label: 'Частично оплачен',
      tone: 'warning',
    });
    expect(getPaymentStatusPresentation(PaymentStatus.PAID)).toEqual({
      label: 'Оплачен',
      tone: 'success',
    });
  });

  it('falls back to a neutral tone for an unknown status', () => {
    expect(getPaymentStatusPresentation('UNKNOWN')).toEqual({
      label: 'UNKNOWN',
      tone: 'neutral',
    });
  });
});
