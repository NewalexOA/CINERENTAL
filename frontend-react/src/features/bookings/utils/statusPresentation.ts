import type { StatusTone } from '@/design-system/components/StatusBadge';
import { BookingStatus, PaymentStatus } from '@/services/bookings';

export interface BookingStatusPresentation {
  label: string;
  tone: StatusTone;
}

export const bookingStatusPresentation: Record<BookingStatus, BookingStatusPresentation> = {
  [BookingStatus.PENDING]: { label: 'Ожидает', tone: 'neutral' },
  [BookingStatus.CONFIRMED]: { label: 'Подтверждено', tone: 'info' },
  [BookingStatus.ACTIVE]: { label: 'Активно', tone: 'success' },
  [BookingStatus.COMPLETED]: { label: 'Завершено', tone: 'neutral' },
  [BookingStatus.CANCELLED]: { label: 'Отменено', tone: 'danger' },
  [BookingStatus.OVERDUE]: { label: 'Просрочено', tone: 'danger' },
};

export function getBookingStatusPresentation(
  status: BookingStatus | string,
): BookingStatusPresentation {
  return (
    bookingStatusPresentation[status as BookingStatus] ?? {
      label: status,
      tone: 'neutral',
    }
  );
}

export const paymentStatusPresentation: Record<PaymentStatus, BookingStatusPresentation> = {
  [PaymentStatus.PENDING]: { label: 'Не оплачен', tone: 'danger' },
  [PaymentStatus.PARTIAL]: { label: 'Частично оплачен', tone: 'warning' },
  [PaymentStatus.PAID]: { label: 'Оплачен', tone: 'success' },
  [PaymentStatus.REFUNDED]: { label: 'Возврат', tone: 'neutral' },
  [PaymentStatus.OVERDUE]: { label: 'Просрочено', tone: 'danger' },
};

export function getPaymentStatusPresentation(
  status: PaymentStatus | string,
): BookingStatusPresentation {
  return (
    paymentStatusPresentation[status as PaymentStatus] ?? {
      label: status,
      tone: 'neutral',
    }
  );
}
