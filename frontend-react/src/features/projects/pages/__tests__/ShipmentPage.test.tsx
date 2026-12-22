import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { toast } from 'sonner';
import ShipmentPage from '../ShipmentPage';
import { projectsService } from '../../../../services/projects';
import { shipmentsService } from '../../../../services/shipments';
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
      currentShipment = { ...currentShipment, ...data };
      return currentShipment;
    },
  );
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
