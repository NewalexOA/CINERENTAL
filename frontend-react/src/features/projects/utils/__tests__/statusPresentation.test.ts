import { describe, expect, it } from 'vitest';
import { ProjectPaymentStatus, ProjectStatus, ShipmentStatus } from '@/types/project';
import {
  getProjectPaymentStatusPresentation,
  getProjectStatusPresentation,
  getShipmentStatusPresentation,
  isShipmentMutableStatus,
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

describe('shipment status presentation', () => {
  it('maps every lifecycle status to its Russian label and tone', () => {
    expect(getShipmentStatusPresentation(ShipmentStatus.BOOKED)).toEqual({
      label: 'Бронь',
      tone: 'neutral',
    });
    expect(getShipmentStatusPresentation(ShipmentStatus.ACTIVE)).toEqual({
      label: 'Активен',
      tone: 'success',
    });
    expect(getShipmentStatusPresentation(ShipmentStatus.OVERDUE)).toEqual({
      label: 'Просрочено',
      tone: 'warning',
    });
    expect(getShipmentStatusPresentation(ShipmentStatus.COMPLETED)).toEqual({
      label: 'Завершен',
      tone: 'info',
    });
    expect(getShipmentStatusPresentation(ShipmentStatus.CANCELLED)).toEqual({
      label: 'Отменен',
      tone: 'neutral',
    });
  });

  it('falls back to a neutral tone for an unknown shipment status', () => {
    expect(getShipmentStatusPresentation('UNKNOWN')).toEqual({
      label: 'UNKNOWN',
      tone: 'neutral',
    });
  });

  it('allows date and position edits only for BOOKED, ACTIVE and OVERDUE', () => {
    expect(isShipmentMutableStatus(ShipmentStatus.BOOKED)).toBe(true);
    expect(isShipmentMutableStatus(ShipmentStatus.ACTIVE)).toBe(true);
    expect(isShipmentMutableStatus(ShipmentStatus.OVERDUE)).toBe(true);
    expect(isShipmentMutableStatus(ShipmentStatus.COMPLETED)).toBe(false);
    expect(isShipmentMutableStatus(ShipmentStatus.CANCELLED)).toBe(false);
  });
});
