import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { toast } from 'sonner';
import ProjectAcceptancePage from '../ProjectAcceptancePage';
import { BookingStatus, PaymentStatus } from '../../../../services/bookings';
import { clientsService } from '../../../../services/clients';
import { projectsService } from '../../../../services/projects';
import { shipmentsService } from '../../../../services/shipments';
import { Project, ProjectStatus, ShipmentStatus } from '../../../../types/project';
import type { ShipmentBooking, ShipmentWithBookings } from '../../../../types/shipment';
import { queryKeys } from '../../../../lib/queryKeys';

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

function makeShipmentDetail(
  project: Project,
  shipmentId: number,
  statusOverride?: ShipmentStatus,
): ShipmentWithBookings {
  const summary = (project.shipments ?? []).find((item) => item.id === shipmentId);
  if (!summary) throw new Error('Shipment not found');
  return {
    ...summary,
    status: statusOverride ?? summary.status,
    project_id: project.id,
    bookings: (project.bookings ?? []).filter(
      (booking) => booking.shipment_id === shipmentId,
    ) as unknown as ShipmentBooking[],
  } as ShipmentWithBookings;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function NavigateHelper() {
  const navigate = useNavigate();
  return (
    <button
      type="button"
      data-testid="go-shipment-102-acceptance"
      onClick={() => navigate('/projects/10/shipments/102/acceptance')}
    >
      go
    </button>
  );
}

function renderPage(
  project: Project,
  path = '/projects/10/acceptance',
  detailStatusByShipment: Record<number, ShipmentStatus> = {},
  detailOverride?: (
    projectId: number,
    shipmentId: number,
  ) => Promise<ShipmentWithBookings>,
) {
  const serverDetails = new Map<number, ShipmentWithBookings>();
  const detailFor = (shipmentId: number): ShipmentWithBookings => {
    const cached = serverDetails.get(shipmentId);
    if (cached) return cached;
    const detail = makeShipmentDetail(
      project,
      shipmentId,
      detailStatusByShipment[shipmentId],
    );
    serverDetails.set(shipmentId, detail);
    return detail;
  };

  vi.spyOn(projectsService, 'getById').mockResolvedValue(project);
  vi.spyOn(shipmentsService, 'getById').mockImplementation(
    async (projectId, shipmentId) =>
      detailOverride
        ? detailOverride(projectId, shipmentId)
        : detailFor(shipmentId),
  );
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const utils = render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[path]}>
        <NavigateHelper />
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
  return { ...utils, queryClient, serverDetails };
}

async function editInlineName(value: string) {
  fireEvent.click(await screen.findByTestId('shipment-name'));
  const input = screen.getByLabelText('Название отгрузки');
  fireEvent.change(input, { target: { value } });
  fireEvent.blur(input);
  await waitFor(() =>
    expect(screen.queryByLabelText('Название отгрузки')).not.toBeInTheDocument(),
  );
}

