import { fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import ProjectAcceptancePage from '../ProjectAcceptancePage';
import { BookingStatus, PaymentStatus } from '../../../../services/bookings';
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

// The panel registers a global HID listener; the header test does not scan.
vi.mock('../../../../hooks/useBarcodeScanner', () => ({
  useBarcodeScanner: () => ({
    isActive: true,
    start: vi.fn(),
    stop: vi.fn(),
  }),
}));

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}

const layoutMock = vi.hoisted(() => ({ wide: true }));

function installMatchMedia() {
  window.matchMedia = ((media: string) => ({
    matches: layoutMock.wide,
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
    start_date: '2026-05-10T09:00:00Z',
    // Moscow day of this instant is 17.05.2026 in every viewer timezone.
    end_date: '2026-05-17T12:00:00Z',
    status: ProjectStatus.ACTIVE,
    bookings: [
      {
        id: 1,
        project_id: 10,
        shipment_id: 101,
        client_id: 1,
        equipment_id: 100,
        start_date: '2026-05-10T09:00:00Z',
        end_date: '2026-05-20T09:00:00Z',
        actual_return_date: null,
        quantity: 1,
        total_amount: 1000,
        booking_status: BookingStatus.ACTIVE,
        payment_status: PaymentStatus.PENDING,
        created_at: '2026-05-01T09:00:00Z',
        updated_at: '2026-05-01T09:00:00Z',
        equipment_name: 'Камера Sony',
        client_name: 'Черных Максим',
        barcode: 'BC-1',
        category_name: 'Камеры',
      },
    ],
    shipments: [
      {
        id: 101,
        number: 1,
        name: 'Отгрузка №1',
        contact_client_id: 1,
        contact_client_name: 'Черных Максим',
        start_date: '2026-05-10T09:00:00Z',
        end_date: '2026-05-17T12:00:00Z',
        status: ShipmentStatus.ACTIVE,
      },
      {
        id: 102,
        number: 2,
        name: 'Отгрузка №2',
        contact_client_id: 1,
        contact_client_name: 'Черных Максим',
        start_date: '2026-05-18T09:00:00Z',
        end_date: '2026-05-20T09:00:00Z',
        status: ShipmentStatus.BOOKED,
      },
    ],
    ...overrides,
  };
}

function renderPage(
  project: Project,
  path = '/projects/10/acceptance',
  detailStatusByShipment: Record<number, ShipmentStatus> = {},
) {
  vi.spyOn(projectsService, 'getById').mockResolvedValue(project);
  vi.spyOn(shipmentsService, 'getById').mockImplementation(async (_projectId, shipmentId) => {
    const summary = (project.shipments ?? []).find((item) => item.id === shipmentId);
    if (!summary) throw new Error('Shipment not found');
    return {
      ...summary,
      status: detailStatusByShipment[shipmentId] ?? summary.status,
      project_id: project.id,
      bookings: (project.bookings ?? []).filter(
        (booking) => booking.shipment_id === shipmentId,
      ) as unknown as ShipmentBooking[],
    } as ShipmentWithBookings;
  });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/projects/:id/acceptance" element={<ProjectAcceptancePage />} />
          <Route
            path="/projects/:id/shipments/:shipmentId/acceptance"
            element={<ProjectAcceptancePage />}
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
  localStorage.clear();
  layoutMock.wide = true;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ProjectAcceptancePage — header', () => {
  it('labels the project, client, selected shipment and its period', async () => {
    renderPage(makeProject());
    await screen.findByText('Приёмка оборудования');
    const meta = screen.getByTestId('acceptance-page-meta');
    expect(meta).toHaveTextContent('Проект:');
    expect(meta).toHaveTextContent('Шахты');
    expect(meta).toHaveTextContent('Активен');
    expect(meta).toHaveTextContent('Клиент:');
    expect(meta).toHaveTextContent('Черных Максим');
    expect(meta).toHaveTextContent('Отгрузка:');
    expect(meta).toHaveTextContent('Отгрузка №1');
    expect(meta).toHaveTextContent('Период отгрузки:');
    expect(meta).toHaveTextContent('17.05.2026');
  });

  it('uses the shipment from the nested route', async () => {
    renderPage(makeProject(), '/projects/10/shipments/102/acceptance');
    await screen.findByText('Приёмка оборудования');
    const meta = screen.getByTestId('acceptance-page-meta');
    expect(meta).toHaveTextContent('Отгрузка №2');
    expect(meta).toHaveTextContent('20.05.2026');
  });

  it('shows the selected shipment detail status in the page header badge', async () => {
    renderPage(
      makeProject({ status: ProjectStatus.ACTIVE }),
      '/projects/10/shipments/102/acceptance',
      { 102: ShipmentStatus.COMPLETED },
    );
    await screen.findByTestId('acceptance-list');
    const meta = screen.getByTestId('acceptance-page-meta');
    expect(meta).toHaveTextContent('Завершен');
    expect(meta).not.toHaveTextContent('Бронь');
  });

  it('keeps the session counters in the panel summary, not the header', async () => {
    renderPage(makeProject());
    await screen.findByTestId('acceptance-summary');
    expect(screen.queryByTestId('acceptance-page-progress')).not.toBeInTheDocument();
    expect(screen.getByTestId('acceptance-accepted-count')).toHaveTextContent(/К приёмке\s*0$/);
    fireEvent.click(
      within(screen.getByTestId('acceptance-row-1')).getByRole('button', {
        name: /^Принять:/,
      }),
    );
    expect(screen.getByTestId('acceptance-accepted-count')).toHaveTextContent(/К приёмке\s*1$/);
  });

  it('returns to the selected shipment from «Назад к отгрузке»', async () => {
    renderPage(makeProject(), '/projects/10/shipments/102/acceptance');
    const back = await screen.findByTestId('acceptance-back');
    expect(back).toHaveTextContent('Назад к отгрузке');
    fireEvent.click(back);
    expect(await screen.findByText('shipment page')).toBeInTheDocument();
  });

  it('derives acceptance availability from the selected shipment status, not the project', async () => {
    const cancelledProject = makeProject({ status: ProjectStatus.CANCELLED });
    const first = renderPage(cancelledProject);
    expect(await screen.findByTestId('acceptance-list')).toBeInTheDocument();
    first.unmount();

    const activeProject = makeProject({ status: ProjectStatus.ACTIVE });
    renderPage(activeProject, '/projects/10/shipments/102/acceptance', {
      102: ShipmentStatus.CANCELLED,
    });
    expect(await screen.findByText('Приёмка недоступна для этой отгрузки')).toBeInTheDocument();
    expect(screen.queryByTestId('acceptance-list')).not.toBeInTheDocument();
  });

  it('legacy route without shipment 1 shows «не найдено»', async () => {
    const project = makeProject({
      shipments: [
        {
          id: 102,
          number: 2,
          name: 'Отгрузка №2',
          contact_client_id: 1,
          contact_client_name: 'Черных Максим',
          start_date: '2026-05-18T09:00:00Z',
          end_date: '2026-05-20T09:00:00Z',
          status: ShipmentStatus.ACTIVE,
        },
      ],
    });
    renderPage(project);
    expect(await screen.findByTestId('acceptance-no-shipment')).toHaveTextContent(
      'не найдено',
    );
  });

  it('old route resolves shipment number 1 among non-deleted shipments', async () => {
    const project = makeProject({
      shipments: [
        {
          id: 102,
          number: 2,
          name: 'Поздняя отгрузка',
          contact_client_id: 1,
          contact_client_name: 'Черных Максим',
          start_date: '2026-05-18T09:00:00Z',
          end_date: '2026-05-20T09:00:00Z',
          status: ShipmentStatus.ACTIVE,
        },
        {
          id: 101,
          number: 1,
          name: 'Первая отгрузка',
          contact_client_id: 1,
          contact_client_name: 'Черных Максим',
          start_date: '2026-05-10T09:00:00Z',
          end_date: '2026-05-17T12:00:00Z',
          status: ShipmentStatus.ACTIVE,
        },
      ],
    });
    renderPage(project);
    await screen.findByText('Приёмка оборудования');
    expect(screen.getByTestId('acceptance-page-meta')).toHaveTextContent('Первая отгрузка');
  });
});
