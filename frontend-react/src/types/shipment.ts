import { ProjectBookingCreate, ShipmentStatus } from './project';

export interface Shipment {
  id: number;
  project_id: number;
  project_name?: string;
  number: number;
  name: string;
  contact_client_id: number;
  contact_client_name?: string;
  start_date: string;
  end_date: string;
  status: ShipmentStatus;
  description?: string | null;
  notes?: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface ShipmentDateConflict {
  booking_id: number;
  equipment_id: number;
  current_start_date: string;
  current_end_date: string;
  requested_start_date: string;
  requested_end_date: string;
  reason: string;
}

export interface ShipmentWithBookings extends Shipment {
  bookings: ShipmentBooking[];
  date_conflicts?: ShipmentDateConflict[];
}

export interface ShipmentCreate {
  name?: string;
  contact_client_id?: number;
  start_date?: string | null;
  end_date?: string | null;
  description?: string | null;
  notes?: string | null;
  bookings: ProjectBookingCreate[];
}

export interface ShipmentUpdate {
  name?: string;
  description?: string | null;
  notes?: string | null;
  contact_client_id?: number;
  status?: ShipmentStatus;
  start_date?: string;
  end_date?: string;
}

export interface ShipmentBookingSearchParams {
  page?: number;
  size?: number;
  query?: string;
  category_id?: number;
  date_filter?: 'all' | 'different' | 'matching';
}

export interface ShipmentBooking {
  id: number;
  project_id?: number;
  project_name?: string;
  shipment_id?: number;
  shipment_name?: string;
  contact_client_id?: number | null;
  contact_client_name?: string | null;
  equipment_id: number;
  equipment_name: string;
  equipment_description?: string | null;
  serial_number?: string;
  barcode?: string;
  category_name?: string;
  category_id?: number;
  sort_path?: number[];
  start_date: string;
  end_date: string;
  actual_return_date?: string | null;
  booking_status: string;
  payment_status?: string;
  quantity: number;
  has_different_dates?: boolean;
}

export { ShipmentStatus };
