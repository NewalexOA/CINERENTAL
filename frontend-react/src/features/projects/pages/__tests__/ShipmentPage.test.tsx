import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { toast } from 'sonner';
import { format, isSameMinute, parseISO } from 'date-fns';
import { AxiosError } from 'axios';
import { ApiError } from '../../../../lib/axios';
import { DATE_TIME_FORMAT } from '../../../../lib/date-formats';
import { queryKeys } from '../../../../lib/queryKeys';
import ShipmentPage from '../ShipmentPage';
import { bookingsService } from '../../../../services/bookings';
import { clientsService } from '../../../../services/clients';
import { projectsService } from '../../../../services/projects';
import { shipmentsService } from '../../../../services/shipments';
import { ClientStatus } from '../../../../types/client';
import { ProjectStatus, ShipmentStatus } from '../../../../types/project';
import { ShipmentBooking, ShipmentWithBookings } from '../../../../types/shipment';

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

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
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
const contactNames: Record<number, string> = {
  1: 'Черных Максим',
  2: 'Иванова Анна',
  3: 'Архивный Клиент',
};

beforeEach(() => {
  vi.clearAllMocks();
  currentShipment = {
    ...shipmentFixture,
    bookings: shipmentFixture.bookings.map((booking) => ({ ...booking })),
  };
  vi.spyOn(shipmentsService, 'getById').mockImplementation(
    async () => currentShipment,
  );
  vi.spyOn(shipmentsService, 'getBookingsPaginated').mockImplementation(
    async (_projectId, _shipmentId, params = {}) => {
      const page = params.page ?? 1;
      const size = params.size ?? 20;
      const term = (params.query ?? '').trim().toLowerCase();
      let items: ShipmentBooking[] = currentShipment.bookings;
      if (term.length >= 3) {
        items = items.filter((booking) =>
          [
            booking.equipment_name,
            booking.equipment_description,
            booking.barcode,
            booking.serial_number,
          ].some(
            (value) => typeof value === 'string' && value.toLowerCase().includes(term),
          ),
        );
      }
      const total = items.length;
      const pages = Math.max(1, Math.ceil(total / size));
      const start = (page - 1) * size;
      return {
        items: items.slice(start, start + size),
        total,
        page,
        size,
        pages,
      };
    },
  );
  vi.spyOn(shipmentsService, 'update').mockImplementation(
    async (_projectId, _shipmentId, data) => {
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
  vi.spyOn(bookingsService, 'update').mockImplementation(async (id, data) => {
    const booking = currentShipment.bookings.find((item) => item.id === id);
    if (!booking) throw new Error(`Booking ${id} not found`);
    const nextStart = data.start_date ?? booking.start_date;
    const nextEnd = data.end_date ?? booking.end_date;
    const hasDifferentDates = !(
      isSameMinute(parseISO(nextStart), parseISO(currentShipment.start_date)) &&
      isSameMinute(parseISO(nextEnd), parseISO(currentShipment.end_date))
    );
    const updatedBooking: ShipmentBooking = {
      ...booking,
      ...data,
      start_date: nextStart,
      end_date: nextEnd,
      has_different_dates: hasDifferentDates,
    };
    currentShipment = {
      ...currentShipment,
      bookings: currentShipment.bookings.map((item) =>
        item.id === id ? updatedBooking : item,
      ),
    };
    return updatedBooking as never;
  });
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

  it('wraps the shipment header in the tonal panel with a left accent stripe', async () => {
    renderPage();
    await screen.findByText('Отгрузка №1');
    const panel = screen.getByTestId('shipment-header-panel');
    expect(panel).toHaveClass(
      'rounded-lg',
      'border',
      'border-border',
      'border-l-4',
      'border-l-muted-foreground',
      'bg-muted',
      'p-3',
    );
    expect(panel).toContainElement(screen.getByTestId('shipment-back'));
    expect(panel).toContainElement(screen.getByTestId('shipment-name'));
    expect(panel).toContainElement(screen.getByTestId('print-shipment'));
    expect(panel).toContainElement(screen.getByTestId('shipment-contact'));
    expect(panel).toContainElement(screen.getByTestId('shipment-period'));
    expect(panel).toHaveTextContent('Проект: Шахты');
    expect(panel).toHaveTextContent('Активен');
    expect(panel).not.toContainElement(screen.getByTestId('shipment-description'));
    expect(panel).not.toContainElement(screen.getByTestId('shipment-notes'));
  });

  it('does not render the «Редактировать» button or an edit dialog', async () => {
    renderPage();
    await screen.findByText('Отгрузка №1');
    expect(screen.queryByTestId('edit-shipment-open')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Редактировать/ })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Редактировать отгрузку')).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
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

  it('omits the «Действия» header and keeps the delete column compact', async () => {
    renderPage();
    await screen.findByText('Камера Sony');

    const table = screen.getByRole('table');
    expect(within(table).queryByText('Действия')).not.toBeInTheDocument();
    const headers = within(table).getAllByRole('columnheader');
    const actionHeader = headers[headers.length - 1];
    expect(actionHeader).toHaveTextContent('');
    expect(actionHeader).toHaveClass('w-10', 'px-0');
    expect(actionHeader).toHaveAccessibleName('Удаление позиции');

    const deleteButton = screen.getByTestId('delete-position-1');
    expect(deleteButton).toHaveAttribute('aria-label', 'Удалить позицию Камера Sony');
    expect(deleteButton).toHaveAttribute('title', 'Удалить позицию Камера Sony');
    expect(deleteButton.closest('td')).toHaveClass('w-10', 'px-1');
  });

  it('shows «Возвращено, 27.12.2026» for an accepted position', async () => {
    currentShipment = {
      ...currentShipment,
      bookings: [
        {
          ...currentShipment.bookings[0],
          booking_status: 'COMPLETED',
          actual_return_date: '2026-12-27T00:00:00+00:00',
        },
        currentShipment.bookings[1],
      ],
    };
    renderPage();
    expect(await screen.findByText('Возвращено, 27.12.2026')).toBeInTheDocument();
    expect(screen.queryByText('Завершено')).not.toBeInTheDocument();
  });

  it('keeps «Завершено» without a return date and «В аренде» after a revert', async () => {
    currentShipment = {
      ...currentShipment,
      bookings: [
        {
          ...currentShipment.bookings[0],
          booking_status: 'COMPLETED',
          actual_return_date: null,
        },
        {
          ...currentShipment.bookings[1],
          booking_status: 'ACTIVE',
          actual_return_date: null,
        },
      ],
    };
    renderPage();
    expect(await screen.findByText('Завершено')).toBeInTheDocument();
    expect(screen.getByText('В аренде')).toBeInTheDocument();
    expect(screen.queryByText(/Возвращено/)).not.toBeInTheDocument();
  });
});

describe('ShipmentPage inline name editing', () => {
  it('saves a changed name on blur only with only name in payload and invalidates caches', async () => {
    const { queryClient } = renderPage();
    await screen.findByText('Отгрузка №1');
    queryClient.setQueryData(queryKeys.projects.all(), []);
    queryClient.setQueryData(queryKeys.clients.projects(1), []);
    queryClient.setQueryData(queryKeys.equipment.history(100), []);
    queryClient.setQueryData(queryKeys.equipment.timeline(100), []);
    queryClient.setQueryData(queryKeys.equipment.history(101), []);
    queryClient.setQueryData(queryKeys.equipment.history(999), []);

    fireEvent.click(screen.getByTestId('shipment-name'));
    const input = screen.getByLabelText('Название отгрузки');
    fireEvent.change(input, { target: { value: 'Обновлённая отгрузка' } });
    expect(shipmentsService.update).not.toHaveBeenCalled();
    fireEvent.blur(input);

    await waitFor(() =>
      expect(shipmentsService.update).toHaveBeenCalledWith(10, 101, {
        name: 'Обновлённая отгрузка',
      }),
    );
    expect(shipmentsService.update).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('Обновлённая отгрузка')).toBeInTheDocument();
    expect(screen.queryByLabelText('Название отгрузки')).not.toBeInTheDocument();

    await waitFor(() => {
      expect(queryClient.getQueryState(queryKeys.projects.all())?.isInvalidated).toBe(true);
      expect(queryClient.getQueryState(queryKeys.clients.projects(1))?.isInvalidated).toBe(true);
      expect(queryClient.getQueryState(queryKeys.equipment.history(100))?.isInvalidated).toBe(
        true,
      );
      expect(queryClient.getQueryState(queryKeys.equipment.timeline(100))?.isInvalidated).toBe(
        true,
      );
      expect(queryClient.getQueryState(queryKeys.equipment.history(101))?.isInvalidated).toBe(
        true,
      );
    });
    expect(queryClient.getQueryState(queryKeys.equipment.history(999))?.isInvalidated).toBe(
      false,
    );
  });

  it('skips unchanged and empty names and restores the previous one', async () => {
    renderPage();
    await screen.findByText('Отгрузка №1');

    fireEvent.click(screen.getByTestId('shipment-name'));
    fireEvent.blur(screen.getByLabelText('Название отгрузки'));
    expect(shipmentsService.update).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('shipment-name'));
    const input = screen.getByLabelText('Название отгрузки');
    fireEvent.change(input, { target: { value: '   ' } });
    fireEvent.blur(input);

    expect(shipmentsService.update).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith('Введите название отгрузки');
    expect(screen.getByText('Отгрузка №1')).toBeInTheDocument();
  });

  it('locks the field while saving and reverts with a toast when PATCH is rejected', async () => {
    renderPage();
    await screen.findByText('Отгрузка №1');
    const pending = deferred<ShipmentWithBookings>();
    vi.mocked(shipmentsService.update).mockReturnValueOnce(pending.promise);

    fireEvent.click(screen.getByTestId('shipment-name'));
    const input = screen.getByLabelText('Название отгрузки');
    fireEvent.change(input, { target: { value: 'Несохранённое имя' } });
    fireEvent.blur(input);

    await waitFor(() =>
      expect(shipmentsService.update).toHaveBeenCalledWith(10, 101, {
        name: 'Несохранённое имя',
      }),
    );
    expect(screen.getByTestId('shipment-name-saving')).toBeInTheDocument();
    expect(input).toBeDisabled();

    await act(async () => {
      pending.reject(new Error('Сервер отклонил обновление'));
    });
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Сервер отклонил обновление'),
    );
    expect(await screen.findByText('Отгрузка №1')).toBeInTheDocument();
    expect(screen.queryByText('Несохранённое имя')).not.toBeInTheDocument();
  });

  it('preserves the typed name draft when the shipment refetches', async () => {
    const { queryClient } = renderPage();
    await screen.findByText('Отгрузка №1');
    fireEvent.click(screen.getByTestId('shipment-name'));
    const input = screen.getByLabelText('Название отгрузки');
    fireEvent.change(input, { target: { value: 'Черновик правки' } });

    currentShipment = { ...currentShipment, name: 'Изменено на сервере' };
    await queryClient.refetchQueries({ queryKey: queryKeys.shipment.detail(10, 101) });

    await waitFor(() => expect(shipmentsService.getById).toHaveBeenCalledTimes(2));
    expect(input).toHaveValue('Черновик правки');
  });

  it('disables shipment deletion while a field is being saved', async () => {
    renderPage();
    await screen.findByText('Отгрузка №1');
    const pending = deferred<ShipmentWithBookings>();
    vi.mocked(shipmentsService.update).mockReturnValueOnce(pending.promise);

    fireEvent.click(screen.getByTestId('shipment-name'));
    const input = screen.getByLabelText('Название отгрузки');
    fireEvent.change(input, { target: { value: 'Камера 1' } });
    fireEvent.blur(input);
    await waitFor(() => expect(shipmentsService.update).toHaveBeenCalledTimes(1));

    expect(screen.getByTestId('delete-shipment-open')).toBeDisabled();
    await act(async () => {
      pending.resolve({ ...shipmentFixture, name: 'Камера 1' });
    });
    await waitFor(() => expect(screen.getByTestId('delete-shipment-open')).toBeEnabled());
  });

  it('disables shipment cancellation while a field is being saved', async () => {
    renderPage();
    await screen.findByText('Отгрузка №1');
    const pending = deferred<ShipmentWithBookings>();
    vi.mocked(shipmentsService.update).mockReturnValueOnce(pending.promise);

    fireEvent.click(screen.getByTestId('shipment-name'));
    const input = screen.getByLabelText('Название отгрузки');
    fireEvent.change(input, { target: { value: 'Камера 1' } });
    fireEvent.blur(input);
    await waitFor(() => expect(shipmentsService.update).toHaveBeenCalledTimes(1));

    expect(screen.getByTestId('cancel-shipment-open')).toBeDisabled();
    await act(async () => {
      pending.resolve({ ...shipmentFixture, name: 'Камера 1' });
    });
    await waitFor(() => expect(screen.getByTestId('cancel-shipment-open')).toBeEnabled());
  });

  it('serializes field PATCHes so a second field waits for the first', async () => {
    renderPage();
    await screen.findByText('Отгрузка №1');
    const first = deferred<ShipmentWithBookings>();
    vi.mocked(shipmentsService.update)
      .mockReturnValueOnce(first.promise)
      .mockResolvedValue({ ...currentShipment, notes: 'Заметка' });

    fireEvent.click(screen.getByTestId('shipment-name'));
    const nameInput = screen.getByLabelText('Название отгрузки');
    fireEvent.change(nameInput, { target: { value: 'Камера 1' } });
    fireEvent.blur(nameInput);
    await waitFor(() => expect(shipmentsService.update).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByTestId('shipment-notes'));
    const notesInput = screen.getByLabelText('Заметки');
    fireEvent.change(notesInput, { target: { value: 'Заметка' } });
    fireEvent.blur(notesInput);
    expect(shipmentsService.update).toHaveBeenCalledTimes(1);

    await act(async () => {
      first.resolve({ ...currentShipment, name: 'Камера 1' });
    });
    await waitFor(() => expect(shipmentsService.update).toHaveBeenCalledTimes(2));
    expect(shipmentsService.update).toHaveBeenNthCalledWith(2, 10, 101, {
      notes: 'Заметка',
    });
  });
});

