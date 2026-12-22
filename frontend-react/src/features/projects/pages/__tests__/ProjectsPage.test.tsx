import { fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import ProjectsPage from '../ProjectsPage';
import { projectsService } from '../../../../services/projects';
import { ProjectStatus } from '../../../../types/project';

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
    client_name: 'Клиент',
    start_date: '2026-05-10T12:00:00Z',
    end_date: '2026-05-17T12:00:00Z',
    summary_start_date: null,
    summary_end_date: null,
    status: ProjectStatus.ACTIVE,
    payment_status: 'UNPAID',
    ...overrides,
  };
}

function renderPage(items: unknown[]) {
  vi.spyOn(projectsService, 'getPaginated').mockResolvedValue({
    items,
    total: items.length,
    page: 1,
    size: 20,
    pages: 1,
  } as never);
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/projects']}>
        <Routes>
          <Route path="/projects" element={<ProjectsPage />} />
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
  localStorage.clear();
});

describe('ProjectsPage project period display', () => {
  it('shows summary period, planned fallback and a dash in the table', async () => {
    renderPage([
      project({
        id: 1,
        name: 'Со сводным',
        summary_start_date: '2026-05-12T12:00:00Z',
        summary_end_date: '2026-05-15T12:00:00Z',
      }),
      project({ id: 2, name: 'С планом' }),
      project({
        id: 3,
        name: 'Без дат',
        start_date: null,
        end_date: null,
        summary_start_date: null,
        summary_end_date: null,
      }),
    ]);

    expect(await screen.findByText('Со сводным')).toBeInTheDocument();
    expect(screen.getByText('12.05.2026 - 15.05.2026')).toBeInTheDocument();
    expect(screen.getByText('10.05.2026 - 17.05.2026')).toBeInTheDocument();
    expect(screen.getByText('—')).toBeInTheDocument();
  });

  it('sorts cards by the displayed (summary or planned) period', async () => {
    renderPage([
      project({
        id: 1,
        name: 'План позже',
        start_date: '2026-06-01T12:00:00Z',
        end_date: '2026-06-02T12:00:00Z',
        summary_start_date: '2026-05-20T12:00:00Z',
        summary_end_date: '2026-05-22T12:00:00Z',
      }),
      project({
        id: 2,
        name: 'План раньше',
        start_date: '2026-05-01T12:00:00Z',
        end_date: '2026-05-02T12:00:00Z',
        summary_start_date: '2026-05-10T12:00:00Z',
        summary_end_date: '2026-05-12T12:00:00Z',
      }),
      project({
        id: 3,
        name: 'Только план',
        start_date: '2026-05-05T12:00:00Z',
        end_date: '2026-05-06T12:00:00Z',
      }),
      project({
        id: 4,
        name: 'Без дат',
        start_date: null,
        end_date: null,
        summary_start_date: null,
        summary_end_date: null,
      }),
    ]);

    await screen.findByText('План позже');
    fireEvent.click(screen.getByTitle('Карточки'));

    const ordered = ['Только план', 'План раньше', 'План позже', 'Без дат'].map(
      (name) => screen.getByText(name),
    );
    for (let index = 0; index < ordered.length - 1; index += 1) {
      expect(
        ordered[index].compareDocumentPosition(ordered[index + 1]) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }
  });
});
