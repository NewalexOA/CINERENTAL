import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AxiosResponse } from 'axios';

import api from '../../lib/axios';
import { AcceptancePayload } from '../projects';
import { shipmentsService } from '../shipments';
import { ShipmentStatus } from '../../types/project';
import type { ShipmentWithBookings } from '../../types/shipment';

// The service imports the axios client's default export and calls `.post`.
vi.mock('../../lib/axios', () => ({
  default: { post: vi.fn() },
}));

const postMock = vi.mocked(api.post);

const SHIPMENT: ShipmentWithBookings = {
  id: 55,
  project_id: 10,
  number: 1,
  name: 'Отгрузка №1',
  contact_client_id: 1,
  start_date: '2026-05-10T09:00:00Z',
  end_date: '2026-05-17T12:00:00Z',
  status: ShipmentStatus.ACTIVE,
  bookings: [],
};

describe('shipmentsService.applyAcceptance', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('posts the acceptance payload to the nested shipment endpoint', async () => {
    postMock.mockResolvedValue({
      data: SHIPMENT,
    } as AxiosResponse<ShipmentWithBookings>);

    const payload: AcceptancePayload = {
      acceptance_date: '2026-05-17',
      accepted_booking_ids: [1, 2],
      reverted_booking_ids: [3],
    };

    const result = await shipmentsService.applyAcceptance(10, 55, payload);

    expect(postMock).toHaveBeenCalledTimes(1);
    expect(postMock).toHaveBeenCalledWith('/projects/10/shipments/55/acceptance', {
      acceptance_date: '2026-05-17',
      accepted_booking_ids: [1, 2],
      reverted_booking_ids: [3],
    });
    expect(result).toBe(SHIPMENT);
  });
});