describe('ShipmentPage inline description and notes editing', () => {
  it('saves changed description and notes separately on blur', async () => {
    renderPage();
    await screen.findByText('Отгрузка №1');

    fireEvent.click(screen.getByTestId('shipment-description'));
    const description = screen.getByLabelText('Описание');
    fireEvent.change(description, { target: { value: 'Новое описание' } });
    expect(shipmentsService.update).not.toHaveBeenCalled();
    fireEvent.blur(description);

    await waitFor(() =>
      expect(shipmentsService.update).toHaveBeenCalledWith(10, 101, {
        description: 'Новое описание',
      }),
    );
    expect(await screen.findByText('Новое описание')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('shipment-notes'));
    const notes = screen.getByLabelText('Заметки');
    fireEvent.change(notes, { target: { value: 'Новые заметки' } });
    fireEvent.blur(notes);

    await waitFor(() =>
      expect(shipmentsService.update).toHaveBeenLastCalledWith(10, 101, {
        notes: 'Новые заметки',
      }),
    );
    expect(await screen.findByText('Новые заметки')).toBeInTheDocument();
  });

  it('restores description and notes on error with a toast', async () => {
    renderPage();
    await screen.findByText('Отгрузка №1');

    vi.mocked(shipmentsService.update).mockRejectedValueOnce(new Error('Описание не сохранено'));
    fireEvent.click(screen.getByTestId('shipment-description'));
    const description = screen.getByLabelText('Описание');
    fireEvent.change(description, { target: { value: 'Не сохранится' } });
    fireEvent.blur(description);
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Описание не сохранено'),
    );
    expect(await screen.findByText('Описание отгрузки')).toBeInTheDocument();

    vi.mocked(shipmentsService.update).mockRejectedValueOnce(new Error('Заметки не сохранены'));
    fireEvent.click(screen.getByTestId('shipment-notes'));
    const notes = screen.getByLabelText('Заметки');
    fireEvent.change(notes, { target: { value: 'Не сохранятся' } });
    fireEvent.blur(notes);
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Заметки не сохранены'),
    );
    expect(await screen.findByText('Заметки отгрузки')).toBeInTheDocument();
  });

  it('allows adding empty description and notes through placeholders', async () => {
    currentShipment = { ...currentShipment, description: '', notes: null };
    renderPage();
    await screen.findByText('Отгрузка №1');

    expect(screen.getByTestId('shipment-description')).toHaveTextContent('Добавить описание');
    expect(screen.getByTestId('shipment-notes')).toHaveTextContent('Добавить заметки');

    fireEvent.click(screen.getByTestId('shipment-description'));
    const description = screen.getByLabelText('Описание');
    fireEvent.change(description, { target: { value: 'Появилось описание' } });
    fireEvent.blur(description);
    await waitFor(() =>
      expect(shipmentsService.update).toHaveBeenCalledWith(10, 101, {
        description: 'Появилось описание',
      }),
    );
    expect(await screen.findByText('Появилось описание')).toBeInTheDocument();
  });
});

