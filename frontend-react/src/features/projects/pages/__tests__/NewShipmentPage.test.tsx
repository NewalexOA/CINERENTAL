import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { toast } from 'sonner';
import NewShipmentPage from '../NewShipmentPage';
import { clientsService } from '../../../../services/clients';
import { equipmentService } from '../../../../services/equipment';
import { projectsService } from '../../../../services/projects';
import { shipmentsService } from '../../../../services/shipments';
import { ProjectStatus } from '../../../../types/project';

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
  },
}));

const routerMock = vi.hoisted(() => ({ navigate: vi.fn() }));
vi.mock('react-router-dom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router-dom')>();
  return {
    ...actual,
    useNavigate: () => routerMock.navigate,
  };
});

const equipmentMock = vi.hoisted(() => ({
  equipment: {
    id: 5,
    name: 'Камера Sony',
    barcode: '00000000005',
    category_id: 1,
    status: 'AVAILABLE',
    replacement_cost: 1000,
    serial_number: 'SN-1',
    category_name: 'Камеры',
  },
  equipment2: {
    id: 6,
    name: 'Штатив',
    barcode: '00000000006',
    category_id: 2,
    status: 'AVAILABLE',
    replacement_cost: 500,
    serial_number: 'SN-2',
    category_name: 'Аксессуары',
  },
}));

vi.mock('../../../equipment/components/EquipmentPicker', () => ({
  EquipmentPicker: ({
    onAdd,
  }: {
    onAdd: (equipment: typeof equipmentMock.equipment) => void;
  }) => (
    <div>
      <button type="button" onClick={() => onAdd(equipmentMock.equipment)}>
        add-equipment-mock
      </button>
      <button
        type="button"
        onClick={() => onAdd(equipmentMock.equipment2 as unknown as typeof equipmentMock.equipment)}
      >
        add-equipment-mock-2
      </button>
    </div>
  ),
}));

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}

const projectFixture = {
  id: 10,
  name: 'Проект RENTAL',
  client_id: 1,
  client_name: 'Иван',
  start_date: '2026-05-10T09:00:00Z',
  end_date: '2026-05-12T12:00:00Z',
  status: ProjectStatus.DRAFT,
  bookings: [],
  shipments: [],
  next_shipment_number: 2,
};

beforeAll(() => {
  globalThis.ResizeObserver = ResizeObserverStub as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView = () => {};
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(projectsService, 'getById').mockResolvedValue(projectFixture as never);
  vi.spyOn(clientsService, 'getAll').mockResolvedValue([
    { id: 1, name: 'Иван', status: 'ACTIVE' },
    { id: 2, name: 'Анна', status: 'ACTIVE' },
  ] as never);
  vi.spyOn(shipmentsService, 'create').mockResolvedValue({
    id: 55,
    project_id: 10,
    number: 2,
    name: 'Отгрузка №2',
  } as never);
});

afterEach(() => {
  vi.restoreAllMocks();
});

