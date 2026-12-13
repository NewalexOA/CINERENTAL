import type { StatusTone } from '@/design-system/components/StatusBadge';
import { EquipmentStatus, type RentalStatus } from '@/types/equipment';

export interface EquipmentStatusPresentation {
  label: string;
  tone: StatusTone;
}

export const equipmentStatusPresentation: Record<
  EquipmentStatus,
  EquipmentStatusPresentation
> = {
  [EquipmentStatus.AVAILABLE]: { label: 'Доступно', tone: 'success' },
  [EquipmentStatus.RENTED]: { label: 'В аренде', tone: 'info' },
  [EquipmentStatus.MAINTENANCE]: { label: 'Обслуживание', tone: 'warning' },
  [EquipmentStatus.BROKEN]: { label: 'Сломано', tone: 'danger' },
  [EquipmentStatus.RETIRED]: { label: 'Списано', tone: 'neutral' },
};

export function getEquipmentStatusPresentation(
  status: EquipmentStatus | string,
): EquipmentStatusPresentation {
  return (
    equipmentStatusPresentation[status as EquipmentStatus] ?? {
      label: status,
      tone: 'neutral',
    }
  );
}

export const rentalStatusPresentation: Record<RentalStatus, EquipmentStatusPresentation> = {
  available: { label: 'Свободен', tone: 'success' },
  'on-project': { label: 'На проекте', tone: 'info' },
  unavailable: { label: 'Недоступен', tone: 'danger' },
};

export function getRentalStatusPresentation(
  status: RentalStatus | string,
): EquipmentStatusPresentation {
  return (
    rentalStatusPresentation[status as RentalStatus] ?? {
      label: status,
      tone: 'neutral',
    }
  );
}
