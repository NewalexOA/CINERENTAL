import type { ReactNode } from 'react';
import { act, renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { toast } from 'sonner';

import { clientsService } from '../../../../services/clients';
import { shipmentsService } from '../../../../services/shipments';
import { ShipmentStatus } from '../../../../types/project';
import type {
  ShipmentDateConflict,
  ShipmentWithBookings,
} from '../../../../types/shipment';
import { useShipmentHeaderEditor } from '../useShipmentHeaderEditor';

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
  },
}));

function makeShipment(
  overrides: Partial<ShipmentWithBookings> = {},
): ShipmentWithBookings {
  return {
    id: 101,
    project_id: 10,
    project_name: 'Шахты',
    number: 1,
    name: 'Отгрузка №1',
    contact_client_id: 1,
    contact_client_name: 'Черных Максим',
    start_date: '2026-05-10T09:00:00Z',
    end_date: '2026-05-17T12:00:00Z',
    status: ShipmentStatus.ACTIVE,
    notes: 'Заметки 1',
    bookings: [],
    ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeConflict(shipment: ShipmentWithBookings): ShipmentDateConflict {
  return {
    booking_id: 1,
    equipment_id: 100,
    current_start_date: shipment.start_date,
    current_end_date: shipment.end_date,
    requested_start_date: '2026-05-20T10:00:00Z',
    requested_end_date: '2026-05-22T12:00:00Z',
    reason: 'equipment_unavailable',
  };
}

function makeWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return function Wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(clientsService, 'getAll').mockResolvedValue([] as never);
});

