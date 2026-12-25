import { isSameMinute, parseISO } from 'date-fns';
import {
  BookingCreate,
  BookingStatus,
  BookingUpdate
} from '../../../services/bookings';
import { CartEntry, isSerialized, resolveEntryDates } from './equipmentCart';
import { formatReturnDate } from './positionStatus';

/** Existing position fields required for merge decisions inside one shipment. */
export interface ExistingShipmentBooking {
  id: number;
  equipment_id: number;
  shipment_id?: number | null;
  actual_return_date?: string | null;
  booking_status: string;
  start_date: string;
  end_date: string;
  quantity: number;
}

/**
 * Bulk transfer of the staging cart into a project, porting the legacy
 * addEquipmentBatchToProject business rules:
 *
 * - each position books either its own period or the project period;
 * - serialized equipment is availability-checked and rejected on conflict;
 * - non-serialized equipment merges into a booking that already covers the
 *   same equipment over the same period, bumping its quantity;
 * - failures are collected per position instead of aborting the whole batch.
 */

export interface AvailabilityConflict {
  start_date?: string;
  end_date?: string;
  project_name?: string;
}

export interface BatchDeps {
  checkAvailability: (
    equipmentId: number,
    start: string,
    end: string
  ) => Promise<{ is_available: boolean; conflicts?: AvailabilityConflict[]; message?: string }>;
  createBooking: (data: BookingCreate) => Promise<unknown>;
  updateBooking: (bookingId: number, data: BookingUpdate) => Promise<unknown>;
}

export interface BatchInput {
  entries: CartEntry[];
  projectId: number;
  shipmentId: number;
  clientId: number;
  projectStart: string;
  projectEnd: string;
  existingBookings: ExistingShipmentBooking[];
  deps: BatchDeps;
}

export interface BatchError {
  /** The cart position that failed — lets the UI attach the reason to its row. */
  equipment_id: number;
  /** Human-readable reason, already formatted for display. */
  message: string;
}

export interface BatchResult {
  successCount: number;
  errorCount: number;
  errors: BatchError[];
}

function samePeriod(booking: ExistingShipmentBooking, start: string, end: string): boolean {
  try {
    return (
      isSameMinute(parseISO(booking.start_date), parseISO(start)) &&
      isSameMinute(parseISO(booking.end_date), parseISO(end))
    );
  } catch {
    return false;
  }
}

/** Conflict dates are instants from the API — show the Moscow calendar day. */
function conflictPeriod(start?: string, end?: string): string {
  const from = start ? formatReturnDate(start) : null;
  const to = end ? formatReturnDate(end) : null;
  return [from, to].filter(Boolean).join(' – ');
}

function describeConflicts(conflicts?: AvailabilityConflict[]): string {
  if (!conflicts?.length) return '';
  return conflicts
    .map((conflict) => {
      const period = conflictPeriod(conflict.start_date, conflict.end_date);
      return conflict.project_name ? `${period} (проект: ${conflict.project_name})` : period;
    })
    .filter(Boolean)
    .join('; ');
}

/**
 * Statuses a new issue must never merge into. COMPLETED and CANCELLED bookings
 * are history; an OVERDUE booking's return date is already in the past and no
 * longer describes a new issue, so a quantity bump would silently attach the
 * new units to a stale date — a separate booking is created instead.
 */
const NON_MERGEABLE_STATUSES: string[] = [
  BookingStatus.COMPLETED,
  BookingStatus.CANCELLED,
  BookingStatus.OVERDUE
];

export async function addEquipmentBatchToProject({
  entries,
  projectId,
  shipmentId,
  clientId,
  projectStart,
  projectEnd,
  existingBookings,
  deps
}: BatchInput): Promise<BatchResult> {
  let successCount = 0;
  const errors: BatchError[] = [];
  const shipmentBookings = existingBookings.filter(
    (booking) => booking.shipment_id === shipmentId
  );

  for (const entry of entries) {
    const { start, end } = resolveEntryDates(entry, projectStart, projectEnd);

    try {
      if (isSerialized(entry)) {
        const availability = await deps.checkAvailability(entry.equipment_id, start, end);

        if (!availability.is_available) {
          const conflicts = describeConflicts(availability.conflicts);
          errors.push({
            equipment_id: entry.equipment_id,
            message: conflicts
              ? `${entry.name}: недоступно на выбранные даты. Конфликты: ${conflicts}`
              : `${entry.name}: ${availability.message || 'недоступно на выбранные даты'}`
          });
          continue;
        }

        await deps.createBooking({
          project_id: projectId,
          shipment_id: shipmentId,
          client_id: clientId,
          equipment_id: entry.equipment_id,
          start_date: start,
          end_date: end,
          quantity: 1,
          total_amount: 0
        });
        successCount++;
        continue;
      }

      const mergeTarget = shipmentBookings.find(
        (booking) =>
          booking.equipment_id === entry.equipment_id &&
          !booking.actual_return_date &&
          !NON_MERGEABLE_STATUSES.includes(booking.booking_status) &&
          samePeriod(booking, start, end)
      );

      if (mergeTarget) {
        await deps.updateBooking(mergeTarget.id, {
          quantity: mergeTarget.quantity + entry.quantity,
          project_id: projectId,
          shipment_id: shipmentId
        });
      } else {
        await deps.createBooking({
          project_id: projectId,
          shipment_id: shipmentId,
          client_id: clientId,
          equipment_id: entry.equipment_id,
          start_date: start,
          end_date: end,
          quantity: entry.quantity,
          total_amount: 0
        });
      }
      successCount++;
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      errors.push({ equipment_id: entry.equipment_id, message: `${entry.name}: ${detail}` });
    }
  }

  return { successCount, errorCount: errors.length, errors };
}
