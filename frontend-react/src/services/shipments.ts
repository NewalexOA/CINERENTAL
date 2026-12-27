import api from '../lib/axios';
import {
  Shipment,
  ShipmentBooking,
  ShipmentBookingSearchParams,
  ShipmentCreate,
  ShipmentUpdate,
  ShipmentWithBookings,
} from '../types/shipment';
import { AcceptancePayload, PaginatedResponse } from './projects';

export const shipmentsService = {
  list: async (projectId: number) => {
    const response = await api.get<Shipment[]>(`/projects/${projectId}/shipments`);
    return response.data;
  },

  create: async (projectId: number, data: ShipmentCreate) => {
    const response = await api.post<ShipmentWithBookings>(
      `/projects/${projectId}/shipments`,
      data,
    );
    return response.data;
  },

  getById: async (projectId: number, shipmentId: number) => {
    const response = await api.get<ShipmentWithBookings>(
      `/projects/${projectId}/shipments/${shipmentId}`,
    );
    return response.data;
  },

  update: async (projectId: number, shipmentId: number, data: ShipmentUpdate) => {
    const response = await api.patch<ShipmentWithBookings>(
      `/projects/${projectId}/shipments/${shipmentId}`,
      data,
    );
    return response.data;
  },

  delete: async (projectId: number, shipmentId: number) => {
    const response = await api.delete<boolean>(
      `/projects/${projectId}/shipments/${shipmentId}`,
    );
    return response.data;
  },

  getBookings: async (projectId: number, shipmentId: number) => {
    const response = await api.get<ShipmentBooking[]>(
      `/projects/${projectId}/shipments/${shipmentId}/bookings`,
    );
    return response.data;
  },

  getBookingsPaginated: async (
    projectId: number,
    shipmentId: number,
    params: ShipmentBookingSearchParams = {},
  ) => {
    const response = await api.get<PaginatedResponse<ShipmentBooking>>(
      `/projects/${projectId}/shipments/${shipmentId}/bookings/paginated`,
      { params },
    );
    return response.data;
  },

  getPrintUrl: (projectId: number, shipmentId: number) =>
    `/api/v1/projects/${projectId}/shipments/${shipmentId}/print`,

  applyAcceptance: async (
    projectId: number,
    shipmentId: number,
    payload: AcceptancePayload,
  ) => {
    const response = await api.post<ShipmentWithBookings>(
      `/projects/${projectId}/shipments/${shipmentId}/acceptance`,
      payload,
    );
    return response.data;
  },
};
