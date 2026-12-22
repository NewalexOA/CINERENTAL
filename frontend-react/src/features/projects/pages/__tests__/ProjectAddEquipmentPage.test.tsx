import { fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import ProjectAddEquipmentPage from '../ProjectAddEquipmentPage';
import { categoriesService } from '../../../../services/categories';
import { equipmentService } from '../../../../services/equipment';
import { projectsService } from '../../../../services/projects';
import { Project, ProjectStatus, ShipmentStatus } from '../../../../types/project';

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

function installMatchMedia() {
  window.matchMedia = ((media: string) => ({
    matches: true,
    media,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

function makeProject(overrides: Partial<Project> = {}): Project {
  return {
    id: 10,
    name: 'Шахты',
    client_id: 1,
    client_name: 'Черных Максим',
    start_date: '2026-02-12T09:00:00Z',
    end_date: '2026-05-31T12:00:00Z',
    status: ProjectStatus.ACTIVE,
    bookings: [
      { id: 1 },
      { id: 2 },
      { id: 3 },
    ] as Project['bookings'],
    shipments: [
      {
        id: 101,
        number: 1,
        name: 'Отгрузка №1',
        contact_client_id: 1,
        contact_client_name: 'Черных Максим',
        start_date: '2026-02-12T09:00:00Z',
        end_date: '2026-05-31T12:00:00Z',
        status: ShipmentStatus.DRAFT,
      },
    ],
    ...overrides,
  };
}

function renderPage(project: Project) {
  vi.spyOn(projectsService, 'getById').mockResolvedValue(project);
  vi.spyOn(categoriesService, 'getAll').mockResolvedValue([]);
  vi.spyOn(equipmentService, 'getPaginated').mockResolvedValue({
    items: [],
    total: 0,
    pages: 1,
    page: 1,
    size: 20,
  } as never);

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/projects/10/add-equipment']}>
        <Routes>
          <Route path="/projects/:id/add-equipment" element={<ProjectAddEquipmentPage />} />
          <Route path="/projects/:id" element={<div>project page</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeAll(() => {
  globalThis.ResizeObserver = ResizeObserverStub as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView = () => {};
  installMatchMedia();
});

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ProjectAddEquipmentPage', () => {
  it('labels the project, its status, client, period and position count', async () => {
    renderPage(makeProject());

    await screen.findByText('Добавить оборудование');

    const meta = screen.getByTestId('add-equipment-page-meta');
    expect(meta).toHaveTextContent('Проект:');
    expect(meta).toHaveTextContent('Шахты');
    expect(meta).toHaveTextContent('Активен');
    expect(meta).toHaveTextContent('Клиент:');
    expect(meta).toHaveTextContent('Черных Максим');
    expect(meta).toHaveTextContent('Период отгрузки:');
    expect(meta).toHaveTextContent('12.02.2026 – 31.05.2026');
    expect(meta).toHaveTextContent('В проекте:');
    expect(meta).toHaveTextContent('3 позиции');
  });

  it('returns to the project from «Назад к проекту»', async () => {
    renderPage(makeProject());

    const back = await screen.findByTestId('add-equipment-back');
    fireEvent.click(back);

    expect(await screen.findByText('project page')).toBeInTheDocument();
  });

  it('keeps the destination context in the page header, not the cart', async () => {
    renderPage(makeProject());

    const cart = await screen.findByTestId('add-equipment-cart');
    const meta = screen.getByTestId('add-equipment-page-meta');
    expect(meta).toHaveTextContent('Шахты');
    expect(meta).toHaveTextContent('12.02.2026 – 31.05.2026');
    expect(meta).toHaveTextContent(/В проекте:\s*3 позиции/);
    expect(meta).toHaveTextContent('Черных Максим');

    // The cart repeats nothing the header already says.
    expect(cart).not.toHaveTextContent('В проект «Шахты»');
    expect(cart).not.toHaveTextContent('Черных Максим');
  });

  it('asks to create a shipment when the project has none', async () => {
    renderPage(makeProject({ shipments: [] }));

    expect(await screen.findByTestId('add-equipment-no-shipment')).toHaveTextContent(
      'Создайте отгрузку'
    );
  });
});
