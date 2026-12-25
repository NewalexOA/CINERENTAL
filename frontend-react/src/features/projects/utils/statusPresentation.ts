import type { StatusTone } from '@/design-system/components/StatusBadge';
import { ProjectPaymentStatus, ProjectStatus, ShipmentStatus } from '@/types/project';

export interface ProjectStatusPresentation {
  label: string;
  tone: StatusTone;
}

export const projectStatusPresentation: Record<ProjectStatus, ProjectStatusPresentation> = {
  [ProjectStatus.DRAFT]: { label: 'Черновик', tone: 'neutral' },
  [ProjectStatus.ACTIVE]: { label: 'Активен', tone: 'success' },
  [ProjectStatus.COMPLETED]: { label: 'Завершен', tone: 'info' },
  [ProjectStatus.CANCELLED]: { label: 'Отменен', tone: 'neutral' },
};

export function getProjectStatusPresentation(
  status: ProjectStatus | string,
): ProjectStatusPresentation {
  return (
    projectStatusPresentation[status as ProjectStatus] ?? {
      label: status,
      tone: 'neutral',
    }
  );
}

export const shipmentStatusPresentation: Record<ShipmentStatus, ProjectStatusPresentation> = {
  [ShipmentStatus.BOOKED]: { label: 'Бронь', tone: 'neutral' },
  [ShipmentStatus.ACTIVE]: { label: 'Активен', tone: 'success' },
  [ShipmentStatus.OVERDUE]: { label: 'Просрочено', tone: 'warning' },
  [ShipmentStatus.COMPLETED]: { label: 'Завершен', tone: 'info' },
  [ShipmentStatus.CANCELLED]: { label: 'Отменен', tone: 'neutral' },
};

export function getShipmentStatusPresentation(
  status: string,
): ProjectStatusPresentation {
  return (
    shipmentStatusPresentation[status as ShipmentStatus] ?? {
      label: status,
      tone: 'neutral',
    }
  );
}

/** Statuses whose dates and positions can still be edited. */
export function isShipmentMutableStatus(status: ShipmentStatus | string): boolean {
  return (
    status === ShipmentStatus.BOOKED ||
    status === ShipmentStatus.ACTIVE ||
    status === ShipmentStatus.OVERDUE
  );
}

export interface ProjectPaymentStatusPresentation extends ProjectStatusPresentation {
  dotClassName: string;
}

export const projectPaymentStatusPresentation: Record<
  ProjectPaymentStatus,
  ProjectPaymentStatusPresentation
> = {
  [ProjectPaymentStatus.UNPAID]: {
    label: 'Не оплачен',
    tone: 'danger',
    dotClassName: 'bg-destructive',
  },
  [ProjectPaymentStatus.PARTIALLY_PAID]: {
    label: 'Частично оплачен',
    tone: 'warning',
    dotClassName: 'bg-warning',
  },
  [ProjectPaymentStatus.PAID]: {
    label: 'Оплачен',
    tone: 'success',
    dotClassName: 'bg-success',
  },
};

export function getProjectPaymentStatusPresentation(
  status: ProjectPaymentStatus | string,
): ProjectPaymentStatusPresentation {
  return (
    projectPaymentStatusPresentation[status as ProjectPaymentStatus] ?? {
      label: status,
      tone: 'neutral',
      dotClassName: 'bg-muted-foreground',
    }
  );
}
