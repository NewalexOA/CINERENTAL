import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import ProjectAddEquipmentPage from '../ProjectAddEquipmentPage';
import { categoriesService } from '../../../../services/categories';
import { clientsService } from '../../../../services/clients';
import { equipmentService } from '../../../../services/equipment';
import { Booking, bookingsService } from '../../../../services/bookings';
import { projectsService } from '../../../../services/projects';
import { shipmentsService } from '../../../../services/shipments';
import { Equipment, EquipmentStatus } from '../../../../types/equipment';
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

function makeEquipment(id: number, name: string): Equipment {
  return {
    id,
    name,
    description: `Состав оборудования ${id}`,
    category_id: 1,
    category_name: 'Кабели',
    status: EquipmentStatus.AVAILABLE,
    barcode: `0000000000${id}`,
    replacement_cost: 0,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  } as Equipment;
}

function makeBooking(
  id: number,
  equipmentId: number,
  shipmentId: number,
  startDate: string,
  endDate: string,
): ShipmentBooking {
  return {
    id,
    project_id: 10,
    shipment_id: shipmentId,
    contact_client_id: 1,
    contact_client_name: 'Черных Максим',
    equipment_id: equipmentId,
    equipment_name: `Позиция ${equipmentId}`,
    start_date: startDate,
    end_date: endDate,
    booking_status: 'ACTIVE',
    quantity: 1,
  };
}

function makeProject(overrides: Partial<Project> = {}): Project {
  const start = '2026-02-12T09:00:00Z';
  const end = '2026-05-31T12:00:00Z';
  const secondStart = '2026-06-01T09:00:00Z';
  const secondEnd = '2026-06-05T12:00:00Z';
  return {
    id: 10,
    name: 'Шахты',
    client_id: 1,
    client_name: 'Черных Максим',
    start_date: start,
    end_date: end,
    status: ProjectStatus.ACTIVE,
    bookings: [
      makeBooking(1, 1, 101, start, end),
      makeBooking(2, 2, 101, start, end),
      makeBooking(3, 3, 101, start, end),
      makeBooking(4, 4, 102, secondStart, secondEnd),
    ] as unknown as Project['bookings'],
    shipments: [
      {
        id: 101,
        number: 1,
        name: 'Отгрузка №1',
        contact_client_id: 1,
        contact_client_name: 'Черных Максим',
        start_date: start,
        end_date: end,
        status: ShipmentStatus.BOOKED,
      },
      {
        id: 102,
        number: 2,
        name: 'Вторая отгрузка',
        contact_client_id: 1,
        contact_client_name: 'Черных Максим',
        start_date: secondStart,
        end_date: secondEnd,
        status: ShipmentStatus.BOOKED,
      },
    ],
    ...overrides,
  };
}

function makeShipmentDetail(
  project: Project,
  shipmentId: number,
  detailStatus?: ShipmentStatus,
): ShipmentWithBookings {
  const summary = (project.shipments ?? []).find((item) => item.id === shipmentId);
  if (!summary) throw new Error('Shipment not found');
  const bookings = ((project.bookings ?? []) as unknown as ShipmentBooking[]).filter(
    (booking) => booking.shipment_id === shipmentId,
  );
  return {
    ...summary,
    status: detailStatus ?? summary.status,
    project_id: project.id,
    bookings,
  };
}

