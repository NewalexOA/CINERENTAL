import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { EquipmentHistoryPanel } from '../EquipmentHistoryPanel';
import { equipmentApi } from '../../../api/equipmentApi';
import { queryKeys } from '../../../../../lib/queryKeys';
import {
  BookingStatus,
  PaymentStatus,
} from '../../../../../services/bookings';
import type {
  EquipmentBooking,
  EquipmentTimelineEntry,
} from '../../../types/scanner.types';

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}

function makeBooking(overrides: Partial<EquipmentBooking> = {}): EquipmentBooking {
  return {
    id: 1,
    project_id: 7,
    project_name: 'Проект Альфа',
    shipment_id: 12,
    shipment_name: 'Отгрузка Омега',
    contact_client_id: 3,
    contact_client_name: 'Контакт Борис',
    client_id: 4,
    equipment_id: 5,
    equipment_name: 'Камера Sony',
    client_name: 'ООО Клиент',
    start_date: '2026-05-01T10:00:00Z',
    end_date: '2026-05-02T10:00:00Z',
    quantity: 1,
    total_amount: 1000,
    booking_status: BookingStatus.ACTIVE,
    payment_status: PaymentStatus.PENDING,
    created_at: '2026-04-20T10:00:00Z',
    updated_at: '2026-04-20T10:00:00Z',
    ...overrides,
  };
}

function makeTimeline(): EquipmentTimelineEntry[] {
  return [
    {
      id: 1,
      equipment_id: 5,
      status: 'AVAILABLE',
      previous_status: null,
      changed_at: '2026-04-20T10:00:00Z',
      changed_by: 'Менеджер',
      notes: null,
    },
  ];
}

function openBookingsTab() {
  const tab = screen.getByRole('tab', { name: 'История бронирований' });
  fireEvent.mouseDown(tab);
  fireEvent.click(tab);
}

function renderPanel(
  equipmentId: number | null,
  queryClient: QueryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  }),
  open = true,
) {
  return {
    queryClient,
    ...render(
      <QueryClientProvider client={queryClient}>
        <EquipmentHistoryPanel
          open={open}
          onOpenChange={() => {}}
          equipmentId={equipmentId}
          equipmentName="Камера Sony"
        />
      </QueryClientProvider>,
    ),
  };
}

describe('EquipmentHistoryPanel', () => {
  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', ResizeObserverStub);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('loads timeline and bookings through the equipment API and shares the history key', async () => {
    const getTimeline = vi
      .spyOn(equipmentApi, 'getTimeline')
      .mockResolvedValue(makeTimeline());
    const getBookings = vi
      .spyOn(equipmentApi, 'getBookings')
      .mockResolvedValue([makeBooking()]);
    const { queryClient } = renderPanel(5);

    await screen.findByText('Доступно');
    expect(getTimeline).toHaveBeenCalledWith(5);
    expect(getBookings).toHaveBeenCalledWith(5);

    openBookingsTab();

    const projectLink = await screen.findByRole('link', { name: 'Проект Альфа' });
    expect(projectLink).toHaveAttribute('href', '/projects/7');
    const shipmentLink = screen.getByRole('link', { name: 'Отгрузка Омега' });
    expect(shipmentLink).toHaveAttribute('href', '/projects/7/shipments/12');
    expect(screen.getByText('Контакт: Контакт Борис')).toBeInTheDocument();
    expect(screen.getByText('Клиент: ООО Клиент')).toBeInTheDocument();

    const cached = queryClient.getQueryCache().find({
      queryKey: queryKeys.equipment.history(5),
    });
    expect(cached).toBeDefined();
  });

  it('shows empty states when there is no history', async () => {
    vi.spyOn(equipmentApi, 'getTimeline').mockResolvedValue([]);
    vi.spyOn(equipmentApi, 'getBookings').mockResolvedValue([]);
    renderPanel(5);

    expect(await screen.findByText('История статусов отсутствует')).toBeInTheDocument();
    openBookingsTab();
    expect(
      await screen.findByText('История бронирований отсутствует'),
    ).toBeInTheDocument();
  });

  it('shows error states with retry actions', async () => {
    const getTimeline = vi
      .spyOn(equipmentApi, 'getTimeline')
      .mockRejectedValue(new Error('timeline failed'));
    const getBookings = vi
      .spyOn(equipmentApi, 'getBookings')
      .mockRejectedValue(new Error('bookings failed'));
    renderPanel(5);

    expect(
      await screen.findByText('Не удалось загрузить историю статусов'),
    ).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: 'Повторить' })[0]);
    await waitFor(() => expect(getTimeline.mock.calls.length).toBeGreaterThan(1));

    openBookingsTab();
    expect(
      await screen.findByText('Не удалось загрузить историю бронирований'),
    ).toBeInTheDocument();
    const retryButtons = screen.getAllByRole('button', { name: 'Повторить' });
    fireEvent.click(retryButtons[retryButtons.length - 1]);
    await waitFor(() => expect(getBookings.mock.calls.length).toBeGreaterThan(1));
  });

  it('keeps requests disabled when equipmentId is null', async () => {
    const getTimeline = vi.spyOn(equipmentApi, 'getTimeline');
    const getBookings = vi.spyOn(equipmentApi, 'getBookings');
    renderPanel(null);

    expect(screen.getByText('Оборудование не выбрано')).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(getTimeline).not.toHaveBeenCalled();
    expect(getBookings).not.toHaveBeenCalled();
  });

  it('keeps requests disabled while the panel is closed', async () => {
    const getTimeline = vi.spyOn(equipmentApi, 'getTimeline');
    const getBookings = vi.spyOn(equipmentApi, 'getBookings');
    renderPanel(5, undefined, false);

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(getTimeline).not.toHaveBeenCalled();
    expect(getBookings).not.toHaveBeenCalled();
  });

  it('renders safe fallbacks for missing names and contact', async () => {
    vi.spyOn(equipmentApi, 'getTimeline').mockResolvedValue([]);
    vi.spyOn(equipmentApi, 'getBookings').mockResolvedValue([
      makeBooking({
        project_name: null,
        shipment_name: '   ',
        contact_client_name: null,
      }),
    ]);
    renderPanel(5);
    openBookingsTab();

    const projectLink = await screen.findByRole('link', { name: 'Проект #7' });
    expect(projectLink).toHaveAttribute('href', '/projects/7');
    const shipmentLink = screen.getByRole('link', { name: 'Отгрузка #12' });
    expect(shipmentLink).toHaveAttribute('href', '/projects/7/shipments/12');
    expect(screen.getByText('Контакт: —')).toBeInTheDocument();
  });
});
