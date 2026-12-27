import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { toast } from 'sonner';
import NewShipmentPage from '../NewShipmentPage';
import { clientsService } from '../../../../services/clients';
import { projectsService } from '../../../../services/projects';
import { shipmentsService } from '../../../../services/shipments';
import { ProjectStatus, ShipmentStatus } from '../../../../types/project';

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
  status: ProjectStatus.ACTIVE,
  bookings: [],
  shipments: [],
  next_shipment_number: 2,
};

const createdShipment = {
  id: 55,
  project_id: 10,
  number: 2,
  name: 'Отгрузка №2',
  contact_client_id: 1,
  start_date: projectFixture.start_date,
  end_date: projectFixture.end_date,
  status: ShipmentStatus.BOOKED,
  bookings: [
    {
      id: 1,
      equipment_id: 5,
      start_date: projectFixture.start_date,
      end_date: projectFixture.end_date,
      quantity: 1,
    },
  ],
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
  vi.spyOn(shipmentsService, 'create').mockResolvedValue(createdShipment as never);
});

afterEach(() => {
  vi.restoreAllMocks();
});

function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const utils = render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/projects/10/shipments/new']}>
        <Routes>
          <Route path="/projects/:id/shipments/new" element={<NewShipmentPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { ...utils, queryClient };
}

async function waitForPrefilledContact() {
  await waitFor(() => expect(screen.getByRole('combobox')).toHaveTextContent('Иван'));
}

async function setInlineName(value: string) {
  fireEvent.click(await screen.findByTestId('shipment-name'));
  const input = screen.getByLabelText('Название отгрузки');
  fireEvent.change(input, { target: { value } });
  fireEvent.blur(input);
  await waitFor(() =>
    expect(screen.queryByLabelText('Название отгрузки')).not.toBeInTheDocument(),
  );
}

async function setInlineNotes(value: string) {
  fireEvent.click(screen.getByTestId('shipment-notes'));
  const notes = screen.getByLabelText('Заметки');
  fireEvent.change(notes, { target: { value } });
  fireEvent.blur(notes);
  await waitFor(() =>
    expect(screen.queryByRole('textbox', { name: 'Заметки' })).not.toBeInTheDocument(),
  );
}

async function openHeaderPeriodInput(): Promise<HTMLInputElement> {
  fireEvent.click(screen.getByLabelText('Даты отгрузки'));
  await waitFor(() => {
    const content = document.querySelector(
      '[data-radix-popper-content-wrapper] [data-state="open"]',
    );
    expect(content?.querySelector('input[placeholder="Выберите период"]')).not.toBeNull();
  });
  const live = document.querySelector(
    '[data-radix-popper-content-wrapper] [data-state="open"] input[placeholder="Выберите период"]',
  ) as HTMLInputElement | null;
  expect(live).not.toBeNull();
  return live as HTMLInputElement;
}

async function addEquipment() {
  fireEvent.click(screen.getByRole('button', { name: 'add-equipment-mock' }));
  expect(await screen.findByText('Камера Sony')).toBeInTheDocument();
}

async function addSecondEquipment() {
  fireEvent.click(screen.getByRole('button', { name: 'add-equipment-mock-2' }));
  expect(await screen.findByText('Штатив')).toBeInTheDocument();
}

function createButton() {
  return screen.getByRole('button', { name: 'Создать отгрузку' });
}

