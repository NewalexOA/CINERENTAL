import { StatusBadge } from '@/design-system/components/StatusBadge';
import type { ProjectPaymentStatus, ProjectStatus } from '@/types/project';
import {
  getProjectPaymentStatusPresentation,
  getProjectStatusPresentation,
} from '../utils/statusPresentation';

interface ProjectStatusBadgeProps {
  status: ProjectStatus | string;
  className?: string;
}

export function ProjectStatusBadge({ status, className }: ProjectStatusBadgeProps) {
  const presentation = getProjectStatusPresentation(status);

  return (
    <StatusBadge tone={presentation.tone} className={className}>
      {presentation.label}
    </StatusBadge>
  );
}

interface ProjectPaymentStatusBadgeProps {
  status: ProjectPaymentStatus | string;
  className?: string;
}

export function ProjectPaymentStatusBadge({
  status,
  className,
}: ProjectPaymentStatusBadgeProps) {
  const presentation = getProjectPaymentStatusPresentation(status);

  return (
    <StatusBadge tone={presentation.tone} className={className}>
      {presentation.label}
    </StatusBadge>
  );
}