describe('ShipmentPage inline contact editing', () => {
  it('offers only active clients in the contact combobox', async () => {
    renderPage();
    await screen.findByText('Отгрузка №1');
    fireEvent.click(screen.getByLabelText('Контактное лицо'));

    expect(await screen.findByRole('option', { name: /Иванова Анна/ })).toBeInTheDocument();
    expect(
      screen.queryByRole('option', { name: /Архивный Клиент/ }),
    ).not.toBeInTheDocument();
  });

  it('updates contact immediately and skips PATCH for the same contact', async () => {
    renderPage();
    await screen.findByText('Отгрузка №1');

    fireEvent.click(screen.getByLabelText('Контактное лицо'));
    fireEvent.click(await screen.findByRole('option', { name: /Черных Максим/ }));
    expect(shipmentsService.update).not.toHaveBeenCalled();

    fireEvent.click(screen.getByLabelText('Контактное лицо'));
    fireEvent.click(await screen.findByRole('option', { name: /Иванова Анна/ }));

    await waitFor(() =>
      expect(shipmentsService.update).toHaveBeenCalledWith(10, 101, {
        contact_client_id: 2,
      }),
    );
    expect(shipmentsService.update).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(screen.getByLabelText('Контактное лицо')).toHaveTextContent('Иванова Анна'),
    );
    expect(screen.queryByRole('option')).not.toBeInTheDocument();
  });

  it('keeps an archived current contact as fallback and omits it when unchanged', async () => {
    currentShipment = {
      ...currentShipment,
      contact_client_id: 3,
      contact_client_name: 'Архивный Клиент',
    };
    renderPage();
    await screen.findByText('Отгрузка №1');
    const trigger = screen.getByLabelText('Контактное лицо');
    expect(trigger).toHaveTextContent('Архивный Клиент');

    fireEvent.click(trigger);
    expect(
      await screen.findByRole('option', { name: /Архивный Клиент/ }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('option', { name: /Архивный Клиент/ }));
    expect(shipmentsService.update).not.toHaveBeenCalled();
  });

  it('keeps the previous contact and reports an error when contact PATCH fails', async () => {
    renderPage();
    await screen.findByText('Отгрузка №1');
    vi.mocked(shipmentsService.update).mockRejectedValueOnce(
      new Error('Контакт не сохранён'),
    );

    fireEvent.click(screen.getByLabelText('Контактное лицо'));
    fireEvent.click(await screen.findByRole('option', { name: /Иванова Анна/ }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Контакт не сохранён'),
    );
    expect(screen.getByLabelText('Контактное лицо')).toHaveTextContent('Черных Максим');
  });

  it('shows loading and error states when the client list is unavailable', async () => {
    vi.mocked(clientsService.getAll).mockReturnValue(new Promise(() => {}));
    renderPage();
    await screen.findByText('Отгрузка №1');
    fireEvent.click(screen.getByLabelText('Контактное лицо'));
    expect(await screen.findByTestId('clients-loading')).toBeInTheDocument();
    expect(screen.getByLabelText('Контактное лицо')).toHaveTextContent('Черных Максим');
  });

  it('shows an error state when the client list fails to load', async () => {
    vi.mocked(clientsService.getAll).mockRejectedValue(new Error('clients down'));
    renderPage();
    await screen.findByText('Отгрузка №1');
    fireEvent.click(screen.getByLabelText('Контактное лицо'));
    expect(await screen.findByTestId('clients-error')).toBeInTheDocument();
    expect(screen.getByLabelText('Контактное лицо')).toHaveTextContent('Черных Максим');
  });
});

describe('ShipmentPage shipment status lifecycle actions', () => {
  it('hides the acceptance button for CANCELLED shipments', async () => {
    currentShipment = { ...currentShipment, status: ShipmentStatus.CANCELLED };
    renderPage();
    await screen.findByText('Отгрузка №1');
    expect(screen.queryByTestId('acceptance-open')).not.toBeInTheDocument();
  });

  it.each([
    ShipmentStatus.BOOKED,
    ShipmentStatus.ACTIVE,
    ShipmentStatus.OVERDUE,
    ShipmentStatus.COMPLETED,
  ])('shows the acceptance button for %s shipments', async (status) => {
    currentShipment = { ...currentShipment, status };
    renderPage();
    await screen.findByText('Отгрузка №1');
    expect(screen.getByTestId('acceptance-open')).toBeInTheDocument();
  });

  it('hides the acceptance button immediately after cancelling the shipment', async () => {
    renderPage();
    await screen.findByText('Отгрузка №1');
    expect(screen.getByTestId('acceptance-open')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('cancel-shipment-open'));
    const dialog = await screen.findByTestId('cancel-shipment-dialog');
    fireEvent.click(within(dialog).getByTestId('confirm-cancel-shipment'));

    await waitFor(() =>
      expect(shipmentsService.update).toHaveBeenCalledWith(10, 101, {
        status: ShipmentStatus.CANCELLED,
      }),
    );
    await waitFor(() =>
      expect(screen.queryByTestId('cancel-shipment-dialog')).not.toBeInTheDocument(),
    );
    expect(await screen.findByText('Отменен')).toBeInTheDocument();
    expect(screen.queryByTestId('acceptance-open')).not.toBeInTheDocument();
    expect(screen.queryByTestId('cancel-shipment-open')).not.toBeInTheDocument();
    expect(screen.getByTestId('shipment-period')).toBeDisabled();
  });

  it('does not cancel a shipment when the confirmation is dismissed', async () => {
    renderPage();
    await screen.findByText('Отгрузка №1');
    fireEvent.click(screen.getByTestId('cancel-shipment-open'));
    const dialog = await screen.findByTestId('cancel-shipment-dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Назад' }));
    await waitFor(() =>
      expect(screen.queryByTestId('cancel-shipment-dialog')).not.toBeInTheDocument(),
    );
    expect(shipmentsService.update).not.toHaveBeenCalled();
    expect(screen.getByTestId('acceptance-open')).toBeInTheDocument();
  });

  it.each([
    ShipmentStatus.BOOKED,
    ShipmentStatus.ACTIVE,
    ShipmentStatus.OVERDUE,
  ])('shows the cancel action for %s shipments', async (status) => {
    currentShipment = { ...currentShipment, status };
    renderPage();
    await screen.findByText('Отгрузка №1');
    expect(screen.getByTestId('cancel-shipment-open')).toBeInTheDocument();
  });

  it.each([ShipmentStatus.COMPLETED, ShipmentStatus.CANCELLED])(
    'hides the cancel action for %s shipments',
    async (status) => {
      currentShipment = { ...currentShipment, status };
      renderPage();
      await screen.findByText('Отгрузка №1');
      expect(screen.queryByTestId('cancel-shipment-open')).not.toBeInTheDocument();
    },
  );

  it('does not render a manual status select anywhere on the page', async () => {
    renderPage();
    await screen.findByText('Отгрузка №1');
    expect(screen.queryByLabelText('Статус отгрузки')).not.toBeInTheDocument();
    expect(screen.queryByTestId('edit-shipment-open')).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it.each([ShipmentStatus.COMPLETED, ShipmentStatus.CANCELLED])(
    'disables period editing for %s shipments',
    async (status) => {
      currentShipment = { ...currentShipment, status };
      renderPage();
      await screen.findByText('Отгрузка №1');
      expect(screen.getByTestId('shipment-period')).toBeDisabled();
    },
  );

  it.each([
    ShipmentStatus.BOOKED,
    ShipmentStatus.ACTIVE,
    ShipmentStatus.OVERDUE,
  ])('keeps period and position editing available for %s shipments', async (status) => {
    currentShipment = { ...currentShipment, status };
    renderPage();
    await screen.findByText('Отгрузка №1');
    expect(screen.getByTestId('shipment-period')).toBeEnabled();
    expect(screen.getByTestId('delete-position-1')).toBeInTheDocument();
    expect(screen.getByTestId('delete-position-2')).toBeInTheDocument();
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
});

describe('ShipmentPage inline period editing', () => {
  it('saves a changed period immediately as a pair', async () => {
    renderPage();
    await screen.findByText('Отгрузка №1');
    fireEvent.click(screen.getByTestId('shipment-period'));

    const periodInput = await screen.findByPlaceholderText('Выберите период');
    fireEvent.change(periodInput, {
      target: { value: '20.05.2026 10:00 - 22.05.2026 12:00' },
    });
    expect(shipmentsService.update).not.toHaveBeenCalled();
    fireEvent.blur(periodInput);

    await waitFor(() => expect(shipmentsService.update).toHaveBeenCalledTimes(1));
    expect(shipmentsService.update).toHaveBeenCalledWith(10, 101, {
      start_date: new Date(2026, 4, 20, 10, 0).toISOString(),
      end_date: new Date(2026, 4, 22, 12, 0).toISOString(),
    });
    await waitFor(() =>
      expect(screen.getByTestId('shipment-period')).toHaveTextContent(
        /20\.05\.2026.*22\.05\.2026/,
      ),
    );
  });

  it('skips the PATCH for an unchanged period', async () => {
    renderPage();
    await screen.findByText('Отгрузка №1');
    fireEvent.click(screen.getByTestId('shipment-period'));
    const periodInput = await screen.findByPlaceholderText('Выберите период');
    fireEvent.blur(periodInput);
    expect(shipmentsService.update).not.toHaveBeenCalled();
    expect(screen.getByTestId('shipment-period')).toHaveTextContent(
      /10\.05\.2026.*17\.05\.2026/,
    );
  });

  it('rejects a cleared period before calling the API', async () => {
    renderPage();
    await screen.findByText('Отгрузка №1');
    fireEvent.click(screen.getByTestId('shipment-period'));
    const periodInput = await screen.findByPlaceholderText('Выберите период');
    fireEvent.change(periodInput, { target: { value: '' } });
    fireEvent.blur(periodInput);

    expect(shipmentsService.update).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith('Укажите обе даты периода отгрузки');
    expect(screen.getByTestId('shipment-period')).toHaveTextContent(
      /10\.05\.2026.*17\.05\.2026/,
    );
  });

  it('rejects a period whose end is not after its start', async () => {
    renderPage();
    await screen.findByText('Отгрузка №1');
    fireEvent.click(screen.getByTestId('shipment-period'));
    const periodInput = await screen.findByPlaceholderText('Выберите период');
    fireEvent.change(periodInput, {
      target: { value: '20.05.2026 10:00 - 20.05.2026 10:00' },
    });
    fireEvent.blur(periodInput);

    expect(shipmentsService.update).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(
      'Дата окончания должна быть позже даты начала',
    );
    expect(screen.getByTestId('shipment-period')).toHaveTextContent(
      /10\.05\.2026.*17\.05\.2026/,
    );
  });

  it.each([
    [
      '20.05.2026 10:00 - 20.05.2026 10:30',
      'Минимальная длительность периода отгрузки — 1 час',
    ],
    [
      '20.05.2026 10:00 - 20.05.2027 10:01',
      'Максимальная длительность периода отгрузки — 365 дней',
    ],
  ])('rejects a period outside 1 hour .. 365 days (%s, %s)', async (value, message) => {
    renderPage();
    await screen.findByText('Отгрузка №1');
    fireEvent.click(screen.getByTestId('shipment-period'));
    const periodInput = await screen.findByPlaceholderText('Выберите период');
    fireEvent.change(periodInput, { target: { value } });
    fireEvent.blur(periodInput);

    expect(shipmentsService.update).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(message);
    expect(screen.getByTestId('shipment-period')).toHaveTextContent(
      /10\.05\.2026.*17\.05\.2026/,
    );
  });

  it('does not send a PATCH or truncate stored seconds when the picker is blurred unchanged', async () => {
    currentShipment = {
      ...currentShipment,
      start_date: '2026-05-10T09:00:30.000Z',
      end_date: '2026-05-17T12:00:45.000Z',
    };
    renderPage();
    await screen.findByText('Отгрузка №1');
    const periodTrigger = screen.getByTestId('shipment-period');
    expect(periodTrigger).toHaveTextContent(/10\.05\.2026.*17\.05\.2026/);
    fireEvent.click(periodTrigger);
    const periodInput = await screen.findByPlaceholderText('Выберите период');
    fireEvent.blur(periodInput);

    expect(shipmentsService.update).not.toHaveBeenCalled();
    // The unchanged blur leaves the popover open and the displayed period intact.
    expect(screen.getByPlaceholderText('Выберите период')).toBeInTheDocument();
    expect(periodTrigger).toHaveTextContent(/10\.05\.2026.*17\.05\.2026/);
    expect(screen.queryByTestId('shipment-period-saving')).not.toBeInTheDocument();
  });

  it('sends a PATCH with the new minute and keeps the unchanged end seconds', async () => {
    currentShipment = {
      ...currentShipment,
      start_date: '2026-05-10T09:00:30.000Z',
      end_date: '2026-05-17T12:00:45.000Z',
    };
    const storedStart = parseISO('2026-05-10T09:00:30.000Z');
    const storedEnd = parseISO('2026-05-17T12:00:45.000Z');
    const changedStart = new Date(storedStart);
    changedStart.setSeconds(0, 0);
    changedStart.setMinutes(changedStart.getMinutes() + 1);
    renderPage();
    await screen.findByText('Отгрузка №1');
    fireEvent.click(screen.getByTestId('shipment-period'));
    const periodInput = await screen.findByPlaceholderText('Выберите период');
    fireEvent.change(periodInput, {
      target: {
        value: `${format(changedStart, DATE_TIME_FORMAT)} - ${format(storedEnd, DATE_TIME_FORMAT)}`,
      },
    });
    fireEvent.blur(periodInput);

    await waitFor(() => expect(shipmentsService.update).toHaveBeenCalledTimes(1));
    expect(shipmentsService.update).toHaveBeenCalledWith(10, 101, {
      start_date: changedStart.toISOString(),
      end_date: '2026-05-17T12:00:45.000Z',
    });
  });

  it('sends a PATCH with the new end minute and keeps the unchanged start seconds', async () => {
    currentShipment = {
      ...currentShipment,
      start_date: '2026-05-10T09:00:30.000Z',
      end_date: '2026-05-17T12:00:45.000Z',
    };
    const storedStart = parseISO('2026-05-10T09:00:30.000Z');
    const storedEnd = parseISO('2026-05-17T12:00:45.000Z');
    const changedEnd = new Date(storedEnd);
    changedEnd.setSeconds(0, 0);
    changedEnd.setDate(changedEnd.getDate() + 1);
    renderPage();
    await screen.findByText('Отгрузка №1');
    fireEvent.click(screen.getByTestId('shipment-period'));
    const periodInput = await screen.findByPlaceholderText('Выберите период');
    fireEvent.change(periodInput, {
      target: {
        value: `${format(storedStart, DATE_TIME_FORMAT)} - ${format(changedEnd, DATE_TIME_FORMAT)}`,
      },
    });
    fireEvent.blur(periodInput);

    await waitFor(() => expect(shipmentsService.update).toHaveBeenCalledTimes(1));
    expect(shipmentsService.update).toHaveBeenCalledWith(10, 101, {
      start_date: '2026-05-10T09:00:30.000Z',
      end_date: changedEnd.toISOString(),
    });
    await waitFor(() =>
      expect(screen.getByTestId('shipment-period')).toHaveTextContent(
        /10\.05\.2026.*18\.05\.2026/,
      ),
    );
  });

  it('restores the previous period and shows a toast when the PATCH fails', async () => {
    renderPage();
    await screen.findByText('Отгрузка №1');
    vi.mocked(shipmentsService.update).mockRejectedValueOnce(
      new Error('Нет доступа'),
    );

    fireEvent.click(screen.getByTestId('shipment-period'));
    const periodInput = await screen.findByPlaceholderText('Выберите период');
    fireEvent.change(periodInput, {
      target: { value: '20.05.2026 10:00 - 22.05.2026 12:00' },
    });
    fireEvent.blur(periodInput);

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Нет доступа'));
    expect(screen.getByTestId('shipment-period')).toHaveTextContent(
      /10\.05\.2026.*17\.05\.2026/,
    );
  });

  it('shows date conflicts returned by the PATCH response with time and localized reason', async () => {
    const newStart = new Date(2026, 4, 20, 10, 0).toISOString();
    const newEnd = new Date(2026, 4, 22, 12, 0).toISOString();
    vi.mocked(shipmentsService.update).mockResolvedValueOnce({
      ...currentShipment,
      start_date: newStart,
      end_date: newEnd,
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
    } as never);
    renderPage();
    await screen.findByText('Отгрузка №1');
    fireEvent.click(screen.getByTestId('shipment-period'));
    const periodInput = await screen.findByPlaceholderText('Выберите период');
    fireEvent.change(periodInput, {
      target: { value: '20.05.2026 10:00 - 22.05.2026 12:00' },
    });
    fireEvent.blur(periodInput);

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
    expect(toast.warning).toHaveBeenCalledWith(
      'Период обновлён, но часть позиций сохранена с прежними датами',
    );
  });
});

describe('ShipmentPage deletion', () => {
  it('deletes a shipment after confirmation, invalidates caches and navigates to the project', async () => {
    const deleteSpy = vi
      .spyOn(shipmentsService, 'delete')
      .mockResolvedValue(true);
    const { queryClient } = renderPage();
    const removeSpy = vi.spyOn(queryClient, 'removeQueries');
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
    await screen.findByText('Отгрузка №1');

    fireEvent.click(screen.getByTestId('delete-shipment-open'));
    const dialog = await screen.findByTestId('delete-shipment-dialog');
    expect(dialog).toHaveTextContent('завершённую и отменённую');
    expect(deleteSpy).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByTestId('confirm-delete-shipment'));

    await waitFor(() => expect(deleteSpy).toHaveBeenCalledWith(10, 101));
    expect(await screen.findByText('project page')).toBeInTheDocument();
    const removedKeys = removeSpy.mock.calls.map(
      (call) => (call[0] as { queryKey: unknown[] }).queryKey,
    );
    expect(removedKeys).toContainEqual(queryKeys.shipment.detail(10, 101));
    expect(removedKeys).toContainEqual(queryKeys.shipment.bookings(10, 101));
    await waitFor(() => {
      const invalidatedKeys = invalidateSpy.mock.calls.map(
        (call) => (call[0] as { queryKey: unknown[] }).queryKey,
      );
      expect(invalidatedKeys).toContainEqual(queryKeys.shipments.list(10));
      expect(invalidatedKeys).not.toContainEqual(queryKeys.shipment.detail(10, 101));
      expect(invalidatedKeys).not.toContainEqual(queryKeys.shipment.bookings(10, 101));
      expect(invalidatedKeys).toContainEqual(queryKeys.project.detail(10));
      expect(invalidatedKeys).toContainEqual(queryKeys.projects.all());
      expect(invalidatedKeys).toContainEqual(queryKeys.bookings.all());
      expect(invalidatedKeys).toContainEqual(queryKeys.clients.projects());
      expect(invalidatedKeys).toContainEqual(queryKeys.clients.all());
      expect(invalidatedKeys).toContainEqual(queryKeys.equipment.history(100));
      expect(invalidatedKeys).toContainEqual(queryKeys.equipment.detail(100));
    });
  });

  it('does not delete a shipment when the confirmation is cancelled', async () => {
    const deleteSpy = vi
      .spyOn(shipmentsService, 'delete')
      .mockResolvedValue(true);
    renderPage();
    await screen.findByText('Отгрузка №1');
    fireEvent.click(screen.getByTestId('delete-shipment-open'));
    const dialog = await screen.findByTestId('delete-shipment-dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Отмена' }));
    await waitFor(() =>
      expect(screen.queryByTestId('delete-shipment-dialog')).not.toBeInTheDocument(),
    );
    expect(deleteSpy).not.toHaveBeenCalled();
  });

  it.each([
    ShipmentStatus.BOOKED,
    ShipmentStatus.ACTIVE,
    ShipmentStatus.OVERDUE,
  ])(
    'deletes a position in a %s shipment after confirmation and refreshes caches',
    async (status) => {
      currentShipment = { ...currentShipment, status };
      const deleteSpy = vi
        .spyOn(bookingsService, 'delete')
        .mockImplementation(async (id: number) => {
          currentShipment = {
            ...currentShipment,
            bookings: currentShipment.bookings.filter((item) => item.id !== id),
          };
        });
      const { queryClient } = renderPage();
      const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
      await screen.findByText('Отгрузка №1');

      fireEvent.click(screen.getByTestId('delete-position-1'));
      const dialog = await screen.findByTestId('delete-position-dialog');
      expect(dialog).toHaveTextContent('«Активно» или «Просрочено»');
      expect(deleteSpy).not.toHaveBeenCalled();
      fireEvent.click(within(dialog).getByTestId('confirm-delete-position'));

      await waitFor(() => expect(deleteSpy).toHaveBeenCalledWith(1));
      await waitFor(() =>
        expect(screen.queryByText('Камера Sony')).not.toBeInTheDocument(),
      );
      expect(screen.getByText('Штатив')).toBeInTheDocument();
      const invalidatedKeys = invalidateSpy.mock.calls.map(
        (call) => (call[0] as { queryKey: unknown[] }).queryKey,
      );
      expect(invalidatedKeys).toContainEqual(queryKeys.shipment.detail(10, 101));
      expect(invalidatedKeys).toContainEqual(queryKeys.shipment.bookings(10, 101));
      expect(invalidatedKeys).toContainEqual(queryKeys.project.detail(10));
      expect(invalidatedKeys).toContainEqual(queryKeys.projects.all());
      expect(invalidatedKeys).toContainEqual(queryKeys.bookings.all());
      expect(invalidatedKeys).toContainEqual(queryKeys.clients.projects());
      expect(invalidatedKeys).toContainEqual(queryKeys.clients.all());
      expect(invalidatedKeys).toContainEqual(queryKeys.equipment.history(100));
      expect(invalidatedKeys).toContainEqual(queryKeys.equipment.detail(100));
    },
  );

  it('does not delete a position when the confirmation is cancelled', async () => {
    const deleteSpy = vi.spyOn(bookingsService, 'delete').mockResolvedValue();
    renderPage();
    await screen.findByText('Отгрузка №1');
    fireEvent.click(screen.getByTestId('delete-position-1'));
    const dialog = await screen.findByTestId('delete-position-dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Отмена' }));
    await waitFor(() =>
      expect(screen.queryByTestId('delete-position-dialog')).not.toBeInTheDocument(),
    );
    expect(deleteSpy).not.toHaveBeenCalled();
    expect(screen.getByText('Камера Sony')).toBeInTheDocument();
  });

  it('shows the backend error message when shipment deletion fails', async () => {
    vi.spyOn(shipmentsService, 'delete').mockRejectedValue(
      new Error('Сервер: отгрузку нельзя удалить'),
    );
    renderPage();
    await screen.findByText('Отгрузка №1');
    fireEvent.click(screen.getByTestId('delete-shipment-open'));
    const dialog = await screen.findByTestId('delete-shipment-dialog');
    fireEvent.click(within(dialog).getByTestId('confirm-delete-shipment'));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Сервер: отгрузку нельзя удалить'),
    );
    expect(screen.getByTestId('delete-shipment-dialog')).toBeInTheDocument();
    const confirm = within(dialog).getByTestId('confirm-delete-shipment');
    expect(confirm).toBeEnabled();
    expect(confirm).toHaveTextContent('Удалить');
    expect(screen.queryByText('project page')).not.toBeInTheDocument();
  });

  it('shows the backend error message when position deletion fails', async () => {
    vi.spyOn(bookingsService, 'delete').mockRejectedValue(
      new Error('Сервер: позицию нельзя удалить'),
    );
    renderPage();
    await screen.findByText('Отгрузка №1');
    fireEvent.click(screen.getByTestId('delete-position-1'));
    const dialog = await screen.findByTestId('delete-position-dialog');
    fireEvent.click(within(dialog).getByTestId('confirm-delete-position'));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Сервер: позицию нельзя удалить'),
    );
    expect(screen.getByTestId('delete-position-dialog')).toBeInTheDocument();
    expect(screen.getByText('Камера Sony')).toBeInTheDocument();
  });

  it('hides position delete buttons for COMPLETED and CANCELLED shipments', async () => {
    for (const status of [ShipmentStatus.COMPLETED, ShipmentStatus.CANCELLED]) {
      currentShipment = { ...currentShipment, status };
      const { unmount } = renderPage();
      await screen.findByText('Отгрузка №1');
      expect(screen.queryByTestId('delete-position-1')).not.toBeInTheDocument();
      expect(screen.queryByTestId('delete-position-2')).not.toBeInTheDocument();
      // Shipment deletion remains available in any non-deleted status.
      expect(screen.getByTestId('delete-shipment-open')).toBeInTheDocument();
      unmount();
    }
  });

  it.each([ShipmentStatus.COMPLETED, ShipmentStatus.CANCELLED])(
    'hides the add equipment button for %s shipments',
    async (status) => {
      currentShipment = { ...currentShipment, status };
      renderPage();
      await screen.findByText('Отгрузка №1');
      expect(screen.queryByTestId('add-equipment-open')).not.toBeInTheDocument();
    },
  );
});

