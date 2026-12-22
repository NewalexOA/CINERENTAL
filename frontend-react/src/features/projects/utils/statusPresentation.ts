import type { StatusTone } from '@/design-system/components/StatusBadge';
import { ProjectPaymentStatus, ProjectStatus } from '@/types/project';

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

/** Shipments reuse the same four statuses and their presentation. */
export function getShipmentStatusPresentation(
  status: string,
): ProjectStatusPresentation {
  return getProjectStatusPresentation(status);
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