function renderPage(
  project: Project,
  path = '/projects/10/add-equipment',
  options: {
    detailStatus?: ShipmentStatus;
    deferDetail?: boolean;
    equipmentItems?: Equipment[];
  } = {},
) {
  vi.spyOn(projectsService, 'getById').mockResolvedValue(project);
  vi.spyOn(shipmentsService, 'getById').mockImplementation(async (_projectId, shipmentId) => {
    if (options.deferDetail) await new Promise<never>(() => {});
    return makeShipmentDetail(project, shipmentId, options.detailStatus);
  });
  vi.spyOn(clientsService, 'getAll').mockResolvedValue([
    { id: 1, name: 'Черных Максим', status: 'ACTIVE' },
    { id: 2, name: 'Анна', status: 'ACTIVE' },
  ] as never);
  vi.spyOn(categoriesService, 'getAll').mockResolvedValue([]);
  const items = options.equipmentItems ?? [];
  vi.spyOn(equipmentService, 'getPaginated').mockResolvedValue({
    items,
    total: items.length,
    pages: 1,
    page: 1,
    size: 20,
  } as never);
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const utils = render(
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
  return { ...utils, queryClient };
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

describe('ProjectAddEquipmentPage — unified add editor', () => {
  it('renders the shared inline header without statuses or position count and with notes on the right', async () => {
    renderPage(makeProject());

    const header = await screen.findByTestId('shipment-editor-header');
    expect(within(header).getByRole('heading')).toHaveTextContent('Добавить оборудование');
    expect(screen.getByTestId('shipment-header-project')).toHaveTextContent('Проект: Шахты');
    expect(screen.queryByTestId('shipment-status')).not.toBeInTheDocument();
    expect(screen.queryByTestId('shipment-positions-count')).not.toBeInTheDocument();
    expect(header).not.toHaveTextContent('Статус:');
    expect(header).not.toHaveTextContent('Позиций:');
    expect(screen.getByTestId('shipment-name')).toHaveTextContent('Отгрузка №1');
    expect(within(header).queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Название отгрузки')).not.toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByLabelText('Клиент')).toHaveTextContent('Черных Максим'),
    );
    expect(screen.getByLabelText('Даты отгрузки')).toBeInTheDocument();
    expect(screen.getByTestId('shipment-period')).toHaveTextContent(/12\.02\.2026/);
    const meta = screen.getByTestId('shipment-header-meta');
    expect(meta).toHaveTextContent('Клиент:');
    expect(meta).toHaveTextContent('Черных Максим');
    expect(meta).toHaveTextContent('Отгрузка:');
    expect(meta).toHaveTextContent('Отгрузка №1');
    expect(meta).toHaveTextContent('Период отгрузки:');
    const notesColumn = screen.getByTestId('shipment-header-notes');
    expect(within(notesColumn).getByText('Заметки')).toBeInTheDocument();
    expect(within(notesColumn).getByTestId('shipment-notes')).toHaveTextContent(
      'Добавить заметки',
    );
    expect(
      meta.compareDocumentPosition(notesColumn) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: 'Заметки' })).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Описание' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('add-equipment-page-meta')).not.toBeInTheDocument();
  });

  it('shows the loading state before the shipment detail arrives', async () => {
    renderPage(makeProject(), '/projects/10/add-equipment', { deferDetail: true });

    expect(await screen.findByTestId('add-equipment-shipment-loading')).toBeInTheDocument();
    expect(screen.queryByTestId('shipment-positions-count')).not.toBeInTheDocument();
    expect(screen.queryByTestId('shipment-editor-header')).not.toBeInTheDocument();
  });

  it('does not show status badges in the header for an active shipment', async () => {
    renderPage(
      makeProject({ status: ProjectStatus.ACTIVE }),
      '/projects/10/add-equipment',
      { detailStatus: ShipmentStatus.ACTIVE },
    );

    await screen.findByTestId('add-equipment-cart');
    expect(screen.queryByTestId('shipment-status')).not.toBeInTheDocument();
    expect(screen.getByTestId('shipment-editor-header')).not.toHaveTextContent('Активен');
    expect(screen.getByTestId('shipment-editor-header')).not.toHaveTextContent('Бронь');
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

    await screen.findByTestId('shipment-editor-header');
    expect(screen.getByTestId('shipment-name')).toHaveTextContent('Вторая отгрузка');
    expect(screen.getByTestId('shipment-header-meta')).toHaveTextContent('Вторая отгрузка');
    const periodTrigger = screen.getByLabelText('Даты отгрузки');
    expect(periodTrigger).toHaveTextContent('01.06.2026');
    expect(periodTrigger).toHaveTextContent('05.06.2026');
    expect(screen.queryByTestId('shipment-positions-count')).not.toBeInTheDocument();
  });

  it('keeps the destination context in the editor header, not the cart', async () => {
    renderPage(makeProject());

    const cart = await screen.findByTestId('add-equipment-cart');
    expect(screen.getByTestId('shipment-header-project')).toHaveTextContent('Шахты');
    expect(screen.getByLabelText('Даты отгрузки')).toBeInTheDocument();
    expect(screen.queryByTestId('shipment-positions-count')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Клиент')).toHaveTextContent('Черных Максим');
    expect(cart).not.toHaveTextContent('Шахты');
    expect(cart).not.toHaveTextContent('Черных Максим');
  });

  it('saves inline notes on blur from the add page header', async () => {
    const project = makeProject();
    const update = vi.spyOn(shipmentsService, 'update').mockResolvedValue({
      ...makeShipmentDetail(project, 101),
      notes: 'Забрать вечером',
    });
    renderPage(project, '/projects/10/shipments/101/add-equipment');

    fireEvent.click(await screen.findByTestId('shipment-notes'));
    const notes = screen.getByLabelText('Заметки');
    fireEvent.change(notes, { target: { value: 'Забрать вечером' } });
    expect(update).not.toHaveBeenCalled();
    fireEvent.blur(notes);

    await waitFor(() =>
      expect(update).toHaveBeenCalledWith(10, 101, { notes: 'Забрать вечером' }),
    );
    expect(update).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(screen.getByTestId('shipment-notes')).toHaveTextContent('Забрать вечером'),
    );
  });

  it('saves a changed header field through PATCH from the add page', async () => {
    const project = makeProject();
    const update = vi.spyOn(shipmentsService, 'update').mockResolvedValue({
      ...makeShipmentDetail(project, 101),
      name: 'Новое имя',
    });
    renderPage(project, '/projects/10/shipments/101/add-equipment');

    fireEvent.click(await screen.findByTestId('shipment-name'));
    const nameInput = screen.getByLabelText('Название отгрузки');
    fireEvent.change(nameInput, { target: { value: 'Новое имя' } });
    fireEvent.blur(nameInput);

    await waitFor(() =>
      expect(update).toHaveBeenCalledWith(10, 101, { name: 'Новое имя' }),
    );
    expect(await screen.findByTestId('shipment-name')).toHaveTextContent('Новое имя');
  });

  it('returns to the shipment page and invalidates AD-16 caches after the whole cart is added', async () => {
    const project = makeProject({ bookings: [] });
    const create = vi.spyOn(bookingsService, 'create').mockResolvedValue({} as Booking);
    const { queryClient } = renderPage(project, '/projects/10/shipments/101/add-equipment', {
      equipmentItems: [makeEquipment(11, 'Камера Sony')],
    });
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

    fireEvent.click(
      await screen.findByRole('button', { name: 'Добавить в корзину: Камера Sony' }),
    );
    fireEvent.click(screen.getByTestId('add-to-project'));

    expect(await screen.findByText('shipment page')).toBeInTheDocument();
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create.mock.calls[0][0]).toMatchObject({
      project_id: 10,
      shipment_id: 101,
      equipment_id: 11,
    });
    const keys = invalidateSpy.mock.calls.map(([arg]) =>
      JSON.stringify((arg as { queryKey: unknown }).queryKey),
    );
    expect(keys).toContain(JSON.stringify(['shipments', 'detail', 10, 101]));
    expect(keys).toContain(JSON.stringify(['shipments', 'bookings', 10, 101]));
    expect(keys).toContain(JSON.stringify(['shipments', 'list', 10]));
    expect(keys).toContain(JSON.stringify(['projects', 'detail', 10]));
    expect(keys).toContain(JSON.stringify(['projects']));
    expect(keys).toContain(JSON.stringify(['bookings']));
    expect(keys).toContain(JSON.stringify(['equipment', 11, 'history']));
    expect(keys).toContain(JSON.stringify(['equipment', 11]));
  });

  it('stays on the page with the failed positions and reasons on partial success', async () => {
    const project = makeProject({ bookings: [] });
    vi.spyOn(bookingsService, 'create').mockImplementation(async (data) => {
      if (data.equipment_id === 12) throw new Error('Конфликт с проектом «Триггер»');
      return {} as never;
    });
    renderPage(project, '/projects/10/shipments/101/add-equipment', {
      equipmentItems: [
        makeEquipment(11, 'Камера Sony'),
        makeEquipment(12, 'Кабель BNC'),
      ],
    });

    fireEvent.click(
      await screen.findByRole('button', { name: 'Добавить в корзину: Камера Sony' }),
    );
    fireEvent.click(
      await screen.findByRole('button', { name: 'Добавить в корзину: Кабель BNC' }),
    );
    fireEvent.click(screen.getByTestId('add-to-project'));

    expect(await screen.findByTestId('add-equipment-result-banner')).toHaveTextContent(
      'Добавлено 1 из 2',
    );
    expect(screen.queryByText('shipment page')).not.toBeInTheDocument();
    expect(screen.getByTestId('shipment-editor-header')).toBeInTheDocument();

    const cart = within(screen.getByTestId('add-equipment-cart'));
    expect(cart.queryByTestId('cart-item-11')).not.toBeInTheDocument();
    expect(cart.getByTestId('cart-item-12')).toBeInTheDocument();
    expect(screen.getByTestId('add-equipment-cart')).toHaveTextContent(
      'Конфликт с проектом «Триггер»',
    );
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
          status: ShipmentStatus.BOOKED,
        },
      ],
    });
    renderPage(project);
    expect(await screen.findByTestId('add-equipment-no-shipment')).toHaveTextContent(
      'не найдено',
    );
  });
});