describe('ShipmentPage equipment search and pagination', () => {
  const paginated = () => vi.mocked(shipmentsService.getBookingsPaginated);

  it('renders the search field in the equipment header right after «Оборудование <n>»', async () => {
    renderPage();
    await screen.findByText('Камера Sony');

    const header = screen.getByTestId('shipment-equipment-header');
    const heading = within(header).getByRole('heading', { name: /Оборудование/ });
    const searchBox = within(header).getByTestId('shipment-equipment-search');
    expect(within(header).getByTestId('shipment-equipment-count')).toHaveTextContent('2');
    expect(heading).toHaveTextContent('Оборудование');
    expect(heading.nextElementSibling).toBe(searchBox.parentElement);
  });

  it('makes the equipment search three times wider and lets it wrap on narrow screens', async () => {
    renderPage();
    await screen.findByText('Камера Sony');

    const header = screen.getByTestId('shipment-equipment-header');
    const searchBox = within(header).getByTestId('shipment-equipment-search');
    const wrapper = searchBox.parentElement as HTMLElement;

    expect(header).toHaveClass('flex-wrap');
    expect(wrapper).toHaveClass(
      'w-full',
      'min-w-[220px]',
      'max-w-[840px]',
      'flex-1',
    );
    expect(searchBox).toHaveAttribute('data-testid', 'shipment-equipment-search');
  });

  it('requests the server only from 3 trimmed characters and keeps shorter input unfiltered', async () => {
    renderPage();
    await screen.findByText('Камера Sony');
    await screen.findByText('Штатив');
    const spy = paginated();
    spy.mockClear();
    const input = screen.getByTestId('shipment-equipment-search');

    fireEvent.change(input, { target: { value: '  Ка  ' } });
    expect(spy).not.toHaveBeenCalled();
    expect(screen.getByText('Штатив')).toBeInTheDocument();

    fireEvent.change(input, { target: { value: '  Кам  ' } });
    await waitFor(() =>
      expect(spy).toHaveBeenCalledWith(10, 101, {
        page: 1,
        size: 20,
        query: 'Кам',
      }),
    );
    await waitFor(() => expect(screen.queryByText('Штатив')).not.toBeInTheDocument());
    expect(screen.getByText('Камера Sony')).toBeInTheDocument();

    spy.mockClear();
    fireEvent.change(input, { target: { value: '   ' } });
    expect(await screen.findByText('Штатив')).toBeInTheDocument();
    for (const call of spy.mock.calls) {
      expect((call[2] as { query?: string }).query).toBeUndefined();
    }
  });

  it('paginates request results and resets page to 1 when the query changes', async () => {
    const firstBooking = { ...shipmentFixture.bookings[0] };
    const secondBooking = { ...shipmentFixture.bookings[1] };
    paginated().mockImplementation(async (_projectId, _shipmentId, params = {}) => {
      const page = params.page ?? 1;
      const size = params.size ?? 20;
      const term = (params.query ?? '').trim();
      if (term) {
        return {
          items: [page === 1 ? firstBooking : secondBooking],
          total: 25,
          page,
          size,
          pages: 2,
        };
      }
      return {
        items: [page === 1 ? firstBooking : secondBooking],
        total: 45,
        page,
        size,
        pages: 3,
      };
    });

    renderPage();
    await screen.findByText('Камера Sony');
    expect(screen.getByText('Стр. 1 из 3')).toBeInTheDocument();

    const nextButton = () => {
      const pageText = screen.getByText(/Стр\. \d+ из \d+/);
      const buttons = within(pageText.parentElement as HTMLElement).getAllByRole('button');
      return buttons[buttons.length - 1];
    };

    fireEvent.click(nextButton());
    await waitFor(() =>
      expect(paginated()).toHaveBeenCalledWith(10, 101, { page: 2, size: 20 }),
    );
    expect(await screen.findByText('Штатив')).toBeInTheDocument();
    expect(screen.getByText('Стр. 2 из 3')).toBeInTheDocument();

    const input = screen.getByTestId('shipment-equipment-search');
    fireEvent.change(input, { target: { value: 'Кам' } });
    await waitFor(() =>
      expect(paginated()).toHaveBeenCalledWith(10, 101, {
        page: 1,
        size: 20,
        query: 'Кам',
      }),
    );
    expect(await screen.findByText('Стр. 1 из 2')).toBeInTheDocument();
    expect(screen.getByText('Камера Sony')).toBeInTheDocument();
    expect(screen.queryByText('Штатив')).not.toBeInTheDocument();

    fireEvent.click(nextButton());
    await waitFor(() =>
      expect(paginated()).toHaveBeenCalledWith(10, 101, {
        page: 2,
        size: 20,
        query: 'Кам',
      }),
    );
    expect(await screen.findByText('Стр. 2 из 2')).toBeInTheDocument();
    expect(await screen.findByText('Штатив')).toBeInTheDocument();
  });

  it('clears the query from the field and returns to the full first page', async () => {
    renderPage();
    await screen.findByText('Камера Sony');
    const input = screen.getByTestId('shipment-equipment-search');
    fireEvent.change(input, { target: { value: 'Кам' } });
    await waitFor(() => expect(screen.queryByText('Штатив')).not.toBeInTheDocument());

    paginated().mockClear();
    fireEvent.click(screen.getByTestId('shipment-equipment-search-clear'));

    expect(input).toHaveValue('');
    await waitFor(() =>
      expect(paginated()).toHaveBeenCalledWith(10, 101, { page: 1, size: 20 }),
    );
    expect(await screen.findByText('Штатив')).toBeInTheDocument();
    expect(screen.queryByTestId('shipment-equipment-search-clear')).not.toBeInTheDocument();
  });

  it('shows «Ничего не найдено» for an empty search result and «Нет оборудования» otherwise', async () => {
    renderPage();
    await screen.findByText('Камера Sony');
    const input = screen.getByTestId('shipment-equipment-search');
    fireEvent.change(input, { target: { value: 'нет такого' } });
    expect(await screen.findByText('Ничего не найдено')).toBeInTheDocument();
    expect(screen.getByTestId('shipment-equipment-count')).toHaveTextContent('0');
  });

  it('shows «Нет оборудования» when the shipment has no positions', async () => {
    currentShipment = { ...currentShipment, bookings: [] };
    renderPage();
    await screen.findByText('Отгрузка №1');
    expect(await screen.findByText('Нет оборудования')).toBeInTheDocument();
    expect(screen.queryByText('Ничего не найдено')).not.toBeInTheDocument();
  });

  it('keeps loading and error states of the equipment table', async () => {
    const pending = deferred<Awaited<ReturnType<typeof shipmentsService.getBookingsPaginated>>>();
    paginated().mockReturnValueOnce(pending.promise);
    const { unmount } = renderPage();
    await screen.findByText('Отгрузка №1');
    expect(await screen.findByTestId('shipment-equipment-loading')).toHaveTextContent(
      'Загрузка оборудования...',
    );
    unmount();

    paginated().mockRejectedValueOnce(new Error('Сервер недоступен'));
    renderPage();
    await screen.findByText('Отгрузка №1');
    expect(await screen.findByTestId('shipment-equipment-error')).toHaveTextContent(
      'Ошибка загрузки оборудования',
    );
  });

  it('shows equipment description and serial number from paginated rows', async () => {
    currentShipment = {
      ...currentShipment,
      bookings: [
        {
          ...currentShipment.bookings[0],
          equipment_description: 'Кинокамера 4K',
          serial_number: 'SN-777',
        },
        currentShipment.bookings[1],
      ],
    };
    renderPage();
    expect(await screen.findByText('Кинокамера 4K')).toBeInTheDocument();
    expect(screen.getByText('S/N SN-777')).toBeInTheDocument();
  });

  it('debounces search, hints the 3-character minimum and shows a refreshing indicator', async () => {
    const initial = {
      items: currentShipment.bookings,
      total: 2,
      page: 1,
      size: 20,
      pages: 1,
    };
    const pending = deferred<Awaited<ReturnType<typeof shipmentsService.getBookingsPaginated>>>();
    paginated().mockResolvedValueOnce(initial).mockReturnValueOnce(pending.promise);
    renderPage();
    await screen.findByText('Камера Sony');
    const spy = paginated();
    spy.mockClear();

    const input = screen.getByTestId('shipment-equipment-search');
    fireEvent.change(input, { target: { value: 'Ка' } });
    expect(screen.getByTestId('shipment-equipment-search-hint')).toHaveTextContent(
      'Минимум 3 символа',
    );
    expect(spy).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: 'Кам' } });
    expect(spy).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(spy).toHaveBeenCalledWith(10, 101, {
        page: 1,
        size: 20,
        query: 'Кам',
      }),
    );
    expect(
      screen.queryByTestId('shipment-equipment-search-hint'),
    ).not.toBeInTheDocument();
    expect(
      await screen.findByTestId('shipment-equipment-refreshing'),
    ).toBeInTheDocument();

    await act(async () => {
      pending.resolve({
        items: [currentShipment.bookings[0]],
        total: 1,
        page: 1,
        size: 20,
        pages: 1,
      });
    });
    await waitFor(() =>
      expect(
        screen.queryByTestId('shipment-equipment-refreshing'),
      ).not.toBeInTheDocument(),
    );
  });

  it('resets to the previous page after deleting the last position on page 2', async () => {
    let remaining = currentShipment.bookings.map((booking) => ({ ...booking }));
    vi.mocked(shipmentsService.getBookingsPaginated).mockImplementation(
      async (_projectId, _shipmentId, params = {}) => {
        const page = params.page ?? 1;
        const size = params.size ?? 20;
        return {
          items: remaining.slice(page - 1, page),
          total: remaining.length,
          page,
          size,
          pages: Math.ceil(remaining.length),
        };
      },
    );
    vi.spyOn(bookingsService, 'delete').mockImplementation(async (id: number) => {
      remaining = remaining.filter((booking) => booking.id !== id);
      currentShipment = {
        ...currentShipment,
        bookings: currentShipment.bookings.filter((booking) => booking.id !== id),
      };
    });
    renderPage();
    await screen.findByText('Камера Sony');
    const pageText = screen.getByText(/Стр\. \d+ из \d+/);
    const pageButtons = within(pageText.parentElement as HTMLElement).getAllByRole(
      'button',
    );
    fireEvent.click(pageButtons[pageButtons.length - 1]);
    expect(await screen.findByText('Штатив')).toBeInTheDocument();
    expect(screen.getByText('Стр. 2 из 2')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('delete-position-2'));
    const dialog = await screen.findByTestId('delete-position-dialog');
    fireEvent.click(within(dialog).getByTestId('confirm-delete-position'));

    await waitFor(() =>
      expect(shipmentsService.getBookingsPaginated).toHaveBeenCalledWith(10, 101, {
        page: 1,
        size: 20,
      }),
    );
    expect(await screen.findByText('Камера Sony')).toBeInTheDocument();
    expect(screen.queryByText('Нет оборудования')).not.toBeInTheDocument();
    expect(await screen.findByText('Стр. 1 из 1')).toBeInTheDocument();
  });

  it('keeps page=1 and shows the empty state when the API returns pages=0', async () => {
    vi.mocked(shipmentsService.getBookingsPaginated).mockImplementation(
      async (_projectId, _shipmentId, params = {}) => ({
        items: [],
        total: 0,
        page: params.page ?? 1,
        size: params.size ?? 20,
        pages: 0,
      }),
    );
    renderPage();
    await screen.findByText('Отгрузка №1');
    expect(await screen.findByText('Нет оборудования')).toBeInTheDocument();
    expect(screen.queryByTestId('shipment-equipment-error')).not.toBeInTheDocument();
    expect(screen.getByText('Стр. 1 из 1')).toBeInTheDocument();
    expect(shipmentsService.getBookingsPaginated).toHaveBeenCalledWith(10, 101, {
      page: 1,
      size: 20,
    });
    const pagesRequested = vi
      .mocked(shipmentsService.getBookingsPaginated)
      .mock.calls.map((call) => (call[2] as { page?: number }).page);
    expect(pagesRequested).not.toContain(0);
  });

  it('keeps page=1 and shows «Ничего не найдено» for an empty search with pages=0', async () => {
    renderPage();
    await screen.findByText('Камера Sony');
    vi.mocked(shipmentsService.getBookingsPaginated).mockImplementation(
      async (_projectId, _shipmentId, params = {}) => ({
        items: [],
        total: 0,
        page: params.page ?? 1,
        size: params.size ?? 20,
        pages: 0,
      }),
    );
    fireEvent.change(screen.getByTestId('shipment-equipment-search'), {
      target: { value: 'нет такого' },
    });
    expect(await screen.findByText('Ничего не найдено')).toBeInTheDocument();
    expect(screen.queryByTestId('shipment-equipment-error')).not.toBeInTheDocument();
    const pagesRequested = vi
      .mocked(shipmentsService.getBookingsPaginated)
      .mock.calls.map((call) => (call[2] as { page?: number }).page);
    expect(pagesRequested).not.toContain(0);
  });
});

