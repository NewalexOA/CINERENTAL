import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { toast } from 'sonner';
import { format } from 'date-fns';
import { DATE_TIME_FORMAT } from '../../../../lib/date-formats';
import ShipmentPage from '../ShipmentPage';
import { clientsService } from '../../../../services/clients';
import { projectsService } from '../../../../services/projects';
import { shipmentsService } from '../../../../services/shipments';
import { ClientStatus } from '../../../../types/client';
import { ProjectStatus, ShipmentStatus } from '../../../../types/project';
import { ShipmentWithBookings } from '../../../../types/shipment';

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

const shipmentFixture: ShipmentWithBookings = {
  id: 101,
  project_id: 10,
  project_name: 'Шахты',
  number: 1,
  name: 'Отгрузка №1',
  contact_client_id: 1,
  contact_client_name: 'Черных Максим',
  start_date: '2026-05-10T09:00:00Z',
  end_date: '2026-05-17T12:00:00Z',
  status: ShipmentStatus.ACTIVE,
  description: 'Описание отгрузки',
  notes: 'Заметки отгрузки',
  bookings: [
    {
      id: 1,
      project_id: 10,
      shipment_id: 101,
      contact_client_id: 1,
      equipment_id: 100,
      equipment_name: 'Камера Sony',
      serial_number: 'SN-1',
      barcode: 'BC-1',
      category_name: 'Камеры',
      start_date: '2026-05-10T09:00:00Z',
      end_date: '2026-05-12T09:00:00Z',
      actual_return_date: null,
      booking_status: 'ACTIVE',
      payment_status: 'PENDING',
      quantity: 1,
      has_different_dates: true,
    },
    {
      id: 2,
      project_id: 10,
      shipment_id: 101,
      contact_client_id: 1,
      equipment_id: 101,
      equipment_name: 'Штатив',
      barcode: 'BC-2',
      category_name: 'Аксессуары',
      start_date: '2026-05-10T09:00:00Z',
      end_date: '2026-05-17T12:00:00Z',
      actual_return_date: null,
      booking_status: 'ACTIVE',
      payment_status: 'PENDING',
      quantity: 2,
      has_different_dates: false,
    },
  ],
};

/** Radix Select needs the pointer-capture methods jsdom does not implement. */
function openRadixSelect(trigger: HTMLElement) {
  if (!trigger.hasPointerCapture) trigger.hasPointerCapture = () => false;
  if (!trigger.releasePointerCapture) trigger.releasePointerCapture = () => undefined;
  fireEvent.pointerDown(trigger);
  fireEvent.click(trigger);
}

function renderPage(path = '/projects/10/shipments/101') {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const utils = render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/projects/:id/shipments/:shipmentId" element={<ShipmentPage />} />
          <Route
            path="/projects/:id/shipments/:shipmentId/add-equipment"
            element={<div>add equipment route</div>}
          />
          <Route
            path="/projects/:id/shipments/:shipmentId/acceptance"
            element={<div>acceptance route</div>}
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
});

let currentShipment: ShipmentWithBookings;

