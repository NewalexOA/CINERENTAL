import api from '../lib/axios';

export enum BookingStatus {
  PENDING = 'PENDING',
  CONFIRMED = 'CONFIRMED',
  ACTIVE = 'ACTIVE',
  COMPLETED = 'COMPLETED',
  CANCELLED = 'CANCELLED',
  OVERDUE = 'OVERDUE'
}

export enum PaymentStatus {
  PENDING = 'PENDING',
  PARTIAL = 'PARTIAL',
  PAID = 'PAID',
  REFUNDED = 'REFUNDED',
  OVERDUE = 'OVERDUE'
}

export interface Booking {
  id: number;
  project_id: number;
  shipment_id: number;
  contact_client_id?: number | null;
  client_id: number;
  equipment_id: number;
  start_date: string;
  end_date: string;
  /**
   * Acceptance date. Present in project responses (`GET /projects/{id}`) and
   * absent from `GET /api/v1/bookings` (`BookingResponse`), hence optional.
   */
  actual_return_date?: string | null;
  quantity: number;
  total_amount: number;
  booking_status: BookingStatus;
  payment_status: PaymentStatus;
  created_at: string;
  updated_at: string;
  // Flat structure fields from backend
  equipment_name: string;
  client_name: string;
  project_name?: string | null;
  shipment_name?: string | null;
  contact_client_name?: string | null;
  barcode?: string;
  category_name?: string;
  /** Category ancestry from root; primary ordering key of the print form. */
  sort_path?: number[];
  serial_number?: string;
  // Legacy nested structure (deprecated, kept for backwards compatibility)
  equipment?: {
    name: string;
    barcode: string;
    category_name?: string;
    serial_number?: string;
    replacement_cost: number;
  };
}

export interface BookingCreate {
  project_id: number;
  shipment_id: number;
  client_id?: number;
  equipment_id: number;
  start_date: string;
  end_date: string;
  quantity?: number;
  total_amount: number;
}

export interface BookingUpdate {
  start_date?: string;
  end_date?: string;
  quantity?: number;
  project_id?: number;
  shipment_id?: number;
}

export interface BookingSearchParams {
  page?: number;
  size?: number;
  query?: string;
  equipment_query?: string;
  booking_status?: BookingStatus;
  payment_status?: PaymentStatus;
  start_date?: string;
  end_date?: string;
  active_only?: boolean;
}

export interface PaginatedResponse<T> {
  items: T[];
  total: number;
  page: number;
  size: number;
  pages: number;
}

export const bookingsService = {
  getPaginated: async (params: BookingSearchParams) => {
    const response = await api.get<PaginatedResponse<Booking>>('/bookings/', { params });
    return response.data;
  },

  create: async (data: BookingCreate) => {
    const response = await api.post<Booking>('/bookings/', data);
    return response.data;
  },

  createBatch: async (data: Omit<BookingCreate, 'project_id' | 'shipment_id'>[], projectId: number, shipmentId: number) => {
    const response = await api.post('/bookings/batch', data, {
      params: { project_id: projectId, shipment_id: shipmentId },
    });
    return response.data;
  },

  update: async (id: number, data: BookingUpdate) => {
    const response = await api.put<Booking>(`/bookings/${id}`, data);
    return response.data;
  },

  delete: async (id: number) => {
    await api.delete(`/bookings/${id}`);
  }
};
