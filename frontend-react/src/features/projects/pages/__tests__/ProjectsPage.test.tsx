import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import ProjectsPage from '../ProjectsPage';
import { clientsService } from '../../../../services/clients';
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
    status: ProjectStatus.ACTIVE,
    payment_status: 'UNPAID',
    ...overrides,
  };
}

function LocationSearch() {
  const location = useLocation();
  return (
    <span data-testid="location-search" hidden>
      {location.search}
    </span>
  );
}

function currentStatusParam(): string | null {
  return new URLSearchParams(
    screen.getByTestId('location-search').textContent ?? '',
  ).get('status');
}

function storedStatus(): string | null {
  const raw = localStorage.getItem('projects-filters');
  if (!raw) return null;
  return (JSON.parse(raw) as { status?: string }).status ?? null;
}

function renderPage(
  items: unknown[],
  {
    initialEntry = '/projects',
    total = items.length,
    page = 1,
    size = 20,
    pages = 1,
  }: {
    initialEntry?: string;
    total?: number;
    page?: number;
    size?: number;
    pages?: number;
  } = {},
) {
  vi.spyOn(projectsService, 'getPaginated').mockResolvedValue({
    items,
    total,
    page,
    size,
    pages,
  } as never);
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <Routes>
          <Route path="/projects" element={<ProjectsPage />} />
          <Route path="/projects/:id" element={<div>project route</div>} />
        </Routes>
        <LocationSearch />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

/** Radix Select needs the pointer-capture methods jsdom does not implement. */
function openRadixSelect(trigger: HTMLElement) {
  if (!trigger.hasPointerCapture) trigger.hasPointerCapture = () => false;
  if (!trigger.releasePointerCapture) trigger.releasePointerCapture = () => undefined;
  fireEvent.pointerDown(trigger);
  fireEvent.click(trigger);
}

async function advanceFakeTimers(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

beforeAll(() => {
  globalThis.ResizeObserver = ResizeObserverStub as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView = () => {};
});

beforeEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('ProjectsPage project period display', () => {
  it('shows planned period dates and a dash in the table', async () => {
    renderPage([
      project({ id: 1, name: 'С планом' }),
      project({
        id: 2,
        name: 'Без дат',
        start_date: null,
        end_date: null,
      }),
    ]);

    expect(await screen.findByText('С планом')).toBeInTheDocument();
    expect(screen.getByText('10.05.2026 - 17.05.2026')).toBeInTheDocument();
    expect(screen.getByText('—')).toBeInTheDocument();
    expect(screen.queryByText(/Сводный период/)).not.toBeInTheDocument();
  });

  it('sorts cards by the planned period', async () => {
    renderPage([
      project({
        id: 1,
        name: 'План позже',
        start_date: '2026-06-01T12:00:00Z',
        end_date: '2026-06-02T12:00:00Z',
      }),
      project({
        id: 2,
        name: 'План раньше',
        start_date: '2026-05-01T12:00:00Z',
        end_date: '2026-05-02T12:00:00Z',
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
      }),
    ]);

    await screen.findByText('План позже');
    fireEvent.click(screen.getByTitle('Карточки'));

    const ordered = ['План раньше', 'Только план', 'План позже', 'Без дат'].map(
      (name) => screen.getByText(name),
    );
    for (let index = 0; index < ordered.length - 1; index += 1) {
      expect(
        ordered[index].compareDocumentPosition(ordered[index + 1]) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }
  });

  it('renders payment status without the «Оплата:» label', async () => {
    renderPage([project({ id: 1, name: 'Камера', payment_status: 'PAID' })]);

    expect(await screen.findByText('Камера')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Оплачен' })).toBeInTheDocument();
    expect(screen.queryByText(/Оплата:/)).not.toBeInTheDocument();
  });
});

describe('ProjectsPage search and filters', () => {
  it('passes URL filters to the API and shows the server total', async () => {
    renderPage(
      [
        project({ id: 1, name: 'Камера' }),
        project({ id: 2, name: 'Камера 2' }),
      ],
      {
        initialEntry:
          '/projects?page=2&clientId=7&status=ACTIVE&paymentStatus=PAID&search=камера',
        page: 2,
        size: 20,
        total: 25,
        pages: 2,
      },
    );

    await waitFor(() => {
      expect(projectsService.getPaginated).toHaveBeenCalledWith({
        page: 2,
        size: 20,
        query: 'камера',
        project_status: 'ACTIVE',
        payment_status: 'PAID',
        client_id: 7,
      });
    });
    expect(await screen.findByText('Всего: 25')).toBeInTheDocument();
    expect(screen.getByText('Стр. 2 из 2')).toBeInTheDocument();
  });

  it('resets page to 1 when the debounced search changes', async () => {
    vi.useFakeTimers();
    renderPage([project({ id: 1, name: 'Камера' })], {
      initialEntry: '/projects?page=3',
    });
    await advanceFakeTimers(0);

    expect(projectsService.getPaginated).toHaveBeenCalledWith(
      expect.objectContaining({ page: 3, query: undefined }),
    );

    fireEvent.change(screen.getByLabelText('Поиск проектов'), {
      target: { value: 'камера' },
    });
    await advanceFakeTimers(299);
    expect(projectsService.getPaginated).toHaveBeenCalledTimes(1);

    await advanceFakeTimers(1);
    expect(projectsService.getPaginated).toHaveBeenCalledWith(
      expect.objectContaining({ page: 1, query: 'камера' }),
    );
  });

  it('resets page to 1 when the client filter changes', async () => {
    vi.useFakeTimers();
    vi.spyOn(clientsService, 'search').mockResolvedValue([
      { id: 7, name: 'Клиент А' },
    ] as never);
    renderPage([project({ id: 1, name: 'Камера' })], {
      initialEntry: '/projects?page=3',
    });
    await advanceFakeTimers(0);

    fireEvent.click(screen.getByText('Все клиенты'));
    await advanceFakeTimers(0);
    await advanceFakeTimers(300);
    fireEvent.click(screen.getByText('Клиент А'));
    await advanceFakeTimers(0);

    expect(projectsService.getPaginated).toHaveBeenCalledWith(
      expect.objectContaining({ page: 1, client_id: 7 }),
    );
  });

  it('resets page to 1 when the status filter changes', async () => {
    renderPage([project({ id: 1, name: 'Камера' })], {
      initialEntry: '/projects?page=3',
    });
    await waitFor(() => {
      expect(projectsService.getPaginated).toHaveBeenCalledWith(
        expect.objectContaining({ page: 3 }),
      );
    });

    openRadixSelect(screen.getByText('Все статусы').closest('button')!);
    fireEvent.click(await screen.findByRole('option', { name: 'Активен' }));

    await waitFor(() => {
      expect(projectsService.getPaginated).toHaveBeenCalledWith(
        expect.objectContaining({ page: 1, project_status: 'ACTIVE' }),
      );
    });
  });

  it('resets page to 1 when the payment filter changes', async () => {
    renderPage([project({ id: 1, name: 'Камера' })], {
      initialEntry: '/projects?page=3',
    });
    await waitFor(() => {
      expect(projectsService.getPaginated).toHaveBeenCalledWith(
        expect.objectContaining({ page: 3 }),
      );
    });

    openRadixSelect(screen.getByText('Вся оплата').closest('button')!);
    fireEvent.click(await screen.findByRole('option', { name: 'Оплачен' }));

    await waitFor(() => {
      expect(projectsService.getPaginated).toHaveBeenCalledWith(
        expect.objectContaining({ page: 1, payment_status: 'PAID' }),
      );
    });
  });

  it('maps a saved DRAFT filter to TAILS and rewrites localStorage and URL', async () => {
    localStorage.setItem('projects-filters', JSON.stringify({ status: 'DRAFT' }));
    renderPage([project({ id: 1, name: 'Камера' })]);

    await waitFor(() =>
      expect(projectsService.getPaginated).toHaveBeenCalledWith(
        expect.objectContaining({ project_status: 'TAILS' }),
      ),
    );
    expect(await screen.findByText('Камера')).toBeInTheDocument();
    expect(projectsService.getPaginated).not.toHaveBeenCalledWith(
      expect.objectContaining({ project_status: 'DRAFT' }),
    );
    await waitFor(() => expect(currentStatusParam()).toBe('TAILS'));
    expect(storedStatus()).toBe('TAILS');
    expect(localStorage.getItem('projects-filters')).not.toContain('DRAFT');
  });

  it('maps a legacy status=DRAFT URL to TAILS and rewrites URL and localStorage', async () => {
    renderPage([project({ id: 1, name: 'Камера' })], {
      initialEntry: '/projects?status=DRAFT',
    });

    await waitFor(() =>
      expect(projectsService.getPaginated).toHaveBeenCalledWith(
        expect.objectContaining({ project_status: 'TAILS' }),
      ),
    );
    expect(await screen.findByText('Камера')).toBeInTheDocument();
    expect(projectsService.getPaginated).not.toHaveBeenCalledWith(
      expect.objectContaining({ project_status: 'DRAFT' }),
    );
    await waitFor(() => expect(currentStatusParam()).toBe('TAILS'));
    expect(storedStatus()).toBe('TAILS');
    expect(localStorage.getItem('projects-filters')).not.toContain('DRAFT');
  });

  it.each(['draft', 'Draft', 'dRaFt'])(
    'maps a mixed-case status=%s URL to TAILS and rewrites it',
    async (rawStatus) => {
      renderPage([project({ id: 1, name: 'Камера' })], {
        initialEntry: `/projects?status=${rawStatus}`,
      });

      await waitFor(() =>
        expect(projectsService.getPaginated).toHaveBeenCalledWith(
          expect.objectContaining({ project_status: 'TAILS' }),
        ),
      );
      expect(await screen.findByText('Камера')).toBeInTheDocument();
      expect(projectsService.getPaginated).not.toHaveBeenCalledWith(
        expect.objectContaining({ project_status: 'DRAFT' }),
      );
      await waitFor(() => expect(currentStatusParam()).toBe('TAILS'));
      expect(storedStatus()).toBe('TAILS');
      expect(localStorage.getItem('projects-filters')).not.toContain('DRAFT');
    },
  );

  it('maps a mixed-case saved DRAFT filter to TAILS', async () => {
    localStorage.setItem(
      'projects-filters',
      JSON.stringify({ status: 'DrAfT' }),
    );
    renderPage([project({ id: 1, name: 'Камера' })]);

    await waitFor(() =>
      expect(projectsService.getPaginated).toHaveBeenCalledWith(
        expect.objectContaining({ project_status: 'TAILS' }),
      ),
    );
    await waitFor(() => expect(currentStatusParam()).toBe('TAILS'));
    expect(storedStatus()).toBe('TAILS');
  });

  it('filters projects by the TAILS status', async () => {
    renderPage([project({ id: 1, name: 'Камера' })], {
      initialEntry: '/projects?page=3',
    });
    await waitFor(() => {
      expect(projectsService.getPaginated).toHaveBeenCalledWith(
        expect.objectContaining({ page: 3 }),
      );
    });

    openRadixSelect(screen.getByText('Все статусы').closest('button')!);
    fireEvent.click(await screen.findByRole('option', { name: 'Хвосты' }));

    await waitFor(() => {
      expect(projectsService.getPaginated).toHaveBeenCalledWith(
        expect.objectContaining({ page: 1, project_status: 'TAILS' }),
      );
    });
  });
});

describe('ProjectsPage card status groups', () => {
  it('shows the TAILS group expanded by default', async () => {
    renderPage([
      project({ id: 1, name: 'Хвостатый проект', status: ProjectStatus.TAILS }),
    ]);

    expect(await screen.findByText('Хвостатый проект')).toBeInTheDocument();
    fireEvent.click(screen.getByTitle('Карточки'));

    expect(await screen.findByText('Хвостатый проект')).toBeInTheDocument();
    // Group header badge and project card badge both render «Хвосты».
    expect(screen.getAllByText('Хвосты')).toHaveLength(2);
  });

  it('migrates the saved DRAFT group key to TAILS', async () => {
    localStorage.setItem(
      'projects-card-groups',
      JSON.stringify({
        DRAFT: false,
        ACTIVE: true,
        COMPLETED: false,
        CANCELLED: false,
      }),
    );
    renderPage([
      project({ id: 1, name: 'Хвостатый проект', status: ProjectStatus.TAILS }),
    ]);

    expect(await screen.findByText('Хвостатый проект')).toBeInTheDocument();
    fireEvent.click(screen.getByTitle('Карточки'));

    expect(await screen.findByText('Хвосты')).toBeInTheDocument();
    expect(screen.queryByText('Хвостатый проект')).not.toBeInTheDocument();

    fireEvent.click(screen.getByText('Хвосты'));
    await waitFor(() =>
      expect(screen.getByText('Хвостатый проект')).toBeInTheDocument(),
    );
    expect(
      JSON.parse(localStorage.getItem('projects-card-groups') ?? '{}').TAILS,
    ).toBe(true);
  });
});
