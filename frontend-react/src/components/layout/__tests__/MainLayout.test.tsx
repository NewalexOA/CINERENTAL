import { render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { MainLayout } from '../MainLayout';
import { healthService } from '../../../services/health';

vi.mock('../../../services/health', () => ({
  healthService: { get: vi.fn() },
}));

vi.mock('../../../design-system/theme/ThemeToggle', () => ({
  ThemeToggle: () => null,
}));

const getMock = vi.mocked(healthService.get);

function renderLayout() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/equipment']}>
        <Routes>
          <Route element={<MainLayout />}>
            <Route path="/equipment" element={<div>content</div>} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('MainLayout', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('shows the application version from the health endpoint in the sidebar footer', async () => {
    getMock.mockResolvedValue({
      status: 'Service is running',
      version: 'v0.18.0-beta.4',
    });

    renderLayout();

    expect(await screen.findByTestId('app-version')).toHaveTextContent(
      'v 0.18.0-beta.4',
    );
  });

  it('hides the version when the health lookup fails', async () => {
    getMock.mockRejectedValue(new Error('offline'));

    renderLayout();

    expect(await screen.findByText('content')).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.queryByTestId('app-version')).not.toBeInTheDocument();
  });

  it('does not show the Scanner navigation item', () => {
    getMock.mockResolvedValue({ status: 'Service is running', version: 'v1.0.0' });

    renderLayout();

    const navQueries = within(screen.getByRole('navigation'));
    expect(
      navQueries.getAllByRole('link').map((link) => link.getAttribute('aria-label')),
    ).toEqual(['Оборудование', 'Категории', 'Клиенты', 'Проекты']);
    expect(navQueries.queryByRole('link', { name: 'Сканер' })).not.toBeInTheDocument();
  });
});