describe('useShipmentHeaderEditor', () => {
  it('resets transient and field state when the shipment prop switches without unmounting', async () => {
    const first = makeShipment();
    const newStart = '2026-05-20T10:00:00Z';
    const newEnd = '2026-05-22T12:00:00Z';
    vi.spyOn(shipmentsService, 'update').mockResolvedValue({
      ...first,
      start_date: newStart,
      end_date: newEnd,
      date_conflicts: [makeConflict(first)],
    });
    const { result, rerender } = renderHook(
      ({ shipment }: { shipment: ShipmentWithBookings }) =>
        useShipmentHeaderEditor({ projectId: 10, shipment }),
      { initialProps: { shipment: first }, wrapper: makeWrapper() },
    );

    await act(async () => {
      await result.current.savePeriod(newStart, newEnd);
    });
    act(() => {
      result.current.setClientOpen(true);
    });
    expect(result.current.periodConflicts).toHaveLength(1);
    expect(result.current.clientOpen).toBe(true);

    const second = makeShipment({
      id: 102,
      number: 2,
      name: 'Отгрузка №2',
      notes: 'Заметки 2',
      contact_client_id: 2,
      contact_client_name: 'Иванова Анна',
      start_date: '2026-05-18T09:00:00Z',
      end_date: '2026-05-20T09:00:00Z',
    });
    rerender({ shipment: second });

    expect(result.current.name).toBe('Отгрузка №2');
    expect(result.current.notes).toBe('Заметки 2');
    expect(result.current.period).toEqual({
      start: second.start_date,
      end: second.end_date,
    });
    expect(result.current.contactId).toBe(2);
    expect(result.current.periodConflicts).toEqual([]);
    expect(result.current.clientOpen).toBe(false);
    expect(result.current.isFieldSaving('period')).toBe(false);
  });

  it('ignores a stale in-flight PATCH response after switching shipment', async () => {
    const first = makeShipment();
    const second = makeShipment({
      id: 102,
      number: 2,
      name: 'Отгрузка №2',
      notes: 'Заметки 2',
      contact_client_id: 2,
      contact_client_name: 'Иванова Анна',
    });
    const pending = deferred<ShipmentWithBookings>();
    const update = vi
      .spyOn(shipmentsService, 'update')
      .mockReturnValue(pending.promise);
    const { result, rerender } = renderHook(
      ({ shipment }: { shipment: ShipmentWithBookings }) =>
        useShipmentHeaderEditor({ projectId: 10, shipment }),
      { initialProps: { shipment: first }, wrapper: makeWrapper() },
    );

    let savePromise!: Promise<void>;
    act(() => {
      savePromise = result.current.saveName('Изменено у первой');
    });
    expect(result.current.isFieldSaving('name')).toBe(true);

    rerender({ shipment: second });
    expect(result.current.name).toBe('Отгрузка №2');
    expect(result.current.isFieldSaving('name')).toBe(false);

    await act(async () => {
      pending.resolve({ ...first, name: 'Изменено у первой' });
      await savePromise;
    });

    expect(update).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith(10, 101, {
      name: 'Изменено у первой',
    });
    expect(result.current.name).toBe('Отгрузка №2');
    expect(result.current.isFieldSaving('name')).toBe(false);
  });

  it('does not toast or roll back the current shipment when a stale PATCH fails', async () => {
    const first = makeShipment();
    const second = makeShipment({
      id: 102,
      number: 2,
      name: 'Отгрузка №2',
      notes: 'Заметки 2',
      contact_client_id: 2,
      contact_client_name: 'Иванова Анна',
    });
    const pending = deferred<ShipmentWithBookings>();
    vi.spyOn(shipmentsService, 'update').mockReturnValue(pending.promise);
    const { result, rerender } = renderHook(
      ({ shipment }: { shipment: ShipmentWithBookings }) =>
        useShipmentHeaderEditor({ projectId: 10, shipment }),
      { initialProps: { shipment: first }, wrapper: makeWrapper() },
    );

    let savePromise!: Promise<void>;
    act(() => {
      savePromise = result.current.saveNotes('Правка старой отгрузки');
    });
    rerender({ shipment: second });
    expect(result.current.notes).toBe('Заметки 2');

    await act(async () => {
      pending.reject(new Error('Старая отгрузка недоступна'));
      await savePromise;
    });

    expect(toast.error).not.toHaveBeenCalled();
    expect(result.current.notes).toBe('Заметки 2');
    expect(result.current.isFieldSaving('notes')).toBe(false);
  });

  it('ignores a stale in-flight period PATCH success after switching shipment', async () => {
    const first = makeShipment();
    const second = makeShipment({
      id: 102,
      number: 2,
      name: 'Отгрузка №2',
      notes: 'Заметки 2',
      contact_client_id: 2,
      contact_client_name: 'Иванова Анна',
      start_date: '2026-05-18T09:00:00Z',
      end_date: '2026-05-20T09:00:00Z',
    });
    const pending = deferred<ShipmentWithBookings>();
    const update = vi
      .spyOn(shipmentsService, 'update')
      .mockReturnValue(pending.promise);
    const { result, rerender } = renderHook(
      ({ shipment }: { shipment: ShipmentWithBookings }) =>
        useShipmentHeaderEditor({ projectId: 10, shipment }),
      { initialProps: { shipment: first }, wrapper: makeWrapper() },
    );
    const newStart = '2026-05-20T10:00:00Z';
    const newEnd = '2026-05-22T12:00:00Z';

    let savePromise!: Promise<void>;
    act(() => {
      savePromise = result.current.savePeriod(newStart, newEnd);
    });
    expect(result.current.isFieldSaving('period')).toBe(true);

    rerender({ shipment: second });
    expect(result.current.period).toEqual({
      start: second.start_date,
      end: second.end_date,
    });
    expect(result.current.isFieldSaving('period')).toBe(false);

    await act(async () => {
      pending.resolve({ ...first, start_date: newStart, end_date: newEnd });
      await savePromise;
    });

    expect(update).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith(10, 101, {
      start_date: newStart,
      end_date: newEnd,
    });
    expect(result.current.period).toEqual({
      start: second.start_date,
      end: second.end_date,
    });
    expect(result.current.isFieldSaving('period')).toBe(false);
    expect(toast.error).not.toHaveBeenCalled();
    expect(toast.warning).not.toHaveBeenCalled();
  });

  it('does not toast or roll back the current shipment when a stale period PATCH fails', async () => {
    const first = makeShipment();
    const second = makeShipment({
      id: 102,
      number: 2,
      name: 'Отгрузка №2',
      notes: 'Заметки 2',
      contact_client_id: 2,
      contact_client_name: 'Иванова Анна',
      start_date: '2026-05-18T09:00:00Z',
      end_date: '2026-05-20T09:00:00Z',
    });
    const pending = deferred<ShipmentWithBookings>();
    vi.spyOn(shipmentsService, 'update').mockReturnValue(pending.promise);
    const { result, rerender } = renderHook(
      ({ shipment }: { shipment: ShipmentWithBookings }) =>
        useShipmentHeaderEditor({ projectId: 10, shipment }),
      { initialProps: { shipment: first }, wrapper: makeWrapper() },
    );

    let savePromise!: Promise<void>;
    act(() => {
      savePromise = result.current.savePeriod(
        '2026-05-20T10:00:00Z',
        '2026-05-22T12:00:00Z',
      );
    });
    rerender({ shipment: second });
    expect(result.current.period).toEqual({
      start: second.start_date,
      end: second.end_date,
    });

    let rejection: unknown;
    savePromise.catch((error) => {
      rejection = error;
    });
    await act(async () => {
      pending.reject(new Error('Старая отгрузка недоступна'));
      await savePromise.catch(() => undefined);
    });

    expect(rejection).toBeInstanceOf(Error);
    expect(toast.error).not.toHaveBeenCalled();
    expect(toast.warning).not.toHaveBeenCalled();
    expect(result.current.period).toEqual({
      start: second.start_date,
      end: second.end_date,
    });
    expect(result.current.isFieldSaving('period')).toBe(false);
  });

  it('ignores a stale in-flight contact PATCH after switching shipment', async () => {
    const first = makeShipment();
    const second = makeShipment({
      id: 102,
      number: 2,
      name: 'Отгрузка №2',
      notes: 'Заметки 2',
      contact_client_id: 3,
      contact_client_name: 'Архивный Клиент',
      start_date: '2026-05-18T09:00:00Z',
      end_date: '2026-05-20T09:00:00Z',
    });
    const pending = deferred<ShipmentWithBookings>();
    const update = vi
      .spyOn(shipmentsService, 'update')
      .mockReturnValue(pending.promise);
    const { result, rerender } = renderHook(
      ({ shipment }: { shipment: ShipmentWithBookings }) =>
        useShipmentHeaderEditor({ projectId: 10, shipment }),
      { initialProps: { shipment: first }, wrapper: makeWrapper() },
    );

    act(() => {
      result.current.selectClient({ id: 2, name: 'Иванова Анна' });
    });
    expect(result.current.isFieldSaving('contact')).toBe(true);
    expect(result.current.contactId).toBe(2);

    rerender({ shipment: second });
    expect(result.current.contactId).toBe(3);
    expect(result.current.isFieldSaving('contact')).toBe(false);

    await act(async () => {
      pending.resolve({
        ...first,
        contact_client_id: 2,
        contact_client_name: 'Иванова Анна',
      });
      await pending.promise;
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(update).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith(10, 101, { contact_client_id: 2 });
    expect(result.current.contactId).toBe(3);
    expect(result.current.selectedClientName).toBe('Архивный Клиент');
    expect(result.current.isFieldSaving('contact')).toBe(false);
    expect(toast.error).not.toHaveBeenCalled();
  });
});
