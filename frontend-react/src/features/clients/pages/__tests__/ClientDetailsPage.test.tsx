import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import ClientDetailsPage from '../ClientDetailsPage';
import { clientsService } from '@/services/clients';
import { projectsService } from '@/services/projects';
import { ProjectStatus } from '@/types/project';

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}

function project(overrides: Record<string, unknown> = {}) {
  return {
    id: 1,
    name: 'Проект',
    client_id: 1,
    start_date: '2026-05-10T09:00:00Z',
    end_date: '2026-05-17T12:00:00Z',
    summary_start_date: '2026-05-12T09:00:00Z',
    summary_end_date: '2026-05-15T12:00:00Z',
    status: ProjectStatus.ACTIVE,
    ...overrides,
  };
}

function renderPage(items: unknown[]) {
  vi.spyOn(clientsService, 'getById').mockResolvedValue({
    id: 1,
    name: 'Клиент',
    created_at: '2026-05-01T09:00:00Z',
  } as never);
  vi.spyOn(projectsService, 'getPaginated').mockResolvedValue({
    items,
    total: items.length,
    page: 1,
    size: 100,
    pages: 1,
  } as never);
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/clients/1']}>
        <Routes>
          <Route path="/clients/:id" element={<ClientDetailsPage />} />
          <Route path="/projects/:id" element={<div>project route</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeAll(() => {
  globalThis.ResizeObserver = ResizeObserverStub as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView = () => {};
});

beforeEach(() => {
  vi.restoreAllMocks();
});

describe('ClientDetailsPage projects tab dates', () => {
  it('shows summary dates, planned fallback and a dash', async () => {
    renderPage([
      project(),
      project({
        id: 2,
        name: 'Без сводного',
        summary_start_date: null,
        summary_end_date: null,
      }),
      project({
        id: 3,
        name: 'Без дат',
        start_date: null,
        end_date: null,
        summary_start_date: null,
        summary_end_date: null,
      }),
    ]);
    await screen.findByText('Клиент');

    expect(await screen.findByText('12.05.2026 - 15.05.2026')).toBeInTheDocument();
    expect(screen.getByText('10.05.2026 - 17.05.2026')).toBeInTheDocument();
    expect(screen.getByText('—')).toBeInTheDocument();
  });

  it('loads the projects tab through /projects/paginated with this client_id once', async () => {
    renderPage([project({ id: 11, name: 'Проект клиента' })]);
    await screen.findByText('Клиент');

    expect(projectsService.getPaginated).toHaveBeenCalledTimes(1);
    expect(projectsService.getPaginated).toHaveBeenCalledWith({
      client_id: 1,
      size: 100,
    });
    expect(await screen.findAllByText('Проект клиента')).toHaveLength(1);
  });

  it('deduplicates a project matched by several shipments in the response', async () => {
    renderPage([
      project({ id: 11, name: 'Проект с двумя отгрузками' }),
      project({ id: 11, name: 'Проект с двумя отгрузками' }),
      project({ id: 12, name: 'Другой проект' }),
    ]);
    await screen.findByText('Клиент');

    expect(projectsService.getPaginated).toHaveBeenCalledTimes(1);
    expect(await screen.findAllByText('Проект с двумя отгрузками')).toHaveLength(1);
    expect(screen.getAllByText('Другой проект')).toHaveLength(1);
  });
});
