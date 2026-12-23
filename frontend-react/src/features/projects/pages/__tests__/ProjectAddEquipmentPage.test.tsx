import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import ProjectAddEquipmentPage from '../ProjectAddEquipmentPage';
import { categoriesService } from '../../../../services/categories';
import { equipmentService } from '../../../../services/equipment';
import { projectsService } from '../../../../services/projects';
import { shipmentsService } from '../../../../services/shipments';
import { Project, ProjectStatus, ShipmentStatus } from '../../../../types/project';
import type { ShipmentBooking, ShipmentWithBookings } from '../../../../types/shipment';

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
      {
        id: 102,
        number: 2,
        name: 'Вторая отгрузка',
        contact_client_id: 1,
        contact_client_name: 'Черных Максим',
        start_date: '2026-06-01T09:00:00Z',
        end_date: '2026-06-05T12:00:00Z',
        status: ShipmentStatus.DRAFT,
      },
    ],
    ...overrides,
  };
}

function renderPage(
  project: Project,
  path = '/projects/10/add-equipment',
  options: { detailStatus?: ShipmentStatus; deferDetail?: boolean } = {},
) {
  vi.spyOn(projectsService, 'getById').mockResolvedValue(project);
  vi.spyOn(shipmentsService, 'getById').mockImplementation(async (_projectId, shipmentId) => {
    if (options.deferDetail) await new Promise<never>(() => {});
    const summary = (project.shipments ?? []).find((item) => item.id === shipmentId);
    if (!summary) throw new Error('Shipment not found');
    const bookings =
      shipmentId === 101
        ? (project.bookings ?? [])
        : (project.bookings ?? []).filter(
            (booking) => booking.shipment_id === shipmentId,
          );
    return {
      ...summary,
      status: options.detailStatus ?? summary.status,
      project_id: project.id,
      bookings: bookings as unknown as ShipmentBooking[],
    } as ShipmentWithBookings;
  });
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
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/projects/:id/add-equipment" element={<ProjectAddEquipmentPage />} />
          <Route
            path="/projects/:id/shipments/:shipmentId/add-equipment"
            element={<ProjectAddEquipmentPage />}
          />
          <Route
            path="/projects/:id/shipments/:shipmentId"
            element={<div>shipment page</div>}
          />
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
  it('labels the project, its status, client, shipment, period and position count', async () => {
    renderPage(makeProject());
    await screen.findByText('Добавить оборудование');
    const meta = screen.getByTestId('add-equipment-page-meta');
    expect(meta).toHaveTextContent('Проект:');
    expect(meta).toHaveTextContent('Шахты');
    expect(meta).toHaveTextContent('Черновик');
    expect(meta).toHaveTextContent('Клиент:');
    expect(meta).toHaveTextContent('Черных Максим');
    expect(meta).toHaveTextContent('Отгрузка:');
    expect(meta).toHaveTextContent('Отгрузка №1');
    expect(meta).toHaveTextContent('Период отгрузки:');
    expect(meta).toHaveTextContent('12.02.2026 – 31.05.2026');
    await waitFor(() => expect(meta).toHaveTextContent('В отгрузке:'));
    expect(meta).toHaveTextContent('3 позиции');
  });

  it('shows a placeholder instead of «0 позиций» while the shipment detail loads', async () => {
    renderPage(makeProject(), '/projects/10/add-equipment', { deferDetail: true });
    await screen.findByText('Добавить оборудование');
    const meta = screen.getByTestId('add-equipment-page-meta');
    expect(meta).toHaveTextContent('В отгрузке:');
    expect(meta).toHaveTextContent('—');
    expect(meta).not.toHaveTextContent('0 позиций');
  });

  it('shows the selected shipment detail status in the header badge', async () => {
    renderPage(
      makeProject({ status: ProjectStatus.ACTIVE }),
      '/projects/10/add-equipment',
      { detailStatus: ShipmentStatus.ACTIVE },
    );
    await screen.findByTestId('add-equipment-cart');
    const meta = screen.getByTestId('add-equipment-page-meta');
    expect(meta).toHaveTextContent('Активен');
    expect(meta).not.toHaveTextContent('Черновик');
  });

  it('returns to the shipment from «Назад к отгрузке»', async () => {
    renderPage(makeProject());
    const back = await screen.findByTestId('add-equipment-back');
    expect(back).toHaveTextContent('Назад к отгрузке');
    fireEvent.click(back);
    expect(await screen.findByText('shipment page')).toBeInTheDocument();
  });

  it('uses the shipment from the nested route', async () => {
    renderPage(makeProject(), '/projects/10/shipments/102/add-equipment');
    await screen.findByText('Добавить оборудование');
    const meta = screen.getByTestId('add-equipment-page-meta');
    expect(meta).toHaveTextContent('Вторая отгрузка');
    expect(meta).toHaveTextContent('01.06.2026 – 05.06.2026');
  });

  it('keeps the destination context in the page header, not the cart', async () => {
    renderPage(makeProject());
    const cart = await screen.findByTestId('add-equipment-cart');
    const meta = screen.getByTestId('add-equipment-page-meta');
    expect(meta).toHaveTextContent('Шахты');
    expect(meta).toHaveTextContent('12.02.2026 – 31.05.2026');
    expect(meta).toHaveTextContent(/В отгрузке:\s*3 позиции/);
    expect(meta).toHaveTextContent('Черных Максим');
    // The cart repeats nothing the header already says.
    expect(cart).not.toHaveTextContent('В проект «Шахты»');
    expect(cart).not.toHaveTextContent('Черных Максим');
  });

  it('shows «не найдено» when the project has no shipment number 1', async () => {
    const project = makeProject({
      shipments: [
        {
          id: 102,
          number: 2,
          name: 'Вторая отгрузка',
          contact_client_id: 1,
          contact_client_name: 'Черных Максим',
          start_date: '2026-06-01T09:00:00Z',
          end_date: '2026-06-05T12:00:00Z',
          status: ShipmentStatus.DRAFT,
        },
      ],
    });
    renderPage(project);
    expect(await screen.findByTestId('add-equipment-no-shipment')).toHaveTextContent(
      'не найдено',
    );
  });
});
