import { describe, expect, it } from 'vitest';
import { ProjectPaymentStatus, ProjectStatus } from '@/types/project';
import {
  getProjectPaymentStatusPresentation,
  getProjectStatusPresentation,
} from '../statusPresentation';

describe('project status presentation', () => {
  it('uses one canonical tone per project status', () => {
    expect(getProjectStatusPresentation(ProjectStatus.DRAFT)).toEqual({
      label: 'Черновик',
      tone: 'neutral',
    });
    expect(getProjectStatusPresentation(ProjectStatus.ACTIVE)).toEqual({
      label: 'Активен',
      tone: 'success',
    });
    expect(getProjectStatusPresentation(ProjectStatus.COMPLETED)).toEqual({
      label: 'Завершен',
      tone: 'info',
    });
    expect(getProjectStatusPresentation(ProjectStatus.CANCELLED)).toEqual({
      label: 'Отменен',
      tone: 'neutral',
    });
  });

  it('falls back to a neutral tone for an unknown status', () => {
    expect(getProjectStatusPresentation('UNKNOWN')).toEqual({
      label: 'UNKNOWN',
      tone: 'neutral',
    });
  });

  it('maps payment statuses to tone and dot tokens', () => {
    expect(getProjectPaymentStatusPresentation(ProjectPaymentStatus.UNPAID)).toEqual({
      label: 'Не оплачен',
      tone: 'danger',
      dotClassName: 'bg-destructive',
    });
    expect(
      getProjectPaymentStatusPresentation(ProjectPaymentStatus.PARTIALLY_PAID),
    ).toEqual({
      label: 'Частично оплачен',
      tone: 'warning',
      dotClassName: 'bg-warning',
    });
    expect(getProjectPaymentStatusPresentation(ProjectPaymentStatus.PAID)).toEqual({
      label: 'Оплачен',
      tone: 'success',
      dotClassName: 'bg-success',
    });
  });
});
