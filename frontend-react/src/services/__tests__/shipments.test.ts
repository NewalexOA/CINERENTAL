import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AxiosResponse } from 'axios';
import api from '../../lib/axios';
import { shipmentsService } from '../shipments';

vi.mock('../../lib/axios', () => ({
  default: {
    get: vi.fn(),
    post: vi.fn(),
    patch: vi.fn(),
  },
}));

const getMock = vi.mocked(api.get);
const postMock = vi.mocked(api.post);
const patchMock = vi.mocked(api.patch);

describe('shipmentsService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('lists shipments via GET', async () => {
    getMock.mockResolvedValue({ data: [{ id: 1 }] } as AxiosResponse);
    const result = await shipmentsService.list(10);
    expect(getMock).toHaveBeenCalledWith('/projects/10/shipments');
    expect(result).toEqual([{ id: 1 }]);
  });

  it('creates a shipment via POST with payload', async () => {
    const payload = {
      name: 'Камера 1',
      contact_client_id: 2,
      start_date: '2026-05-10T09:00:00Z',
      end_date: '2026-05-12T12:00:00Z',
      description: 'Описание',
      notes: 'Заметки',
      bookings: [
        {
          equipment_id: 5,
          start_date: '2026-05-10T09:00:00Z',
          end_date: '2026-05-12T12:00:00Z',
          quantity: 1,
        },
      ],
    };
    postMock.mockResolvedValue({ data: { id: 55 } } as AxiosResponse);
    const result = await shipmentsService.create(10, payload);
    expect(postMock).toHaveBeenCalledWith('/projects/10/shipments', payload);
    expect(result).toEqual({ id: 55 });
  });

  it('gets one shipment by ID via GET', async () => {
    getMock.mockResolvedValue({ data: { id: 55 } } as AxiosResponse);
    const result = await shipmentsService.getById(10, 55);
    expect(getMock).toHaveBeenCalledWith('/projects/10/shipments/55');
    expect(result).toEqual({ id: 55 });
  });

  it('updates a shipment via PATCH with payload', async () => {
    const payload = { name: 'Название', description: 'Описание', notes: 'Заметки' };
    patchMock.mockResolvedValue({ data: { id: 55 } } as AxiosResponse);
    const result = await shipmentsService.update(10, 55, payload);
    expect(patchMock).toHaveBeenCalledWith('/projects/10/shipments/55', payload);
    expect(result).toEqual({ id: 55 });
  });

  it('gets shipment bookings via GET', async () => {
    getMock.mockResolvedValue({ data: [{ id: 1 }] } as AxiosResponse);
    const result = await shipmentsService.getBookings(10, 55);
    expect(getMock).toHaveBeenCalledWith('/projects/10/shipments/55/bookings');
    expect(result).toEqual([{ id: 1 }]);
  });

  it('gets paginated shipment bookings via GET with params', async () => {
    const params = {
      page: 2,
      size: 20,
      query: 'камера',
      category_id: 3,
      date_filter: 'different' as const,
    };
    getMock.mockResolvedValue({ data: { items: [] } } as AxiosResponse);
    const result = await shipmentsService.getBookingsPaginated(10, 55, params);
    expect(getMock).toHaveBeenCalledWith(
      '/projects/10/shipments/55/bookings/paginated',
      { params },
    );
    expect(result).toEqual({ items: [] });
  });

  it('builds the same-origin print URL under /api/v1', () => {
    expect(shipmentsService.getPrintUrl(10, 55)).toBe(
      '/api/v1/projects/10/shipments/55/print',
    );
  });
});
