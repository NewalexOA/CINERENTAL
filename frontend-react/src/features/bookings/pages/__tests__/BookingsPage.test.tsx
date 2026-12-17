import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';

import BookingsPage from '../BookingsPage';
import { bookingsService } from '../../../../services/bookings';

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
      <BookingsPage />
    </QueryClientProvider>,
  );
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
});
