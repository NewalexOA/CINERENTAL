import { describe, expect, it } from 'vitest';
import { EquipmentStatus } from '@/types/equipment';
import {
  getEquipmentStatusPresentation,
  getRentalStatusPresentation,
} from '../statusPresentation';

describe('equipment status presentation', () => {
  it('uses one canonical tone per equipment status', () => {
    expect(getEquipmentStatusPresentation(EquipmentStatus.AVAILABLE)).toEqual({
      label: 'Доступно',
      tone: 'success',
    });
    expect(getEquipmentStatusPresentation(EquipmentStatus.RENTED)).toEqual({
      label: 'В аренде',
      tone: 'info',
    });
    expect(getEquipmentStatusPresentation(EquipmentStatus.MAINTENANCE)).toEqual({
      label: 'Обслуживание',
      tone: 'warning',
    });
    expect(getEquipmentStatusPresentation(EquipmentStatus.BROKEN)).toEqual({
      label: 'Сломано',
      tone: 'danger',
    });
    expect(getEquipmentStatusPresentation(EquipmentStatus.RETIRED)).toEqual({
      label: 'Списано',
      tone: 'neutral',
    });
  });

  it('maps rental statuses to the same tones', () => {
    expect(getRentalStatusPresentation('available')).toEqual({
      label: 'Свободен',
      tone: 'success',
    });
    expect(getRentalStatusPresentation('on-project')).toEqual({
      label: 'На проекте',
      tone: 'info',
    });
    expect(getRentalStatusPresentation('unavailable')).toEqual({
      label: 'Недоступен',
      tone: 'danger',
    });
  });

  it('falls back to a neutral tone for an unknown status', () => {
    expect(getEquipmentStatusPresentation('UNKNOWN')).toEqual({
      label: 'UNKNOWN',
      tone: 'neutral',
    });
  });
});
