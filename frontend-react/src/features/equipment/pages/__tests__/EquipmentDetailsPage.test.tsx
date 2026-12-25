import { fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import EquipmentDetailsPage from '../EquipmentDetailsPage';
import { Booking, BookingStatus, PaymentStatus } from '../../../../services/bookings';
import { categoriesService } from '../../../../services/categories';
import { equipmentService } from '../../../../services/equipment';
import { Equipment, EquipmentStatus } from '../../../../types/equipment';

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
  },
}));

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}

function makeEquipment(): Equipment {
  return {
    id: 42,
    name: 'Камера Sony',
    barcode: 'BC-42',
    category_id: 1,
    status: EquipmentStatus.AVAILABLE,
    replacement_cost: 1000,
  };
}

function makeBooking(overrides: Partial<Booking> = {}): Booking {
  return {
    id: 1,
    project_id: 7,
    project_name: 'Проект Альфа',
    shipment_id: 12,
    shipment_name: 'Отгрузка Омега',
    contact_client_id: 3,
    contact_client_name: 'Контакт Борис',
    client_id: 5,
    client_name: 'ООО Клиент',
    equipment_id: 42,
    equipment_name: 'Камера Sony',
    start_date: '2026-05-01T10:00:00Z',
    end_date: '2026-05-02T10:00:00Z',
    quantity: 1,
    total_amount: 0,
    booking_status: BookingStatus.ACTIVE,
    payment_status: PaymentStatus.PENDING,
    created_at: '2026-04-20T10:00:00Z',
    updated_at: '2026-04-20T10:00:00Z',
    ...overrides,
  };
}

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/equipment/42']}>
        <Routes>
          <Route path="/equipment/:id" element={<EquipmentDetailsPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('EquipmentDetailsPage', () => {
  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', ResizeObserverStub);
    vi.spyOn(equipmentService, 'getById').mockResolvedValue(makeEquipment());
    vi.spyOn(categoriesService, 'getAll').mockResolvedValue([]);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('shows project and shipment links and the latest contact in history', async () => {
    vi.spyOn(equipmentService, 'getBookings').mockResolvedValue([makeBooking()]);

    renderPage();

    const projectLink = await screen.findByRole('link', { name: 'Проект Альфа' });
    expect(projectLink).toHaveAttribute('href', '/projects/7');
    const shipmentLink = screen.getByRole('link', { name: 'Отгрузка Омега' });
    expect(shipmentLink).toHaveAttribute('href', '/projects/7/shipments/12');
    expect(screen.getByText('Контакт Борис')).toBeInTheDocument();
  });

  it('falls back to id labels and a dash when names are missing', async () => {
    vi.spyOn(equipmentService, 'getBookings').mockResolvedValue([
      makeBooking({
        project_name: null,
        shipment_name: null,
        contact_client_name: null,
      }),
    ]);

    renderPage();

    expect(await screen.findByRole('link', { name: 'Проект #7' })).toHaveAttribute(
      'href',
      '/projects/7',
    );
    expect(screen.getByRole('link', { name: 'Отгрузка #12' })).toHaveAttribute(
      'href',
      '/projects/7/shipments/12',
    );
    expect(screen.getByText('—')).toBeInTheDocument();
  });

  it('preserves sorting and filters by shipment name', async () => {
    vi.spyOn(equipmentService, 'getBookings').mockResolvedValue([
      makeBooking({
        id: 1,
        project_name: 'Проект Бета',
        shipment_name: 'Отгрузка Старая',
        booking_status: BookingStatus.COMPLETED,
        start_date: '2026-03-01T10:00:00Z',
        end_date: '2026-03-02T10:00:00Z',
      }),
      makeBooking({
        id: 2,
        project_name: 'Проект Альфа',
        shipment_name: 'Отгрузка Новая',
        booking_status: BookingStatus.ACTIVE,
        start_date: '2026-05-01T10:00:00Z',
        end_date: '2026-05-02T10:00:00Z',
      }),
    ]);

    renderPage();

    await screen.findByRole('link', { name: 'Проект Альфа' });
    const rows = screen.getAllByRole('row');
    expect(rows[1]).toHaveTextContent('Проект Альфа');
    expect(rows[2]).toHaveTextContent('Проект Бета');

    fireEvent.change(screen.getByPlaceholderText('Проект, отгрузка или контакт...'), {
      target: { value: 'Отгрузка Старая' },
    });

    expect(screen.queryByRole('link', { name: 'Проект Альфа' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Проект Бета' })).toBeInTheDocument();
  });

  it('filters history rows by the latest contact name', async () => {
    vi.spyOn(equipmentService, 'getBookings').mockResolvedValue([
      makeBooking({ id: 1, contact_client_name: 'Контакт Борис' }),
      makeBooking({ id: 2, contact_client_name: 'Контакт Вера' }),
    ]);

    renderPage();

    await screen.findByText('Контакт Борис');
    fireEvent.change(screen.getByPlaceholderText('Проект, отгрузка или контакт...'), {
      target: { value: 'Контакт Вера' },
    });

    expect(screen.getByText('Контакт Вера')).toBeInTheDocument();
    expect(screen.queryByText('Контакт Борис')).not.toBeInTheDocument();
  });

  it('shows empty and error states with a retry action for booking history', async () => {
    const getBookings = vi
      .spyOn(equipmentService, 'getBookings')
      .mockResolvedValue([]);
    renderPage();
    expect(await screen.findByText('Нет истории бронирований')).toBeInTheDocument();

    getBookings.mockRejectedValue(new Error('boom'));
    renderPage();
    expect(
      await screen.findByText('Не удалось загрузить историю бронирований'),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Повторить' }));
    expect(getBookings.mock.calls.length).toBeGreaterThanOrEqual(2);
  });
});