async function openHeaderPeriod(): Promise<HTMLInputElement> {
  fireEvent.click(screen.getByLabelText('Даты отгрузки'));
  await waitFor(() => {
    expect(
      document.querySelector(
        '[data-radix-popper-content-wrapper] [data-state="open"] input[placeholder="Выберите период"]',
      ),
    ).not.toBeNull();
  });
  return document.querySelector(
    '[data-radix-popper-content-wrapper] [data-state="open"] input[placeholder="Выберите период"]',
  ) as HTMLInputElement;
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
  it('labels the project, client, selected shipment and its period without status badges and with notes on the right', async () => {
    renderPage(makeProject());
    const header = await screen.findByTestId('acceptance-header');
    expect(within(header).getByRole('heading')).toHaveTextContent('Приёмка оборудования');
    const meta = screen.getByTestId('acceptance-page-meta');
    expect(meta).toHaveTextContent('Проект:');
    expect(meta).toHaveTextContent('Шахты');
    expect(meta).toHaveTextContent('Клиент:');
    expect(meta).toHaveTextContent('Черных Максим');
    expect(meta).toHaveTextContent('Отгрузка:');
    expect(meta).toHaveTextContent('Отгрузка №1');
    expect(meta).toHaveTextContent('Период отгрузки:');
    expect(meta).toHaveTextContent('17.05.2026');
    expect(meta).not.toHaveTextContent('Активен');
    expect(screen.queryByTestId('shipment-status')).not.toBeInTheDocument();
    expect(screen.queryByTestId('shipment-positions-count')).not.toBeInTheDocument();
    const notesColumn = screen.getByTestId('shipment-header-notes');
    expect(within(notesColumn).getByText('Заметки')).toBeInTheDocument();
    expect(within(notesColumn).getByTestId('shipment-notes')).toHaveTextContent(
      'Добавить заметки',
    );
    expect(
      screen.getByTestId('shipment-header-meta').compareDocumentPosition(notesColumn) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(header.querySelectorAll('input, textarea')).toHaveLength(0);
  });

  it('uses the shipment from the nested route', async () => {
    renderPage(makeProject(), '/projects/10/shipments/102/acceptance');
    await screen.findByText('Приёмка оборудования');
    const meta = screen.getByTestId('acceptance-page-meta');
    expect(meta).toHaveTextContent('Отгрузка №2');
    expect(meta).toHaveTextContent('20.05.2026');
  });

  it('renders the header from the shipment summary while the detail is loading', async () => {
    const project = makeProject();
    const pending = deferred<ShipmentWithBookings>();
    renderPage(
      project,
      '/projects/10/shipments/101/acceptance',
      {},
      async () => pending.promise,
    );
    await screen.findByText('Приёмка оборудования');
    expect(screen.getByTestId('acceptance-shipment-loading')).toBeInTheDocument();
    const header = screen.getByTestId('acceptance-header-fallback');
    expect(within(header).getByRole('heading')).toHaveTextContent(
      'Приёмка оборудования',
    );
    const meta = screen.getByTestId('acceptance-page-meta');
    expect(meta).toHaveTextContent('Шахты');
    expect(meta).toHaveTextContent('Черных Максим');
    expect(meta).toHaveTextContent('Отгрузка №1');
    expect(meta).toHaveTextContent('17.05.2026');
    expect(header.querySelectorAll('input, textarea')).toHaveLength(0);
    const fallbackNotes = within(header).getByTestId('shipment-notes');
    expect(fallbackNotes).toBeDisabled();
    expect(fallbackNotes).toHaveTextContent('—');
    expect(fallbackNotes).not.toHaveTextContent('Добавить заметки');
    expect(fallbackNotes).not.toHaveAttribute('title');

    await act(async () => {
      pending.resolve(makeShipmentDetail(project, 101));
    });
    expect(await screen.findByTestId('acceptance-list')).toBeInTheDocument();
    expect(screen.getByTestId('acceptance-header')).toBeInTheDocument();
  });

  it('keeps the header with project and shipment info when the detail fails', async () => {
    renderPage(
      makeProject(),
      '/projects/10/shipments/101/acceptance',
      {},
      async () => {
        throw new Error('Деталь недоступна');
      },
    );
    expect(
      await screen.findByTestId('acceptance-shipment-error'),
    ).toBeInTheDocument();
    const header = screen.getByTestId('acceptance-header-fallback');
    const meta = screen.getByTestId('acceptance-page-meta');
    expect(within(header).getByRole('heading')).toHaveTextContent(
      'Приёмка оборудования',
    );
    expect(meta).toHaveTextContent('Шахты');
    expect(meta).toHaveTextContent('Отгрузка №1');
    expect(meta).toHaveTextContent('17.05.2026');
  });

  it('does not show the shipment status in the header and locks dates for COMPLETED', async () => {
    renderPage(
      makeProject({ status: ProjectStatus.ACTIVE }),
      '/projects/10/shipments/102/acceptance',
      { 102: ShipmentStatus.COMPLETED },
    );
    await screen.findByTestId('acceptance-list');
    const meta = screen.getByTestId('acceptance-page-meta');
    expect(meta).not.toHaveTextContent('Завершен');
    expect(meta).not.toHaveTextContent('Бронь');
    expect(screen.queryByTestId('shipment-status')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Даты отгрузки')).toBeDisabled();
    expect(screen.getByTestId('shipment-period-locked')).toBeInTheDocument();
  });

  it.each([ShipmentStatus.BOOKED, ShipmentStatus.OVERDUE])(
    'does not fall back to the raw %s enum in the acceptance header',
    async (status) => {
      const view = renderPage(
        makeProject({ status: ProjectStatus.ACTIVE }),
        '/projects/10/shipments/102/acceptance',
        { 102: status },
      );
      await screen.findByTestId('acceptance-header');
      const header = screen.getByTestId('acceptance-header');
      expect(header).not.toHaveTextContent(String(status));
      expect(screen.queryByTestId('shipment-status')).not.toBeInTheDocument();
      view.unmount();
    },
  );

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

describe('ProjectAcceptancePage — inline header editing', () => {
  it('saves a changed shipment name on blur with a touched-only PATCH', async () => {
    const project = makeProject();
    const view = renderPage(project);
    await screen.findByTestId('acceptance-header');
    const updated = { ...makeShipmentDetail(project, 101), name: 'Камера 1' };
    view.serverDetails.set(101, updated);
    const update = vi.spyOn(shipmentsService, 'update').mockResolvedValue(updated);

    fireEvent.click(screen.getByTestId('shipment-name'));
    const input = screen.getByLabelText('Название отгрузки');
    fireEvent.change(input, { target: { value: 'Камера 1' } });
    expect(update).not.toHaveBeenCalled();
    fireEvent.blur(input);

    await waitFor(() =>
      expect(update).toHaveBeenCalledWith(10, 101, { name: 'Камера 1' }),
    );
    expect(update).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(screen.getByTestId('shipment-name')).toHaveTextContent('Камера 1'),
    );
  });

  it('rejects an empty name on blur without PATCH and restores the saved value', async () => {
    const project = makeProject();
    renderPage(project);
    await screen.findByTestId('acceptance-header');
    const update = vi.spyOn(shipmentsService, 'update');

    fireEvent.click(screen.getByTestId('shipment-name'));
    const input = screen.getByLabelText('Название отгрузки');
    fireEvent.change(input, { target: { value: '   ' } });
    fireEvent.blur(input);

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Введите название отгрузки'),
    );
    expect(screen.queryByLabelText('Название отгрузки')).not.toBeInTheDocument();
    expect(screen.getByTestId('shipment-name')).toHaveTextContent('Отгрузка №1');
    expect(update).not.toHaveBeenCalled();
  });

  it('saves changed notes on blur only and rolls notes back on error', async () => {
    const project = makeProject();
    const view = renderPage(project);
    await screen.findByTestId('acceptance-header');
    const updated = { ...makeShipmentDetail(project, 101), notes: 'Забрать утром' };
    view.serverDetails.set(101, updated);
    const update = vi.spyOn(shipmentsService, 'update').mockResolvedValue(updated);

    fireEvent.click(screen.getByTestId('shipment-notes'));
    const notes = screen.getByLabelText('Заметки');
    fireEvent.change(notes, { target: { value: 'Забрать утром' } });
    expect(update).not.toHaveBeenCalled();
    fireEvent.blur(notes);

    await waitFor(() =>
      expect(update).toHaveBeenCalledWith(10, 101, { notes: 'Забрать утром' }),
    );
    expect(update).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(screen.getByTestId('shipment-notes')).toHaveTextContent('Забрать утром'),
    );

    update.mockRejectedValueOnce(new Error('Ошибка заметок'));
    fireEvent.click(screen.getByTestId('shipment-notes'));
    const retryNotes = screen.getByLabelText('Заметки');
    fireEvent.change(retryNotes, { target: { value: 'Не сохранится' } });
    fireEvent.blur(retryNotes);
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Ошибка заметок'));
    await waitFor(() =>
      expect(screen.queryByRole('textbox', { name: 'Заметки' })).not.toBeInTheDocument(),
    );
    expect(screen.getByTestId('shipment-notes')).toHaveTextContent('Забрать утром');
  });

  it('reverts the name and reports the backend error when the name PATCH fails', async () => {
    const project = makeProject();
    renderPage(project);
    await screen.findByTestId('acceptance-header');
    vi.spyOn(shipmentsService, 'update').mockRejectedValue(new Error('Сервер недоступен'));

    fireEvent.click(screen.getByTestId('shipment-name'));
    const input = screen.getByLabelText('Название отгрузки');
    fireEvent.change(input, { target: { value: 'Камера 2' } });
    fireEvent.blur(input);

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Сервер недоступен'),
    );
    await waitFor(() =>
      expect(screen.queryByLabelText('Название отгрузки')).not.toBeInTheDocument(),
    );
    expect(screen.getByTestId('shipment-name')).toHaveTextContent('Отгрузка №1');
  });

  it('saves a different client through the searchable combobox and skips PATCH for the same client', async () => {
    const project = makeProject();
    vi.spyOn(clientsService, 'getAll').mockResolvedValue([
      { id: 1, name: 'Черных Максим', status: 'ACTIVE' },
      { id: 2, name: 'Анна', status: 'ACTIVE' },
    ] as never);
    const view = renderPage(project);
    await screen.findByTestId('acceptance-header');
    await waitFor(() =>
      expect(screen.getByLabelText('Клиент')).toHaveTextContent('Черных Максим'),
    );
    const updated = {
      ...makeShipmentDetail(project, 101),
      contact_client_id: 2,
      contact_client_name: 'Анна',
    };
    view.serverDetails.set(101, updated);
    const update = vi.spyOn(shipmentsService, 'update').mockResolvedValue(updated);

    fireEvent.click(screen.getByLabelText('Клиент'));
    fireEvent.click(await screen.findByRole('option', { name: /Черных Максим/ }));
    expect(update).not.toHaveBeenCalled();

    fireEvent.click(screen.getByLabelText('Клиент'));
    const search = await screen.findByPlaceholderText('Поиск клиента...');
    fireEvent.change(search, { target: { value: 'Анн' } });
    await waitFor(() =>
      expect(screen.queryByRole('option', { name: /Черных/ })).not.toBeInTheDocument(),
    );
    fireEvent.click(await screen.findByRole('option', { name: /Анна/ }));

    await waitFor(() =>
      expect(update).toHaveBeenCalledWith(10, 101, { contact_client_id: 2 }),
    );
    expect(update).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(screen.getByLabelText('Клиент')).toHaveTextContent('Анна'),
    );
  });

  it('reverts the selected client and reports an error when the contact PATCH fails', async () => {
    const project = makeProject();
    vi.spyOn(clientsService, 'getAll').mockResolvedValue([
      { id: 1, name: 'Черных Максим', status: 'ACTIVE' },
      { id: 2, name: 'Анна', status: 'ACTIVE' },
    ] as never);
    renderPage(project);
    await screen.findByTestId('acceptance-header');
    await waitFor(() =>
      expect(screen.getByLabelText('Клиент')).toHaveTextContent('Черных Максим'),
    );
    vi.spyOn(shipmentsService, 'update').mockRejectedValue(new Error('Контакт не сохранён'));

    fireEvent.click(screen.getByLabelText('Клиент'));
    fireEvent.click(await screen.findByRole('option', { name: /Анна/ }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Контакт не сохранён'),
    );
    await waitFor(() =>
      expect(screen.getByLabelText('Клиент')).toHaveTextContent('Черных Максим'),
    );
  });

  it('saves a changed period pair with a PATCH and updates the header period', async () => {
    const project = makeProject();
    const view = renderPage(project);
    await screen.findByTestId('acceptance-header');
    const initial = makeShipmentDetail(project, 101);
    const newStart = new Date(2026, 5, 3, 10, 0).toISOString();
    const newEnd = new Date(2026, 5, 4, 12, 0).toISOString();
    const updated = {
      ...initial,
      start_date: newStart,
      end_date: newEnd,
      bookings: initial.bookings.map((booking) => ({
        ...booking,
        start_date: newStart,
        end_date: newEnd,
      })),
      date_conflicts: [],
    };
    view.serverDetails.set(101, updated);
    const update = vi.spyOn(shipmentsService, 'update').mockResolvedValue(updated);

    const periodInput = await openHeaderPeriod();
    fireEvent.change(periodInput, {
      target: { value: '03.06.2026 10:00 - 04.06.2026 12:00' },
    });
    fireEvent.blur(periodInput);

    await waitFor(() =>
      expect(update).toHaveBeenCalledWith(10, 101, {
        start_date: newStart,
        end_date: newEnd,
      }),
    );
    await waitFor(() =>
      expect(screen.getByTestId('shipment-period')).toHaveTextContent(/03\.06\.2026/),
    );
    expect(screen.getByTestId('shipment-period')).toHaveTextContent(/04\.06\.2026/);
  });

  it('rolls the period back and reports the error when the period PATCH fails', async () => {
    const project = makeProject();
    renderPage(project);
    await screen.findByTestId('acceptance-header');
    vi.spyOn(shipmentsService, 'update').mockRejectedValue(new Error('Нет доступа'));

    const periodInput = await openHeaderPeriod();
    const savedDisplay = periodInput.value;
    fireEvent.change(periodInput, {
      target: { value: '03.06.2026 10:00 - 04.06.2026 12:00' },
    });
    fireEvent.blur(periodInput);

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Нет доступа'));
    await waitFor(() =>
      expect(screen.getByTestId('shipment-period')).toHaveTextContent(/10\.05\.2026/),
    );
    // The failed PATCH keeps the picker open with the saved period restored.
    const restoredPicker = (await screen.findByPlaceholderText(
      'Выберите период',
    )) as HTMLInputElement;
    expect(restoredPicker.value).toBe(savedDisplay);
  });

  it('warns about date conflicts while keeping the new period', async () => {
    const project = makeProject();
    const view = renderPage(project);
    await screen.findByTestId('acceptance-header');
    const initial = makeShipmentDetail(project, 101);
    const newStart = new Date(2026, 5, 3, 10, 0).toISOString();
    const newEnd = new Date(2026, 5, 4, 12, 0).toISOString();
    const updated = {
      ...initial,
      start_date: newStart,
      end_date: newEnd,
      date_conflicts: [
        {
          booking_id: initial.bookings[0].id,
          equipment_id: initial.bookings[0].equipment_id,
          current_start_date: initial.bookings[0].start_date,
          current_end_date: initial.bookings[0].end_date,
          requested_start_date: newStart,
          requested_end_date: newEnd,
          reason: 'equipment_unavailable',
        },
      ],
    };
    view.serverDetails.set(101, updated);
    vi.spyOn(shipmentsService, 'update').mockResolvedValue(updated);

    const periodInput = await openHeaderPeriod();
    fireEvent.change(periodInput, {
      target: { value: '03.06.2026 10:00 - 04.06.2026 12:00' },
    });
    fireEvent.blur(periodInput);

    await waitFor(() =>
      expect(toast.warning).toHaveBeenCalledWith(
        'Период обновлён, но часть позиций сохранена с прежними датами',
      ),
    );
    const warning = await screen.findByTestId('shipment-date-conflicts');
    expect(warning).toHaveTextContent('Камера Sony');
    expect(warning).toHaveTextContent('Оборудование недоступно на выбранный период');
    await waitFor(() =>
      expect(screen.getByTestId('shipment-period')).toHaveTextContent(/03\.06\.2026/),
    );
  });

  it('invalidates AD-16 caches and equipment history after a header PATCH', async () => {
    const project = makeProject();
    const view = renderPage(project);
    await screen.findByTestId('acceptance-header');
    const updated = { ...makeShipmentDetail(project, 101), name: 'Камера 1' };
    view.serverDetails.set(101, updated);
    vi.spyOn(shipmentsService, 'update').mockResolvedValue(updated);
    const invalidateSpy = vi.spyOn(view.queryClient, 'invalidateQueries');

    await editInlineName('Камера 1');
    await waitFor(() =>
      expect(screen.queryByTestId('shipment-name-saving')).not.toBeInTheDocument(),
    );

    const keys = invalidateSpy.mock.calls.map(([arg]) =>
      JSON.stringify((arg as { queryKey: unknown }).queryKey),
    );
    expect(keys).toContain(JSON.stringify(['shipments', 'detail', 10, 101]));
    expect(keys).toContain(JSON.stringify(['shipments', 'bookings', 10, 101]));
    expect(keys).toContain(JSON.stringify(['shipments', 'list', 10]));
    expect(keys).toContain(JSON.stringify(['projects', 'detail', 10]));
    expect(keys).toContain(JSON.stringify(['projects']));
    expect(keys).toContain(JSON.stringify(['bookings']));
    expect(keys).toContain(JSON.stringify(['clients', 'projects']));
    expect(keys).toContain(JSON.stringify(['equipment', 100, 'history']));
  });

  it.each([ShipmentStatus.COMPLETED, ShipmentStatus.CANCELLED])(
    'locks dates in %s while name, contact and notes still PATCH',
    async (status) => {
      const project = makeProject();
      vi.spyOn(clientsService, 'getAll').mockResolvedValue([
        { id: 1, name: 'Черных Максим', status: 'ACTIVE' },
        { id: 2, name: 'Анна', status: 'ACTIVE' },
      ] as never);
      const view = renderPage(project, '/projects/10/acceptance', { 101: status });
      await screen.findByTestId('acceptance-header');
      let server = makeShipmentDetail(project, 101, status);
      const update = vi
        .spyOn(shipmentsService, 'update')
        .mockImplementation(async (_projectId, _shipmentId, payload) => {
          server = {
            ...server,
            ...(payload.name !== undefined ? { name: payload.name } : {}),
            ...(payload.notes !== undefined ? { notes: payload.notes } : {}),
            ...(payload.contact_client_id !== undefined
              ? {
                  contact_client_id: payload.contact_client_id,
                  contact_client_name:
                    payload.contact_client_id === 2 ? 'Анна' : server.contact_client_name,
                }
              : {}),
          };
          view.serverDetails.set(101, server);
          return server;
        });

      const periodTrigger = screen.getByLabelText('Даты отгрузки');
      expect(periodTrigger).toBeDisabled();
      expect(screen.getByTestId('shipment-period-locked')).toBeInTheDocument();
      fireEvent.click(periodTrigger);
      expect(screen.queryByPlaceholderText('Выберите период')).not.toBeInTheDocument();

      fireEvent.click(screen.getByTestId('shipment-name'));
      const nameInput = screen.getByLabelText('Название отгрузки');
      fireEvent.change(nameInput, { target: { value: 'Новое имя' } });
      fireEvent.blur(nameInput);
      await waitFor(() =>
        expect(update).toHaveBeenCalledWith(10, 101, { name: 'Новое имя' }),
      );

      fireEvent.click(screen.getByTestId('shipment-notes'));
      const notesInput = screen.getByLabelText('Заметки');
      fireEvent.change(notesInput, { target: { value: 'Заметки в статусе' } });
      fireEvent.blur(notesInput);
      await waitFor(() =>
        expect(update).toHaveBeenCalledWith(10, 101, { notes: 'Заметки в статусе' }),
      );

      await waitFor(() =>
        expect(screen.getByLabelText('Клиент')).toHaveTextContent('Черных Максим'),
      );
      fireEvent.click(screen.getByLabelText('Клиент'));
      fireEvent.click(await screen.findByRole('option', { name: /Анна/ }));
      await waitFor(() =>
        expect(update).toHaveBeenCalledWith(10, 101, { contact_client_id: 2 }),
      );
      expect(
        update.mock.calls.some(
          ([, , payload]) =>
            'start_date' in (payload ?? {}) || 'end_date' in (payload ?? {}),
        ),
      ).toBe(false);
    },
  );

  it('serializes header PATCHes so a second field waits for the first to finish', async () => {
    const project = makeProject();
    const view = renderPage(project);
    await screen.findByTestId('acceptance-header');
    const initial = makeShipmentDetail(project, 101);
    const first = deferred<ShipmentWithBookings>();
    const updated = { ...initial, notes: 'Заметка' };
    view.serverDetails.set(101, updated);
    const update = vi
      .spyOn(shipmentsService, 'update')
      .mockReturnValueOnce(first.promise)
      .mockResolvedValue(updated);

    fireEvent.click(screen.getByTestId('shipment-name'));
    const nameInput = screen.getByLabelText('Название отгрузки');
    fireEvent.change(nameInput, { target: { value: 'Камера 1' } });
    fireEvent.blur(nameInput);
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith(10, 101, { name: 'Камера 1' }),
    );
    expect(update).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('shipment-notes'));
    const notesInput = screen.getByLabelText('Заметки');
    fireEvent.change(notesInput, { target: { value: 'Заметка' } });
    fireEvent.blur(notesInput);
    await waitFor(() =>
      expect(screen.getByTestId('shipment-notes-saving')).toBeInTheDocument(),
    );
    expect(update).toHaveBeenCalledTimes(1);

    await act(async () => {
      first.resolve({ ...initial, name: 'Камера 1' });
    });
    await waitFor(() => expect(update).toHaveBeenCalledTimes(2));
    expect(update).toHaveBeenNthCalledWith(2, 10, 101, { notes: 'Заметка' });
  });

  it('resets conflicts and transient state when switching to another cached shipment', async () => {
    const project = makeProject();
    const view = renderPage(project, '/projects/10/shipments/101/acceptance');
    await screen.findByTestId('acceptance-list');
    const initial = makeShipmentDetail(project, 101);
    const newStart = new Date(2026, 5, 3, 10, 0).toISOString();
    const newEnd = new Date(2026, 5, 4, 12, 0).toISOString();
    const withConflict = {
      ...initial,
      start_date: newStart,
      end_date: newEnd,
      date_conflicts: [
        {
          booking_id: initial.bookings[0].id,
          equipment_id: initial.bookings[0].equipment_id,
          current_start_date: initial.bookings[0].start_date,
          current_end_date: initial.bookings[0].end_date,
          requested_start_date: newStart,
          requested_end_date: newEnd,
          reason: 'equipment_unavailable',
        },
      ],
    };
    view.serverDetails.set(101, withConflict);
    vi.spyOn(shipmentsService, 'update').mockResolvedValue(withConflict);

    const periodInput = await openHeaderPeriod();
    fireEvent.change(periodInput, {
      target: { value: '03.06.2026 10:00 - 04.06.2026 12:00' },
    });
    fireEvent.blur(periodInput);
    expect(
      await screen.findByTestId('shipment-date-conflicts'),
    ).toBeInTheDocument();

    // Preload the next shipment detail so the same header instance stays
    // mounted while only the shipment prop changes.
    view.queryClient.setQueryData(
      queryKeys.shipment.detail(10, 102),
      makeShipmentDetail(project, 102),
    );
    fireEvent.click(screen.getByTestId('go-shipment-102-acceptance'));

    await waitFor(() =>
      expect(screen.getByTestId('acceptance-page-meta')).toHaveTextContent(
        'Отгрузка №2',
      ),
    );
    expect(
      screen.queryByTestId('shipment-date-conflicts'),
    ).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText('Выберите период')).not.toBeInTheDocument();
  });
});
