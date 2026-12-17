import { StatusBadge } from '@/design-system/components/StatusBadge';
import type { EquipmentStatus } from '@/types/equipment';
import { getEquipmentStatusPresentation } from '../utils/statusPresentation';

interface EquipmentStatusBadgeProps {
  status: EquipmentStatus | string;
  className?: string;
}

export function EquipmentStatusBadge({ status, className }: EquipmentStatusBadgeProps) {
  const presentation = getEquipmentStatusPresentation(status);

  return (
    <StatusBadge tone={presentation.tone} className={className}>
      {presentation.label}
    </StatusBadge>
  );
}