beforeEach(() => {
  vi.clearAllMocks();
  currentShipment = {
    ...shipmentFixture,
    bookings: shipmentFixture.bookings.map((booking) => ({ ...booking })),
  };
  vi.spyOn(shipmentsService, 'getById').mockImplementation(
    async () => currentShipment,
  );
  vi.spyOn(shipmentsService, 'update').mockImplementation(
    async (_projectId, _shipmentId, data) => {
      const contactNames: Record<number, string> = {
        1: 'Черных Максим',
        2: 'Иванова Анна',
      };
      currentShipment = {
        ...currentShipment,
        ...data,
        contact_client_name:
          data.contact_client_id !== undefined
            ? contactNames[data.contact_client_id] ?? currentShipment.contact_client_name
            : currentShipment.contact_client_name,
      };
      return currentShipment;
    },
  );
  vi.spyOn(clientsService, 'getAll').mockResolvedValue([
    { id: 1, name: 'Черных Максим', status: ClientStatus.ACTIVE },
    { id: 2, name: 'Иванова Анна', status: ClientStatus.ACTIVE },
    { id: 3, name: 'Архивный Клиент', status: ClientStatus.ARCHIVED },
  ] as never);
  vi.spyOn(projectsService, 'getById').mockResolvedValue({
    id: 10,
    name: 'Шахты',
    client_id: 1,
    status: ProjectStatus.ACTIVE,
    bookings: [],
  } as never);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ShipmentPage', () => {
  it('shows the shipment header and only its positions', async () => {
    renderPage();
    await screen.findByText('Отгрузка №1');
    expect(screen.getByText('Шахты')).toBeInTheDocument();
    expect(screen.getByText('Черных Максим')).toBeInTheDocument();
    expect(screen.getAllByText(/10\.05\.2026 – 17\.05\.2026/).length).toBeGreaterThan(0);
    expect(screen.getByText('Активен')).toBeInTheDocument();
    expect(screen.getByText('Камера Sony')).toBeInTheDocument();
    expect(screen.getByText('Штатив')).toBeInTheDocument();
    expect(screen.getByTestId('shipment-description')).toHaveTextContent(
      'Описание отгрузки',
    );
    expect(screen.getByTestId('shipment-notes')).toHaveTextContent('Заметки отгрузки');
  });

  it('navigates to the nested add and acceptance pages and back to the project', async () => {
    renderPage();
    await screen.findByText('Отгрузка №1');
    fireEvent.click(screen.getByTestId('add-equipment-open'));
    expect(await screen.findByText('add equipment route')).toBeInTheDocument();
  });

  it('opens acceptance of the selected shipment', async () => {
    renderPage();
    await screen.findByText('Отгрузка №1');
    fireEvent.click(screen.getByTestId('acceptance-open'));
    expect(await screen.findByText('acceptance route')).toBeInTheDocument();
  });

  it('returns to the project card', async () => {
    renderPage();
    await screen.findByText('Отгрузка №1');
    fireEvent.click(screen.getByTestId('shipment-back'));
    expect(await screen.findByText('project page')).toBeInTheDocument();
  });

  it('opens shipment print in a new tab on the same origin', async () => {
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
    renderPage();
    await screen.findByText('Отгрузка №1');
    fireEvent.click(screen.getByTestId('print-shipment'));
    expect(openSpy).toHaveBeenCalledWith(
      '/api/v1/projects/10/shipments/101/print',
      '_blank',
    );
  });

  it('updates name, description and notes through the edit dialog', async () => {
    renderPage();
    await screen.findByText('Отгрузка №1');
    fireEvent.click(screen.getByTestId('edit-shipment-open'));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Название отгрузки'), {
      target: { value: 'Камера 1' },
    });
    fireEvent.change(within(dialog).getByLabelText('Описание'), {
      target: { value: 'Новое описание' },
    });
    fireEvent.change(within(dialog).getByLabelText('Заметки'), {
      target: { value: 'Новые заметки' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Сохранить' }));

    await waitFor(() => expect(shipmentsService.update).toHaveBeenCalledTimes(1));
    expect(shipmentsService.update).toHaveBeenCalledWith(10, 101, {
      name: 'Камера 1',
      description: 'Новое описание',
      notes: 'Новые заметки',
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(await screen.findByText('Камера 1')).toBeInTheDocument();
  });

  it('omits unchanged contact and status when only name and notes change', async () => {
    renderPage();
    await screen.findByText('Отгрузка №1');
    fireEvent.click(screen.getByTestId('edit-shipment-open'));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Название отгрузки'), {
      target: { value: 'Камера 2' },
    });
    fireEvent.change(within(dialog).getByLabelText('Заметки'), {
      target: { value: 'Только заметки' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Сохранить' }));

    await waitFor(() => expect(shipmentsService.update).toHaveBeenCalledTimes(1));
    expect(shipmentsService.update).toHaveBeenCalledWith(10, 101, {
      name: 'Камера 2',
      notes: 'Только заметки',
    });
  });

  it('does not submit an empty shipment name', async () => {
    renderPage();
    await screen.findByText('Отгрузка №1');
    fireEvent.click(screen.getByTestId('edit-shipment-open'));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Название отгрузки'), {
      target: { value: '   ' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Сохранить' }));
    expect(shipmentsService.update).not.toHaveBeenCalled();
  });

  it('keeps the dialog open with the typed values when PATCH is rejected', async () => {
    vi.spyOn(shipmentsService, 'update').mockRejectedValue(
      new Error('Сервер отклонил обновление'),
    );
    renderPage();
    await screen.findByText('Отгрузка №1');
    fireEvent.click(screen.getByTestId('edit-shipment-open'));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Название отгрузки'), {
      target: { value: 'Несохранённое имя' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Сохранить' }));

    await waitFor(() => expect(shipmentsService.update).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Сервер отклонил обновление'),
    );
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Название отгрузки')).toHaveValue(
      'Несохранённое имя',
    );
  });

  it('updates contact and status through the edit dialog', async () => {
    renderPage();
    await screen.findByText('Отгрузка №1');
    fireEvent.click(screen.getByTestId('edit-shipment-open'));
    const dialog = await screen.findByRole('dialog');

    const contactTrigger = within(dialog).getByLabelText('Контактное лицо');
    openRadixSelect(contactTrigger);
    fireEvent.click(await screen.findByRole('option', { name: 'Иванова Анна' }));

    const statusTrigger = within(dialog).getByLabelText('Статус');
    openRadixSelect(statusTrigger);
    fireEvent.click(await screen.findByRole('option', { name: 'Завершен' }));

    fireEvent.click(within(dialog).getByRole('button', { name: 'Сохранить' }));

    await waitFor(() => expect(shipmentsService.update).toHaveBeenCalledTimes(1));
    expect(shipmentsService.update).toHaveBeenCalledWith(10, 101, {
      contact_client_id: 2,
      status: ShipmentStatus.COMPLETED,
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(await screen.findByText('Иванова Анна')).toBeInTheDocument();
    expect(screen.getByText('Завершен')).toBeInTheDocument();
  });

  it('offers only active clients in the contact select', async () => {
    renderPage();
    await screen.findByText('Отгрузка №1');
    fireEvent.click(screen.getByTestId('edit-shipment-open'));
    const dialog = await screen.findByRole('dialog');
    openRadixSelect(within(dialog).getByLabelText('Контактное лицо'));

    expect(await screen.findByRole('option', { name: 'Иванова Анна' })).toBeInTheDocument();
    expect(
      screen.queryByRole('option', { name: 'Архивный Клиент' }),
    ).not.toBeInTheDocument();
  });

  it('keeps an archived current contact as fallback and omits it when unchanged', async () => {
    currentShipment = {
      ...currentShipment,
      contact_client_id: 3,
      contact_client_name: 'Архивный Клиент',
    };
    renderPage();
    await screen.findByText('Отгрузка №1');
    fireEvent.click(screen.getByTestId('edit-shipment-open'));
    const dialog = await screen.findByRole('dialog');
    const contactTrigger = within(dialog).getByLabelText('Контактное лицо');
    expect(contactTrigger).toHaveTextContent('Архивный Клиент');
    openRadixSelect(contactTrigger);

    expect(
      await screen.findByRole('option', { name: 'Архивный Клиент' }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('option', { name: 'Архивный Клиент' }));
    fireEvent.change(within(dialog).getByLabelText('Название отгрузки'), {
      target: { value: 'Новое имя отгрузки' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Сохранить' }));

    await waitFor(() => expect(shipmentsService.update).toHaveBeenCalledTimes(1));
    expect(shipmentsService.update).toHaveBeenCalledWith(10, 101, {
      name: 'Новое имя отгрузки',
    });
  });

  it('validates that the contact is selected', async () => {
    currentShipment = {
      ...currentShipment,
      contact_client_id: 0,
      contact_client_name: '',
    };
    renderPage();
    await screen.findByText('Отгрузка №1');
    fireEvent.click(screen.getByTestId('edit-shipment-open'));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Сохранить' }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Выберите контактное лицо'),
    );
    expect(shipmentsService.update).not.toHaveBeenCalled();
  });

  it('shows a loading state while the client list is loading', async () => {
    vi.spyOn(clientsService, 'getAll').mockImplementation(
      () => new Promise(() => {}),
    );
    renderPage();
    await screen.findByText('Отгрузка №1');
    fireEvent.click(screen.getByTestId('edit-shipment-open'));
    const dialog = await screen.findByRole('dialog');

    expect(await within(dialog).findByTestId('clients-loading')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Контактное лицо')).toHaveTextContent(
      'Черных Максим',
    );
  });

  it('shows an error state when the client list fails to load', async () => {
    vi.spyOn(clientsService, 'getAll').mockRejectedValue(new Error('clients down'));
    renderPage();
    await screen.findByText('Отгрузка №1');
    fireEvent.click(screen.getByTestId('edit-shipment-open'));
    const dialog = await screen.findByRole('dialog');

    expect(await within(dialog).findByTestId('clients-error')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Контактное лицо')).toHaveTextContent(
      'Черных Максим',
    );
  });

  it('hides the acceptance button for DRAFT and CANCELLED shipments', async () => {
    currentShipment = { ...currentShipment, status: ShipmentStatus.DRAFT };
    const first = renderPage();
    await screen.findByText('Отгрузка №1');
    expect(screen.queryByTestId('acceptance-open')).not.toBeInTheDocument();
    first.unmount();

    currentShipment = { ...currentShipment, status: ShipmentStatus.CANCELLED };
    renderPage();
    await screen.findByText('Отгрузка №1');
    expect(screen.queryByTestId('acceptance-open')).not.toBeInTheDocument();
  });

  it('shows the acceptance button for COMPLETED shipments', async () => {
    currentShipment = { ...currentShipment, status: ShipmentStatus.COMPLETED };
    renderPage();
    await screen.findByText('Отгрузка №1');
    expect(screen.getByTestId('acceptance-open')).toBeInTheDocument();
  });

  it.each([
    ['Черновик', ShipmentStatus.DRAFT],
    ['Отменен', ShipmentStatus.CANCELLED],
  ])('hides the acceptance button immediately after saving %s', async (label, status) => {
    renderPage();
    await screen.findByText('Отгрузка №1');
    expect(screen.getByTestId('acceptance-open')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('edit-shipment-open'));
    const dialog = await screen.findByRole('dialog');
    openRadixSelect(within(dialog).getByLabelText('Статус'));
    fireEvent.click(await screen.findByRole('option', { name: label }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Сохранить' }));

    await waitFor(() => expect(shipmentsService.update).toHaveBeenCalledWith(
      10,
      101,
      { status },
    ));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.queryByTestId('acceptance-open')).not.toBeInTheDocument();
  });

  it('derives position status from the shipment status, not the project status', async () => {
    vi.spyOn(projectsService, 'getById').mockResolvedValue({
      id: 10,
      name: 'Шахты',
      client_id: 1,
      status: ProjectStatus.CANCELLED,
      bookings: [],
    } as never);
    renderPage();
    await screen.findByText('Отгрузка №1');
    expect(screen.getAllByText('В аренде').length).toBeGreaterThan(0);
    expect(screen.queryByText('Отменено')).not.toBeInTheDocument();
  });

  it('invalidates project list, client projects and position history caches', async () => {
    const { queryClient } = renderPage();
    await screen.findByText('Отгрузка №1');
    queryClient.setQueryData(['projects'], []);
    queryClient.setQueryData(['client-projects', 1], []);
    queryClient.setQueryData(['equipment-bookings', 100], []);
    queryClient.setQueryData(['equipment', 100, 'timeline'], []);
    queryClient.setQueryData(['equipment-bookings', 101], []);
    queryClient.setQueryData(['equipment-bookings', 999], []);

    fireEvent.click(screen.getByTestId('edit-shipment-open'));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Название отгрузки'), {
      target: { value: 'Обновлённая отгрузка' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Сохранить' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    await waitFor(() => {
      expect(queryClient.getQueryState(['projects'])?.isInvalidated).toBe(true);
      expect(queryClient.getQueryState(['client-projects', 1])?.isInvalidated).toBe(true);
      expect(queryClient.getQueryState(['equipment-bookings', 100])?.isInvalidated).toBe(
        true,
      );
      expect(queryClient.getQueryState(['equipment', 100, 'timeline'])?.isInvalidated).toBe(
        true,
      );
      expect(queryClient.getQueryState(['equipment-bookings', 101])?.isInvalidated).toBe(
        true,
      );
    });
    expect(queryClient.getQueryState(['equipment-bookings', 999])?.isInvalidated).toBe(
      false,
    );
  });

  it('sends the shipment period as a pair only when it changes', async () => {
    renderPage();
    await screen.findByText('Отгрузка №1');
    fireEvent.click(screen.getByTestId('edit-shipment-open'));
    const dialog = await screen.findByRole('dialog');
    const periodInput = within(dialog).getByPlaceholderText('Выберите период');
    fireEvent.change(periodInput, {
      target: { value: '20.05.2026 10:00 - 22.05.2026 12:00' },
    });
    fireEvent.blur(periodInput);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Сохранить' }));

    await waitFor(() => expect(shipmentsService.update).toHaveBeenCalledTimes(1));
    expect(shipmentsService.update).toHaveBeenCalledWith(10, 101, {
      start_date: new Date(2026, 4, 20, 10, 0).toISOString(),
      end_date: new Date(2026, 4, 22, 12, 0).toISOString(),
    });
    expect(await screen.findByText(/20\.05\.2026.*22\.05\.2026/)).toBeInTheDocument();
  });

  it('shows date conflicts returned by the PATCH response with time and localized reason', async () => {
    vi.mocked(shipmentsService.update).mockResolvedValueOnce({
      ...currentShipment,
      date_conflicts: [
        {
          booking_id: 1,
          equipment_id: 100,
          current_start_date: '2026-05-10T09:00:00Z',
          current_end_date: '2026-05-17T12:00:00Z',
          requested_start_date: '2026-05-20T10:00:00Z',
          requested_end_date: '2026-05-22T12:00:00Z',
          reason: 'equipment_unavailable',
        },
      ],
    });
    renderPage();
    await screen.findByText('Отгрузка №1');
    fireEvent.click(screen.getByTestId('edit-shipment-open'));
    const dialog = await screen.findByRole('dialog');
    const periodInput = within(dialog).getByPlaceholderText('Выберите период');
    fireEvent.change(periodInput, {
      target: { value: '20.05.2026 10:00 - 22.05.2026 12:00' },
    });
    fireEvent.blur(periodInput);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Сохранить' }));

    const conflictsDialog = await screen.findByTestId('date-conflicts-dialog');
    expect(within(conflictsDialog).getByText('Камера Sony')).toBeInTheDocument();
    const expectedCurrent = `${format(new Date('2026-05-10T09:00:00Z'), DATE_TIME_FORMAT)} – ${format(new Date('2026-05-17T12:00:00Z'), DATE_TIME_FORMAT)}`;
    const expectedRequested = `${format(new Date('2026-05-20T10:00:00Z'), DATE_TIME_FORMAT)} – ${format(new Date('2026-05-22T12:00:00Z'), DATE_TIME_FORMAT)}`;
    expect(
      within(conflictsDialog).getByText(`Текущий период: ${expectedCurrent}`),
    ).toBeInTheDocument();
    expect(
      within(conflictsDialog).getByText(
        `Запрошенный период: ${expectedRequested}`,
      ),
    ).toBeInTheDocument();
    expect(
      within(conflictsDialog).getByText(
        'Оборудование недоступно на выбранный период',
      ),
    ).toBeInTheDocument();
    expect(within(conflictsDialog).queryByText('equipment_unavailable')).not.toBeInTheDocument();
  });

  it('omits the period when only other fields change', async () => {
    renderPage();
    await screen.findByText('Отгрузка №1');
    fireEvent.click(screen.getByTestId('edit-shipment-open'));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Заметки'), {
      target: { value: 'Только заметки' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Сохранить' }));

    await waitFor(() => expect(shipmentsService.update).toHaveBeenCalledTimes(1));
    expect(shipmentsService.update).toHaveBeenCalledWith(10, 101, {
      notes: 'Только заметки',
    });
  });

  it('rejects a cleared period before calling the API', async () => {
    renderPage();
    await screen.findByText('Отгрузка №1');
    fireEvent.click(screen.getByTestId('edit-shipment-open'));
    const dialog = await screen.findByRole('dialog');
    const periodInput = within(dialog).getByPlaceholderText('Выберите период');
    fireEvent.change(periodInput, { target: { value: '' } });
    fireEvent.blur(periodInput);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Сохранить' }));

    expect(shipmentsService.update).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith('Укажите обе даты периода отгрузки');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('rejects a period whose end is not after its start', async () => {
    renderPage();
    await screen.findByText('Отгрузка №1');
    fireEvent.click(screen.getByTestId('edit-shipment-open'));
    const dialog = await screen.findByRole('dialog');
    const periodInput = within(dialog).getByPlaceholderText('Выберите период');
    fireEvent.change(periodInput, {
      target: { value: '20.05.2026 10:00 - 20.05.2026 10:00' },
    });
    fireEvent.blur(periodInput);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Сохранить' }));

    expect(shipmentsService.update).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(
      'Дата окончания должна быть позже даты начала',
    );
  });

  it('keeps user-entered period text when another field re-renders the dialog', async () => {
    renderPage();
    await screen.findByText('Отгрузка №1');
    fireEvent.click(screen.getByTestId('edit-shipment-open'));
    const dialog = await screen.findByRole('dialog');
    const periodInput = within(dialog).getByPlaceholderText('Выберите период');
    fireEvent.change(periodInput, { target: { value: '21.05.2026 10:00' } });
    fireEvent.change(within(dialog).getByLabelText('Название отгрузки'), {
      target: { value: 'Новое имя' },
    });
    expect(periodInput).toHaveValue('21.05.2026 10:00');
  });

  it('preserves unsaved edit form values when the shipment refetches', async () => {
    const { queryClient } = renderPage();
    await screen.findByText('Отгрузка №1');
    fireEvent.click(screen.getByTestId('edit-shipment-open'));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Название отгрузки'), {
      target: { value: 'Черновик правки' },
    });
    expect(within(dialog).getByLabelText('Название отгрузки')).toHaveValue(
      'Черновик правки',
    );

    currentShipment = { ...currentShipment, name: 'Изменено на сервере' };
    await queryClient.refetchQueries({ queryKey: ['shipment', 10, 101] });

    await waitFor(() =>
      expect(shipmentsService.getById).toHaveBeenCalledTimes(2),
    );
    expect(within(dialog).getByLabelText('Название отгрузки')).toHaveValue(
      'Черновик правки',
    );
  });
});