describe('ShipmentPage per-position date editing', () => {
  it('saves a position period, shows new dates and invalidates related caches', async () => {
    const { queryClient } = renderPage();
    await screen.findByText('Камера Sony');
    queryClient.setQueryData(queryKeys.projects.all(), []);
    queryClient.setQueryData(queryKeys.clients.projects(), []);
    queryClient.setQueryData(queryKeys.equipment.history(100), []);
    queryClient.setQueryData(queryKeys.equipment.detail(100), {});
    queryClient.setQueryData(queryKeys.equipment.history(101), []);
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

    fireEvent.click(screen.getByTestId('position-period-1'));
    const input = await screen.findByPlaceholderText('Выберите период');
    fireEvent.change(input, {
      target: { value: '20.05.2026 10:00 - 22.05.2026 12:00' },
    });
    expect(bookingsService.update).not.toHaveBeenCalled();
    fireEvent.blur(input);

    await waitFor(() =>
      expect(bookingsService.update).toHaveBeenCalledWith(1, {
        start_date: new Date(2026, 4, 20, 10, 0).toISOString(),
        end_date: new Date(2026, 4, 22, 12, 0).toISOString(),
      }),
    );
    await waitFor(() =>
      expect(screen.getByTestId('position-period-1')).toHaveTextContent(
        /20\.05\.2026.*22\.05\.2026/,
      ),
    );
    expect(screen.getByTestId('position-period-1').closest('td')).toHaveClass(
      'text-warning',
      'font-medium',
    );
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('Даты позиции обновлены', {
        duration: 2000,
      }),
    );
    await waitFor(() => {
      expect(
        queryClient.getQueryState(queryKeys.equipment.history(100))?.isInvalidated,
      ).toBe(true);
      expect(
        queryClient.getQueryState(queryKeys.equipment.detail(100))?.isInvalidated,
      ).toBe(true);
      expect(
        queryClient.getQueryState(queryKeys.equipment.history(101))?.isInvalidated,
      ).toBe(false);
    });

    const invalidatedKeys = invalidateSpy.mock.calls.map(
      (call) => (call[0] as { queryKey: unknown[] }).queryKey,
    );
    expect(invalidatedKeys).toContainEqual(queryKeys.shipment.detail(10, 101));
    expect(invalidatedKeys).toContainEqual(queryKeys.shipment.bookings(10, 101));
    expect(invalidatedKeys).toContainEqual(queryKeys.shipments.list(10));
    expect(invalidatedKeys).toContainEqual(queryKeys.project.detail(10));
    expect(invalidatedKeys).toContainEqual(queryKeys.projects.all());
    expect(invalidatedKeys).toContainEqual(queryKeys.bookings.all());
    expect(invalidatedKeys).toContainEqual(queryKeys.clients.projects());
    expect(invalidatedKeys).toContainEqual(queryKeys.clients.all());
    expect(invalidatedKeys).toContainEqual(queryKeys.equipment.history(100));
    expect(invalidatedKeys).toContainEqual(queryKeys.equipment.detail(100));
  });

  it('does not call the API for an unchanged position period', async () => {
    renderPage();
    await screen.findByText('Камера Sony');
    fireEvent.click(screen.getByTestId('position-period-1'));
    const input = await screen.findByPlaceholderText('Выберите период');
    fireEvent.blur(input);

    expect(bookingsService.update).not.toHaveBeenCalled();
    expect(screen.getByTestId('position-period-1')).toHaveTextContent(
      /10\.05\.2026.*12\.05\.2026/,
    );
  });

  it.each([
    [
      '20.05.2026 10:00 - 20.05.2026 10:00',
      'Дата окончания должна быть позже даты начала',
    ],
    [
      '20.05.2026 10:00 - 20.05.2026 10:30',
      'Минимальная длительность периода позиции — 1 час',
    ],
    [
      '20.05.2026 10:00 - 21.05.2027 10:00',
      'Максимальная длительность периода позиции — 365 дней',
    ],
  ])(
    'rejects invalid position period %s before calling the API',
    async (value, message) => {
      renderPage();
      await screen.findByText('Камера Sony');
      fireEvent.click(screen.getByTestId('position-period-1'));
      const input = await screen.findByPlaceholderText('Выберите период');
      fireEvent.change(input, { target: { value } });
      fireEvent.blur(input);

      expect(bookingsService.update).not.toHaveBeenCalled();
      expect(toast.error).toHaveBeenCalledWith(message);
      expect(screen.getByTestId('position-period-1')).toHaveTextContent(
        /10\.05\.2026.*12\.05\.2026/,
      );
    },
  );

  it('rejects a cleared position period before calling the API', async () => {
    renderPage();
    await screen.findByText('Камера Sony');
    fireEvent.click(screen.getByTestId('position-period-1'));
    const input = await screen.findByPlaceholderText('Выберите период');
    fireEvent.change(input, { target: { value: '' } });
    fireEvent.blur(input);

    expect(bookingsService.update).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith('Укажите обе даты периода позиции');
    expect(screen.getByTestId('position-period-1')).toHaveTextContent(
      /10\.05\.2026.*12\.05\.2026/,
    );
  });

  it('shows a clear conflict message and keeps the old dates on 409', async () => {
    renderPage();
    await screen.findByText('Камера Sony');
    vi.mocked(bookingsService.update).mockRejectedValueOnce(
      new ApiError('Equipment 100 is not available', 409, new AxiosError('Conflict')),
    );

    fireEvent.click(screen.getByTestId('position-period-1'));
    const input = await screen.findByPlaceholderText('Выберите период');
    fireEvent.change(input, {
      target: { value: '20.05.2026 10:00 - 22.05.2026 12:00' },
    });
    fireEvent.blur(input);

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'Оборудование недоступно на выбранный период',
      ),
    );
    expect(toast.success).not.toHaveBeenCalled();
    expect(bookingsService.update).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('position-period-1')).toHaveTextContent(
      /10\.05\.2026.*12\.05\.2026/,
    );
  });

  it('rolls the UI back and shows the backend message on a generic error', async () => {
    renderPage();
    await screen.findByText('Камера Sony');
    vi.mocked(bookingsService.update).mockRejectedValueOnce(
      new Error('Сервер отклонил обновление дат'),
    );

    fireEvent.click(screen.getByTestId('position-period-1'));
    const input = await screen.findByPlaceholderText('Выберите период');
    fireEvent.change(input, {
      target: { value: '20.05.2026 10:00 - 22.05.2026 12:00' },
    });
    fireEvent.blur(input);

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Сервер отклонил обновление дат'),
    );
    expect(toast.success).not.toHaveBeenCalled();
    expect(screen.getByTestId('position-period-1')).toHaveTextContent(
      /10\.05\.2026.*12\.05\.2026/,
    );
  });

  it.each([
    ShipmentStatus.BOOKED,
    ShipmentStatus.ACTIVE,
    ShipmentStatus.OVERDUE,
  ])('keeps position date editing available for %s shipments', async (status) => {
    currentShipment = { ...currentShipment, status };
    renderPage();
    await screen.findByText('Камера Sony');
    expect(screen.getByTestId('position-period-1')).toBeEnabled();
    expect(screen.getByTestId('position-period-2')).toBeEnabled();
  });

  it.each([ShipmentStatus.COMPLETED, ShipmentStatus.CANCELLED])(
    'disables position date editing for %s shipments',
    async (status) => {
      currentShipment = { ...currentShipment, status };
      renderPage();
      await screen.findByText('Камера Sony');
      expect(screen.getByTestId('position-period-1')).toBeDisabled();
      expect(screen.getByTestId('position-period-2')).toBeDisabled();
    },
  );

  it('disables date editing only for a position with an actual return date', async () => {
    currentShipment = {
      ...currentShipment,
      bookings: currentShipment.bookings.map((booking) =>
        booking.id === 1
          ? {
              ...booking,
              actual_return_date: '2026-05-12T09:00:00Z',
              booking_status: 'COMPLETED',
            }
          : booking,
      ),
    };
    renderPage();
    await screen.findByText('Камера Sony');
    const returnedPicker = screen.getByTestId('position-period-1');
    expect(returnedPicker).toBeDisabled();
    expect(returnedPicker).toHaveAttribute(
      'title',
      'Даты принятой позиции изменить нельзя',
    );
    expect(screen.getByTestId('position-period-2')).toBeEnabled();
  });

  it.each(['COMPLETED', 'CANCELLED'])(
    'disables date editing for a %s position without an actual return date',
    async (status) => {
      currentShipment = {
        ...currentShipment,
        bookings: currentShipment.bookings.map((booking) =>
          booking.id === 1
            ? {
                ...booking,
                booking_status: status,
                actual_return_date: null,
              }
            : booking,
        ),
      };
      renderPage();
      await screen.findByText('Камера Sony');
      const closedPicker = screen.getByTestId('position-period-1');
      expect(closedPicker).toBeDisabled();
      expect(closedPicker).toHaveAttribute(
        'title',
        'Даты закрытой позиции изменить нельзя',
      );
      expect(screen.getByTestId('position-period-2')).toBeEnabled();
    },
  );

  it('keeps individual position dates when the shipment period changes', async () => {
    vi.mocked(shipmentsService.update).mockImplementationOnce(
      async (_projectId, _shipmentId, data) => {
        const nextStart = data.start_date as string;
        const nextEnd = data.end_date as string;
        currentShipment = {
          ...currentShipment,
          start_date: nextStart,
          end_date: nextEnd,
          bookings: currentShipment.bookings.map((booking) =>
            booking.id === 2
              ? {
                  ...booking,
                  start_date: nextStart,
                  end_date: nextEnd,
                  has_different_dates: false,
                }
              : booking,
          ),
        };
        return currentShipment;
      },
    );
    renderPage();
    await screen.findByText('Камера Sony');

    fireEvent.click(screen.getByTestId('shipment-period'));
    const periodInput = await screen.findByPlaceholderText('Выберите период');
    fireEvent.change(periodInput, {
      target: { value: '20.05.2026 10:00 - 22.05.2026 12:00' },
    });
    fireEvent.blur(periodInput);

    await waitFor(() =>
      expect(screen.getByTestId('position-period-2')).toHaveTextContent(
        /20\.05\.2026.*22\.05\.2026/,
      ),
    );
    expect(screen.getByTestId('position-period-1')).toHaveTextContent(
      /10\.05\.2026.*12\.05\.2026/,
    );
  });

  it('keeps search query and current page when a position period is saved', async () => {
    const paginated = vi.mocked(shipmentsService.getBookingsPaginated);
    paginated.mockImplementation(async (_projectId, _shipmentId, params = {}) => {
      const page = params.page ?? 1;
      const size = params.size ?? 20;
      return {
        items: [
          page === 1 ? currentShipment.bookings[0] : currentShipment.bookings[1],
        ],
        total: 25,
        page,
        size,
        pages: 2,
      };
    });
    renderPage();
    await screen.findByText('Камера Sony');

    const search = screen.getByTestId('shipment-equipment-search');
    fireEvent.change(search, { target: { value: 'Кам' } });
    await waitFor(() =>
      expect(paginated).toHaveBeenCalledWith(10, 101, {
        page: 1,
        size: 20,
        query: 'Кам',
      }),
    );
    expect(await screen.findByText('Стр. 1 из 2')).toBeInTheDocument();

    const pageText = screen.getByText(/Стр\. \d+ из \d+/);
    const pageButtons = within(pageText.parentElement as HTMLElement).getAllByRole(
      'button',
    );
    fireEvent.click(pageButtons[pageButtons.length - 1]);
    await waitFor(() =>
      expect(paginated).toHaveBeenCalledWith(10, 101, {
        page: 2,
        size: 20,
        query: 'Кам',
      }),
    );
    expect(await screen.findByText('Штатив')).toBeInTheDocument();

    paginated.mockClear();
    fireEvent.click(screen.getByTestId('position-period-2'));
    const periodInput = await screen.findByPlaceholderText('Выберите период');
    fireEvent.change(periodInput, {
      target: { value: '21.05.2026 10:00 - 23.05.2026 12:00' },
    });
    fireEvent.blur(periodInput);

    await waitFor(() =>
      expect(bookingsService.update).toHaveBeenCalledWith(2, {
        start_date: new Date(2026, 4, 21, 10, 0).toISOString(),
        end_date: new Date(2026, 4, 23, 12, 0).toISOString(),
      }),
    );
    await waitFor(() =>
      expect(paginated).toHaveBeenCalledWith(10, 101, {
        page: 2,
        size: 20,
        query: 'Кам',
      }),
    );
    expect(screen.getByTestId('shipment-equipment-search')).toHaveValue('Кам');
    expect(screen.getByText('Стр. 2 из 2')).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByTestId('position-period-2')).toHaveTextContent(
        /21\.05\.2026.*23\.05\.2026/,
      ),
    );
  });

  it('serializes position and header PATCHes and blocks shipment cancellation while a position save is pending', async () => {
    renderPage();
    await screen.findByText('Камера Sony');
    const pendingPosition = deferred<
      Awaited<ReturnType<typeof bookingsService.update>>
    >();
    vi.mocked(bookingsService.update).mockReturnValueOnce(pendingPosition.promise);

    fireEvent.click(screen.getByTestId('position-period-1'));
    const periodInput = await screen.findByPlaceholderText('Выберите период');
    fireEvent.change(periodInput, {
      target: { value: '20.05.2026 10:00 - 22.05.2026 12:00' },
    });
    fireEvent.blur(periodInput);
    await waitFor(() => expect(bookingsService.update).toHaveBeenCalledTimes(1));

    expect(screen.getByTestId('cancel-shipment-open')).toBeDisabled();
    expect(screen.getByTestId('delete-shipment-open')).toBeDisabled();

    fireEvent.click(screen.getByTestId('shipment-name'));
    const nameInput = screen.getByLabelText('Название отгрузки');
    fireEvent.change(nameInput, { target: { value: 'Камера 1' } });
    fireEvent.blur(nameInput);
    await waitFor(() =>
      expect(screen.getByTestId('shipment-name-saving')).toBeInTheDocument(),
    );
    expect(shipmentsService.update).not.toHaveBeenCalled();

    await act(async () => {
      pendingPosition.resolve({
        ...currentShipment.bookings[0],
        start_date: new Date(2026, 4, 20, 10, 0).toISOString(),
        end_date: new Date(2026, 4, 22, 12, 0).toISOString(),
      } as unknown as Awaited<ReturnType<typeof bookingsService.update>>);
    });

    await waitFor(() =>
      expect(shipmentsService.update).toHaveBeenCalledWith(10, 101, {
        name: 'Камера 1',
      }),
    );
    await waitFor(() =>
      expect(screen.getByTestId('cancel-shipment-open')).toBeEnabled(),
    );
  });

  it('blocks shipment cancellation and deletion while a position delete is pending', async () => {
    renderPage();
    await screen.findByText('Камера Sony');
    const pendingDelete = deferred<void>();
    vi.spyOn(bookingsService, 'delete').mockReturnValueOnce(pendingDelete.promise);

    fireEvent.click(screen.getByTestId('delete-position-1'));
    const dialog = await screen.findByTestId('delete-position-dialog');
    fireEvent.click(within(dialog).getByTestId('confirm-delete-position'));
    await waitFor(() => expect(bookingsService.delete).toHaveBeenCalledWith(1));

    expect(screen.getByTestId('cancel-shipment-open')).toBeDisabled();
    expect(screen.getByTestId('delete-shipment-open')).toBeDisabled();
    expect(within(dialog).getByTestId('confirm-delete-position')).toBeDisabled();

    await act(async () => {
      pendingDelete.resolve(undefined);
    });
    await waitFor(() =>
      expect(screen.getByTestId('cancel-shipment-open')).toBeEnabled(),
    );
  });

  it('disables the shipment delete confirmation while a header field is saving', async () => {
    renderPage();
    await screen.findByText('Камера Sony');
    fireEvent.click(screen.getByTestId('shipment-name'));
    const nameInput = screen.getByLabelText('Название отгрузки');
    fireEvent.change(nameInput, { target: { value: 'Камера 1' } });
    const pending = deferred<ShipmentWithBookings>();
    vi.mocked(shipmentsService.update).mockReturnValueOnce(pending.promise);

    fireEvent.click(screen.getByTestId('delete-shipment-open'));
    const dialog = await screen.findByTestId('delete-shipment-dialog');
    fireEvent.blur(nameInput);
    await waitFor(() => expect(shipmentsService.update).toHaveBeenCalledTimes(1));

    expect(within(dialog).getByTestId('confirm-delete-shipment')).toBeDisabled();
    await act(async () => {
      pending.resolve({ ...shipmentFixture, name: 'Камера 1' });
    });
    await waitFor(() =>
      expect(within(dialog).getByTestId('confirm-delete-shipment')).toBeEnabled(),
    );
  });
});
