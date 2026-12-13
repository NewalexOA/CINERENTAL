import { StatusBadge } from '@/design-system/components/StatusBadge';
import type { BookingStatus, PaymentStatus } from '@/services/bookings';
import {
  getBookingStatusPresentation,
  getPaymentStatusPresentation,
} from '../utils/statusPresentation';

interface BookingStatusBadgeProps {
  status: BookingStatus | string;
  className?: string;
}

export function BookingStatusBadge({ status, className }: BookingStatusBadgeProps) {
  const presentation = getBookingStatusPresentation(status);

  return (
    <StatusBadge tone={presentation.tone} className={className}>
      {presentation.label}
    </StatusBadge>
  );
}

interface BookingPaymentStatusBadgeProps {
  status: PaymentStatus | string;
  className?: string;
}

export function BookingPaymentStatusBadge({
  status,
  className,
}: BookingPaymentStatusBadgeProps) {
  const presentation = getPaymentStatusPresentation(status);

  return (
    <StatusBadge tone={presentation.tone} className={className}>
      {presentation.label}
    </StatusBadge>
  );
}