function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/projects/10/shipments/new']}>
        <Routes>
          <Route path="/projects/:id/shipments/new" element={<NewShipmentPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

async function addEquipment() {
  fireEvent.click(screen.getByRole('button', { name: 'add-equipment-mock' }));
  expect(await screen.findByText('Камера Sony')).toBeInTheDocument();
}

async function addSecondEquipment() {
  fireEvent.click(screen.getByRole('button', { name: 'add-equipment-mock-2' }));
  expect(await screen.findByText('Штатив')).toBeInTheDocument();
}

describe('NewShipmentPage', () => {
  it('prefills name, contact and project period and omits untouched overrides', async () => {
    renderPage();
    const nameInput = await screen.findByLabelText('Название отгрузки');
    expect(nameInput).toHaveValue('Отгрузка №2');
    expect(screen.getByRole('combobox')).toHaveTextContent('Иван');
    const periodInput = screen.getByPlaceholderText('Выберите период') as HTMLInputElement;
    await waitFor(() => expect(periodInput.value).toContain('10.05.2026'));

    await addEquipment();
    fireEvent.click(screen.getByRole('button', { name: /Создать отгрузку/ }));

    await waitFor(() => expect(shipmentsService.create).toHaveBeenCalledTimes(1));
    const [projectId, payload] = vi.mocked(shipmentsService.create).mock
      .calls[0] as unknown as [number, Record<string, unknown>];
    expect(projectId).toBe(10);
    expect(payload).not.toHaveProperty('name');
    expect(payload).not.toHaveProperty('contact_client_id');
    expect(payload.start_date).toBe(projectFixture.start_date);
    expect(payload.end_date).toBe(projectFixture.end_date);
    expect(payload.bookings).toEqual([
      {
        equipment_id: 5,
        start_date: projectFixture.start_date,
        end_date: projectFixture.end_date,
        quantity: 1,
      },
    ]);
    await waitFor(() =>
      expect(routerMock.navigate).toHaveBeenCalledWith('/projects/10/shipments/55'),
    );
  });

  it('sends explicit name and contact when the manager changes them', async () => {
    renderPage();
    const nameInput = await screen.findByLabelText('Название отгрузки');
    fireEvent.change(nameInput, { target: { value: 'Камера 1' } });

    await waitFor(() => expect(clientsService.getAll).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('combobox'));
    fireEvent.click(await screen.findByText('Анна'));
    await addEquipment();
    fireEvent.click(screen.getByRole('button', { name: /Создать отгрузку/ }));

    await waitFor(() => expect(shipmentsService.create).toHaveBeenCalledTimes(1));
    const [, payload] = vi.mocked(shipmentsService.create).mock
      .calls[0] as unknown as [number, Record<string, unknown>];
    expect(payload.name).toBe('Камера 1');
    expect(payload.contact_client_id).toBe(2);
  });

  it('rejects saving without positions', async () => {
    renderPage();
    await screen.findByLabelText('Название отгрузки');
    fireEvent.click(screen.getByRole('button', { name: /Создать отгрузку/ }));
    expect(shipmentsService.create).not.toHaveBeenCalled();
    expect(routerMock.navigate).not.toHaveBeenCalled();
  });

  it('updates default position dates when the shipment period changes', async () => {
    renderPage();
    await screen.findByLabelText('Название отгрузки');
    await addEquipment();
    const periodInputs = screen.getAllByPlaceholderText('Выберите период');
    fireEvent.change(periodInputs[0], {
      target: { value: '03.06.2026 10:00 - 04.06.2026 12:00' },
    });
    fireEvent.blur(periodInputs[0]);
    fireEvent.click(screen.getByRole('button', { name: /Создать отгрузку/ }));

    await waitFor(() => expect(shipmentsService.create).toHaveBeenCalledTimes(1));
    const [, payload] = vi.mocked(shipmentsService.create).mock
      .calls[0] as unknown as [number, Record<string, unknown>];
    const expectedStart = new Date(2026, 5, 3, 10, 0).toISOString();
    const expectedEnd = new Date(2026, 5, 4, 12, 0).toISOString();
    expect(payload.start_date).toBe(expectedStart);
    expect(payload.end_date).toBe(expectedEnd);
    expect(payload.bookings).toEqual([
      {
        equipment_id: 5,
        start_date: expectedStart,
        end_date: expectedEnd,
        quantity: 1,
      },
    ]);
  });

  it('stays in the form when the server rejects creation', async () => {
    vi.spyOn(shipmentsService, 'create').mockRejectedValue(new Error('Нет оборудования'));
    renderPage();
    await screen.findByLabelText('Название отгрузки');
    await addEquipment();
    fireEvent.click(screen.getByRole('button', { name: /Создать отгрузку/ }));
    await waitFor(() => expect(shipmentsService.create).toHaveBeenCalledTimes(1));
    expect(routerMock.navigate).not.toHaveBeenCalled();
    expect(await screen.findByLabelText('Название отгрузки')).toBeInTheDocument();
  });

  it('omits untouched name and contact when other fields are edited', async () => {
    renderPage();
    await screen.findByLabelText('Название отгрузки');
    fireEvent.change(screen.getByLabelText('Описание'), {
      target: { value: 'Описание без правки имени' },
    });
    fireEvent.change(screen.getByLabelText('Заметки'), {
      target: { value: 'Заметки' },
    });
    await addEquipment();
    fireEvent.click(screen.getByRole('button', { name: /Создать отгрузку/ }));

    await waitFor(() => expect(shipmentsService.create).toHaveBeenCalledTimes(1));
    const [, payload] = vi.mocked(shipmentsService.create).mock
      .calls[0] as unknown as [number, Record<string, unknown>];
    expect(payload).not.toHaveProperty('name');
    expect(payload).not.toHaveProperty('contact_client_id');
    expect(payload.description).toBe('Описание без правки имени');
    expect(payload.notes).toBe('Заметки');
  });

  it('counts conflicts and rejected availability checks in applyPeriodToAll', async () => {
    const check = vi
      .spyOn(equipmentService, 'checkAvailability')
      .mockResolvedValueOnce({ is_available: false, conflicts: [] } as never)
      .mockRejectedValueOnce(new Error('network'));
    renderPage();
    await screen.findByLabelText('Название отгрузки');
    await addEquipment();
    await addSecondEquipment();
    fireEvent.click(screen.getByRole('button', { name: /Применить даты ко всем/ }));

    await waitFor(() => expect(check).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(toast.warning).toHaveBeenCalled());
    expect(toast.success).not.toHaveBeenCalled();
    const message = vi.mocked(toast.warning).mock.calls[0][0] as string;
    expect(message).toContain('недоступно позиций: 1');
    expect(message).toContain('ошибок проверки: 1');
  });

  it('rejects a period whose end is not after start', async () => {
    renderPage();
    await screen.findByLabelText('Название отгрузки');
    await addEquipment();
    const periodInput = screen.getAllByPlaceholderText('Выберите период')[0];
    fireEvent.change(periodInput, {
      target: { value: '10.05.2026 12:00 - 10.05.2026 12:00' },
    });
    fireEvent.blur(periodInput);
    fireEvent.click(screen.getByRole('button', { name: /Создать отгрузку/ }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Дата окончания должна быть позже даты начала'),
    );
    expect(shipmentsService.create).not.toHaveBeenCalled();
  });

  it('does not keep a one-sided range on default-period items', async () => {
    renderPage();
    await screen.findByLabelText('Название отгрузки');
    await addEquipment();
    const periodInput = screen.getAllByPlaceholderText('Выберите период')[0];
    // One-sided input is not a complete period: the previous full period stays.
    fireEvent.change(periodInput, { target: { value: '03.06.2026 10:00' } });
    fireEvent.blur(periodInput);
    fireEvent.click(screen.getByRole('button', { name: /Создать отгрузку/ }));

    await waitFor(() => expect(shipmentsService.create).toHaveBeenCalledTimes(1));
    const [, payload] = vi.mocked(shipmentsService.create).mock
      .calls[0] as unknown as [number, Record<string, unknown>];
    expect(payload.start_date).toBe(projectFixture.start_date);
    expect(payload.end_date).toBe(projectFixture.end_date);
    expect(payload.bookings).toEqual([
      {
        equipment_id: 5,
        start_date: projectFixture.start_date,
        end_date: projectFixture.end_date,
        quantity: 1,
      },
    ]);
  });

  it('guards against double submit while creation is pending', async () => {
    let resolveCreate: ((value: unknown) => void) | undefined;
    vi.spyOn(shipmentsService, 'create').mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveCreate = resolve;
        }) as never,
    );
    renderPage();
    await screen.findByLabelText('Название отгрузки');
    await addEquipment();
    const submit = screen.getByRole('button', { name: /Создать отгрузку/ });
    const form = document.getElementById('new-shipment-form') as HTMLFormElement;
    expect(submit).toHaveAttribute('type', 'submit');
    expect(submit).toHaveAttribute('form', 'new-shipment-form');

    fireEvent.click(submit);
    fireEvent.submit(form);
    fireEvent.click(submit);
    await waitFor(() => expect(shipmentsService.create).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(submit).toBeDisabled());

    resolveCreate?.({ id: 55, project_id: 10, number: 2, name: 'Отгрузка №2' });
    await waitFor(() =>
      expect(routerMock.navigate).toHaveBeenCalledWith('/projects/10/shipments/55'),
    );
  });
});
