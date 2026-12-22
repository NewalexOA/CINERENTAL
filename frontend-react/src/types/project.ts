import { Client } from './client';
import { Booking } from '../services/bookings';

export enum ProjectStatus {
  DRAFT = 'DRAFT',
  ACTIVE = 'ACTIVE',
  COMPLETED = 'COMPLETED',
  CANCELLED = 'CANCELLED'
}

export enum ProjectPaymentStatus {
  UNPAID = 'UNPAID',
  PARTIALLY_PAID = 'PARTIALLY_PAID',
  PAID = 'PAID'
}

export enum ShipmentStatus {
  DRAFT = 'DRAFT',
  ACTIVE = 'ACTIVE',
  COMPLETED = 'COMPLETED',
  CANCELLED = 'CANCELLED'
}

export interface ShipmentSummary {
  id: number;
  number: number;
  name: string;
  contact_client_id: number;
  contact_client_name: string;
  start_date: string;
  end_date: string;
  status: ShipmentStatus;
}

export interface Project {
  id: number;
  name: string;
  description?: string;
  client_id: number;
  start_date: string | null;
  end_date: string | null;
  summary_start_date?: string | null;
  summary_end_date?: string | null;
  status: ProjectStatus;
  payment_status?: ProjectPaymentStatus;
  notes?: string;
  created_at?: string;
  updated_at?: string;
  // Relations & Joined Fields
  client_name?: string;
  client?: Client;
  bookings?: Booking[];
  shipments?: ShipmentSummary[];
  next_shipment_number?: number;
}

export interface ProjectBookingCreate {
  equipment_id: number;
  start_date: string;
  end_date: string;
  quantity?: number;
}

export interface ProjectCreate {
  name: string;
  client_id: number;
  start_date: string | null;
  end_date: string | null;
  description?: string;
  status?: ProjectStatus;
  notes?: string;
  bookings?: ProjectBookingCreate[];
}

export type ProjectUpdate = Partial<ProjectCreate> & {
  id: number;
};