describe('NewShipmentPage — unified create editor', () => {
  it('renders the project header, inline shipment fields and notes on the right', async () => {
    renderPage();
    const name = await screen.findByTestId('shipment-name');
    expect(name).toHaveTextContent('Отгрузка №2');
    expect(screen.queryByLabelText('Название отгрузки')).not.toBeInTheDocument();
    expect(screen.getByRole('heading')).toHaveTextContent('Новая отгрузка');
    expect(screen.getByTestId('shipment-header-project')).toHaveTextContent('Проект: Проект RENTAL');
    expect(screen.queryByTestId('shipment-status')).not.toBeInTheDocument();
    expect(screen.queryByTestId('shipment-positions-count')).not.toBeInTheDocument();
    const meta = screen.getByTestId('shipment-header-meta');
    expect(meta).toHaveTextContent('Клиент:');
    expect(meta).toHaveTextContent('Отгрузка:');
    expect(meta).toHaveTextContent('Период отгрузки:');
    expect(screen.getByLabelText('Клиент')).toBeInTheDocument();
    expect(screen.getByLabelText('Даты отгрузки')).toBeInTheDocument();
    const notesColumn = screen.getByTestId('shipment-header-notes');
    expect(within(notesColumn).getByText('Заметки')).toBeInTheDocument();
    expect(within(notesColumn).getByTestId('shipment-notes')).toHaveTextContent(
      'Добавить заметки',
    );
    expect(
      meta.compareDocumentPosition(notesColumn) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: 'Заметки' })).not.toBeInTheDocument();
    const header = screen.getByTestId('shipment-editor-header');
    expect(header.querySelectorAll('input, textarea')).toHaveLength(0);
    expect(screen.queryByRole('textbox', { name: 'Описание' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Применить даты ко всем/ })).not.toBeInTheDocument();
  });

  it('keeps status badges and the position counter out of the create header', async () => {
    renderPage();
    await screen.findByTestId('shipment-editor-header');
    expect(screen.queryByTestId('shipment-status')).not.toBeInTheDocument();
    expect(screen.queryByTestId('shipment-positions-count')).not.toBeInTheDocument();
    expect(screen.getByTestId('shipment-editor-header')).not.toHaveTextContent('Статус:');
    expect(screen.getByTestId('shipment-editor-header')).not.toHaveTextContent('Позиций:');
  });

  it('falls back to the highest existing shipment number when next_shipment_number is absent', async () => {
    vi.spyOn(projectsService, 'getById').mockResolvedValue({
      ...projectFixture,
      next_shipment_number: undefined,
      shipments: [
        { id: 98, number: 4, name: 'Отгрузка №4', status: 'COMPLETED' },
        { id: 99, number: 2, name: 'Отгрузка №2', status: 'COMPLETED' },
      ],
    } as never);
    renderPage();

    expect(await screen.findByTestId('shipment-name')).toHaveTextContent('Отгрузка №5');
  });

  it.each([
    ['both dates absent', { start_date: null, end_date: null }],
    ['only start absent', { start_date: null, end_date: '2026-05-12T12:00:00Z' }],
    ['only end absent', { start_date: '2026-05-10T09:00:00Z', end_date: null }]
  ])('requires both shipment dates when the project plan period is incomplete (%s)', async (_label, dates) => {
    vi.spyOn(projectsService, 'getById').mockResolvedValue({
      ...projectFixture,
      ...dates,
    } as never);
    renderPage();
    await waitForPrefilledContact();
    await addEquipment();

    const periodTrigger = screen.getByLabelText('Даты отгрузки');
    expect(periodTrigger).toHaveTextContent('—');
    expect(createButton()).toBeDisabled();

    const periodInput = await openHeaderPeriodInput();
    expect(periodInput.value).toBe('');
    fireEvent.change(periodInput, {
      target: { value: '01.06.2026 10:00 - 02.06.2026 12:00' },
    });
    fireEvent.blur(periodInput);
    await waitFor(() => expect(createButton()).toBeEnabled());
  });

  it('shows a client loading error with retry and unblocks creation after retry', async () => {
    vi.spyOn(clientsService, 'getAll')
      .mockRejectedValueOnce(new Error('Клиенты недоступны'))
      .mockResolvedValue([{ id: 1, name: 'Иван', status: 'ACTIVE' }] as never);
    renderPage();

    expect(await screen.findByTestId('shipment-clients-error')).toHaveTextContent(
      'Не удалось загрузить клиентов',
    );
    await addEquipment();
    expect(createButton()).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: 'Повторить' }));
    await waitFor(() =>
      expect(screen.queryByTestId('shipment-clients-error')).not.toBeInTheDocument(),
    );
    await waitFor(() => expect(screen.getByRole('combobox')).toHaveTextContent('Иван'));
    await waitFor(() => expect(createButton()).toBeEnabled());
  });

  it('prefills the next shipment number from project.next_shipment_number, active primary client and plan period', async () => {
    vi.spyOn(projectsService, 'getById').mockResolvedValue({
      ...projectFixture,
      next_shipment_number: 7,
      shipments: [
        { id: 99, number: 99, name: 'Отгрузка №99', status: ShipmentStatus.BOOKED },
      ],
    } as never);
    renderPage();

    const name = await screen.findByTestId('shipment-name');
    expect(name).toHaveTextContent('Отгрузка №7');
    await waitForPrefilledContact();
    const periodTrigger = screen.getByLabelText('Даты отгрузки');
    await waitFor(() => expect(periodTrigger).toHaveTextContent('10.05.2026'));
    expect(periodTrigger).toHaveTextContent('12.05.2026');
    expect(screen.getByTestId('shipment-notes')).toHaveTextContent('Добавить заметки');
    expect(screen.queryByRole('textbox', { name: 'Заметки' })).not.toBeInTheDocument();
  });

  it('creates the shipment atomically with bookings, notes and without description or untouched overrides', async () => {
    const { queryClient } = renderPage();
    await screen.findByTestId('shipment-name');
    await waitForPrefilledContact();
    await addEquipment();
    expect(screen.queryByTestId('shipment-positions-count')).not.toBeInTheDocument();
    await setInlineNotes('Забрать утром');

    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
    fireEvent.click(createButton());

    await waitFor(() => expect(shipmentsService.create).toHaveBeenCalledTimes(1));
    const [projectId, payload] = vi.mocked(shipmentsService.create).mock
      .calls[0] as unknown as [number, Record<string, unknown>];
    expect(projectId).toBe(10);
    expect(payload).not.toHaveProperty('name');
    expect(payload).not.toHaveProperty('contact_client_id');
    expect(payload).not.toHaveProperty('description');
    expect(payload.notes).toBe('Забрать утром');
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
    const invalidatedKeys = invalidateSpy.mock.calls.map(([arg]) =>
      JSON.stringify((arg as { queryKey: unknown }).queryKey),
    );
    expect(invalidatedKeys).toContain(JSON.stringify(['shipments', 'detail', 10, 55]));
    expect(invalidatedKeys).toContain(JSON.stringify(['shipments', 'bookings', 10, 55]));
    expect(invalidatedKeys).toContain(JSON.stringify(['shipments', 'list', 10]));
    expect(invalidatedKeys).toContain(JSON.stringify(['projects', 'detail', 10]));
    expect(invalidatedKeys).toContain(JSON.stringify(['projects']));
    expect(invalidatedKeys).toContain(JSON.stringify(['bookings']));
    expect(invalidatedKeys).toContain(JSON.stringify(['equipment', 5, 'history']));
    expect(invalidatedKeys).toContain(JSON.stringify(['equipment', 5]));
  });

  it('sends explicit name and contact only after the manager changes them', async () => {
    renderPage();
    await screen.findByTestId('shipment-name');
    await setInlineName('Камера 1');

    await waitForPrefilledContact();
    fireEvent.click(screen.getByRole('combobox'));
    fireEvent.click(await screen.findByRole('option', { name: /Анна/ }));
    await waitFor(() =>
      expect(screen.getByRole('combobox')).toHaveTextContent('Анна'),
    );
    await addEquipment();
    fireEvent.click(createButton());

    await waitFor(() => expect(shipmentsService.create).toHaveBeenCalledTimes(1));
    const [, payload] = vi.mocked(shipmentsService.create).mock
      .calls[0] as unknown as [number, Record<string, unknown>];
    expect(payload.name).toBe('Камера 1');
    expect(payload.contact_client_id).toBe(2);
  });

  it('disables creation while the cart is empty or required fields are invalid', async () => {
    renderPage();
    await screen.findByTestId('shipment-name');
    await waitForPrefilledContact();

    expect(createButton()).toBeDisabled();

    await addEquipment();
    expect(createButton()).toBeEnabled();

    // An empty name is rejected on blur and the prefilled value is restored.
    fireEvent.click(screen.getByTestId('shipment-name'));
    const nameInput = screen.getByLabelText('Название отгрузки');
    fireEvent.change(nameInput, { target: { value: '   ' } });
    fireEvent.blur(nameInput);
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Введите название отгрузки'),
    );
    await waitFor(() =>
      expect(screen.queryByLabelText('Название отгрузки')).not.toBeInTheDocument(),
    );
    expect(screen.getByTestId('shipment-name')).toHaveTextContent('Отгрузка №2');
    expect(createButton()).toBeEnabled();

    // Clearing the period through the picker disables creation.
    fireEvent.click(screen.getByLabelText('Даты отгрузки'));
    fireEvent.click(await screen.findByRole('button', { name: 'Очистить период' }));
    await waitFor(() =>
      expect(screen.getByLabelText('Даты отгрузки')).toHaveTextContent('—'),
    );
    expect(createButton()).toBeDisabled();

    const invalidPeriodInput = await openHeaderPeriodInput();
    fireEvent.change(invalidPeriodInput, {
      target: { value: '10.05.2026 12:00 - 10.05.2026 12:00' },
    });
    fireEvent.blur(invalidPeriodInput);
    await waitFor(() =>
      expect(screen.getByLabelText('Даты отгрузки')).toHaveTextContent('10.05.2026'),
    );
    expect(createButton()).toBeDisabled();

    const validPeriodInput = await openHeaderPeriodInput();
    fireEvent.change(validPeriodInput, {
      target: { value: '10.05.2026 12:00 - 10.05.2026 14:00' },
    });
    fireEvent.blur(validPeriodInput);
    await waitFor(() => expect(createButton()).toBeEnabled());
  });

  it('leaves the contact empty when the project primary client is inactive and requires an active choice', async () => {
    vi.spyOn(clientsService, 'getAll').mockResolvedValue([
      { id: 1, name: 'Иван', status: 'ARCHIVED' },
      { id: 2, name: 'Анна', status: 'ACTIVE' },
    ] as never);
    renderPage();
    await screen.findByTestId('shipment-name');
    await waitFor(() => expect(clientsService.getAll).toHaveBeenCalled());
    await addEquipment();

    await waitFor(() =>
      expect(screen.getByRole('combobox')).toHaveTextContent('Поиск клиента...'),
    );
    expect(createButton()).toBeDisabled();

    fireEvent.click(screen.getByRole('combobox'));
    await waitFor(() =>
      expect(screen.queryByText('Иван')).not.toBeInTheDocument(),
    );
    fireEvent.click(await screen.findByRole('option', { name: /Анна/ }));
    await waitFor(() =>
      expect(screen.getByRole('combobox')).toHaveTextContent('Анна'),
    );
    expect(createButton()).toBeEnabled();

    fireEvent.click(createButton());
    await waitFor(() => expect(shipmentsService.create).toHaveBeenCalledTimes(1));
    const [, payload] = vi.mocked(shipmentsService.create).mock
      .calls[0] as unknown as [number, Record<string, unknown>];
    expect(payload.contact_client_id).toBe(2);
  });

  it('keeps fields and cart intact and shows the error when creation fails', async () => {
    vi.spyOn(shipmentsService, 'create').mockRejectedValue(new Error('Нет оборудования'));
    renderPage();
    await screen.findByTestId('shipment-name');
    await waitForPrefilledContact();
    await setInlineName('Камера 1');
    await setInlineNotes('Важно');
    await addEquipment();

    fireEvent.click(createButton());
    await waitFor(() => expect(shipmentsService.create).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Нет оборудования'));
    expect(routerMock.navigate).not.toHaveBeenCalled();
    expect(screen.getByTestId('shipment-name')).toHaveTextContent('Камера 1');
    expect(screen.getByTestId('shipment-notes')).toHaveTextContent('Важно');
    expect(screen.queryByLabelText('Название отгрузки')).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Заметки' })).not.toBeInTheDocument();
    expect(screen.getByText('Камера Sony')).toBeInTheDocument();
    expect(screen.queryByTestId('shipment-positions-count')).not.toBeInTheDocument();
  });

  it('updates default position dates with the shipment period while preserving custom dates', async () => {
    renderPage();
    await screen.findByTestId('shipment-name');
    await waitForPrefilledContact();
    await addEquipment();
    await addSecondEquipment();

    fireEvent.click(screen.getByLabelText('Даты отгрузки для Камера Sony'));
    const periodInputs = screen.getAllByPlaceholderText('Выберите период');
    const cartPeriodInput = periodInputs[periodInputs.length - 1];
    fireEvent.change(cartPeriodInput, {
      target: { value: '01.06.2026 10:00 - 02.06.2026 12:00' },
    });
    fireEvent.blur(cartPeriodInput);

    const headerPeriodInput = await openHeaderPeriodInput();
    fireEvent.change(headerPeriodInput, {
      target: { value: '03.06.2026 10:00 - 04.06.2026 12:00' },
    });
    fireEvent.blur(headerPeriodInput);
    await waitFor(() =>
      expect(screen.getByLabelText('Даты отгрузки')).toHaveTextContent('03.06.2026'),
    );

    fireEvent.click(createButton());
    await waitFor(() => expect(shipmentsService.create).toHaveBeenCalledTimes(1));
    const [, payload] = vi.mocked(shipmentsService.create).mock
      .calls[0] as unknown as [number, { bookings: Array<Record<string, unknown>> }];
    const custom = payload.bookings.find((booking) => booking.equipment_id === 5);
    const defaultDates = payload.bookings.find((booking) => booking.equipment_id === 6);
    expect(custom).toMatchObject({
      start_date: new Date(2026, 5, 1, 10, 0).toISOString(),
      end_date: new Date(2026, 5, 2, 12, 0).toISOString(),
    });
    expect(defaultDates).toMatchObject({
      start_date: new Date(2026, 5, 3, 10, 0).toISOString(),
      end_date: new Date(2026, 5, 4, 12, 0).toISOString(),
    });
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
    await screen.findByTestId('shipment-name');
    await waitForPrefilledContact();
    await addEquipment();

    const submit = createButton();
    fireEvent.click(submit);
    fireEvent.click(submit);
    await waitFor(() => expect(shipmentsService.create).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(submit).toBeDisabled());

    resolveCreate?.(createdShipment);
    await waitFor(() =>
      expect(routerMock.navigate).toHaveBeenCalledWith('/projects/10/shipments/55'),
    );
  });
});
