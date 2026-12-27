import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

import BookingsPage from '../BookingsPage';
import {
  Booking,
  BookingStatus,
  PaymentStatus,
  bookingsService,
} from '../../../../services/bookings';

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}

vi.stubGlobal('ResizeObserver', ResizeObserverStub);

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <BookingsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function makeBooking(overrides: Partial<Booking> = {}): Booking {
  return {
    id: 1,
    project_id: 7,
    shipment_id: 12,
    contact_client_id: 3,
    contact_client_name: 'Иван Контакт',
    client_id: 5,
    equipment_id: 9,
    start_date: '2026-05-01T10:00:00Z',
    end_date: '2026-05-02T10:00:00Z',
    quantity: 1,
    total_amount: 0,
    booking_status: BookingStatus.ACTIVE,
    payment_status: PaymentStatus.PENDING,
    created_at: '2026-04-20T10:00:00Z',
    updated_at: '2026-04-20T10:00:00Z',
    equipment_name: 'Камера Sony',
    client_name: 'ООО Клиент',
    project_name: 'Проект Альфа',
    shipment_name: 'Отгрузка Омега',
    ...overrides,
  };
}

function mockPage(items: Booking[]) {
  vi.spyOn(bookingsService, 'getPaginated').mockResolvedValue({
    items,
    total: items.length,
    page: 1,
    size: 20,
    pages: 1,
  });
}

describe('BookingsPage', () => {
  it('shows an explicit error with a retry action instead of an empty result', async () => {
    vi.spyOn(bookingsService, 'getPaginated').mockRejectedValue(new Error('boom'));

    renderPage();

    expect(await screen.findByText('Не удалось загрузить бронирования')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Повторить' })).toBeInTheDocument();
    expect(screen.queryByText(/Всего:/)).not.toBeInTheDocument();
    expect(screen.queryByText('Бронирования не найдены')).not.toBeInTheDocument();
  });

  it('shows separate project and shipment links for each booking', async () => {
    mockPage([makeBooking()]);

    renderPage();

    const projectLink = await screen.findByRole('link', { name: 'Проект Альфа' });
    expect(projectLink).toHaveAttribute('href', '/projects/7');
    const shipmentLink = screen.getByRole('link', { name: 'Отгрузка Омега' });
    expect(shipmentLink).toHaveAttribute('href', '/projects/7/shipments/12');
    expect(screen.getByText('Иван Контакт')).toBeInTheDocument();
  });

  it('falls back to id-based link labels when names are absent', async () => {
    mockPage([
      makeBooking({
        id: 2,
        project_id: 8,
        shipment_id: 13,
        project_name: null,
        shipment_name: '',
      }),
    ]);

    renderPage();

    expect(await screen.findByRole('link', { name: 'Проект #8' })).toHaveAttribute(
      'href',
      '/projects/8',
    );
    expect(screen.getByRole('link', { name: 'Отгрузка #13' })).toHaveAttribute(
      'href',
      '/projects/8/shipments/13',
    );
  });
});
