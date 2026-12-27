import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { toast } from 'sonner';

import { AddEquipmentPanel } from '../AddEquipmentPanel';
import { categoriesService } from '../../../../services/categories';
import { clientsService } from '../../../../services/clients';
import { equipmentService } from '../../../../services/equipment';
import { Booking, BookingStatus, PaymentStatus, bookingsService } from '../../../../services/bookings';
import { shipmentsService } from '../../../../services/shipments';
import { Equipment, EquipmentStatus } from '../../../../types/equipment';
import { Project, ProjectStatus, ShipmentStatus, ShipmentSummary } from '../../../../types/project';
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

function makeShipment(project: Project): ShipmentWithBookings {
  const bookings = (project.bookings ?? []).filter(
    (booking) => booking.shipment_id == null || booking.shipment_id === 101,
  );
  return {
    id: 101,
    project_id: project.id,
    number: 1,
    name: 'Отгрузка №1',
    contact_client_id: project.client_id,
    contact_client_name: project.client_name ?? '',
    start_date: project.start_date ?? '2026-02-12T09:00:00Z',
    end_date: project.end_date ?? '2026-05-31T12:00:00Z',
    status: ShipmentStatus.BOOKED,
    bookings: bookings as unknown as ShipmentBooking[],
  };
}

function makeProject(): Project {
  const project: Project = {
    id: 10,
    name: 'Шахты',
    client_id: 1,
    client_name: 'Черных Максим',
    start_date: '2026-02-12T09:00:00Z',
    end_date: '2026-05-31T12:00:00Z',
    status: ProjectStatus.ACTIVE,
    bookings: [],
  };
  project.shipments = [makeShipment(project) as ShipmentSummary];
  return project;
}

function renderPanel(
  project = makeProject(),
  shipment: ShipmentWithBookings = makeShipment(project),
) {
  const onDone = vi.fn();
  vi.spyOn(categoriesService, 'getAll').mockResolvedValue([]);
  vi.spyOn(clientsService, 'getAll').mockResolvedValue([
    { id: 1, name: 'Черных Максим', status: 'ACTIVE' },
    { id: 2, name: 'Анна', status: 'ACTIVE' },
  ] as never);
  vi.spyOn(equipmentService, 'getPaginated').mockResolvedValue({
    items: [makeEquipment(1, 'Камера Sony'), makeEquipment(2, 'Кабель BNC')],
    total: 2,
    pages: 1,
    page: 1,
    size: 20,
  } as never);

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

  const renderTree = (currentShipment: ShipmentWithBookings) => (
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <AddEquipmentPanel project={project} shipment={currentShipment} onDone={onDone} />
      </MemoryRouter>
    </QueryClientProvider>
  );
  const utils = render(renderTree(shipment));

  return {
    ...utils,
    onDone,
    queryClient,
    rerenderWithShipment: (nextShipment: ShipmentWithBookings) =>
      utils.rerender(renderTree(nextShipment))
  };
}

beforeAll(() => {
  globalThis.ResizeObserver = ResizeObserverStub as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView = () => {};
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe('AddEquipmentPanel — partial success', () => {
  it('issues another cable from the cart after its previous issue was returned', async () => {
    const project = makeProject();
    const create = vi.spyOn(bookingsService, 'create').mockResolvedValue({} as Booking);
    const first = renderPanel(project);
    const issue = async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'Добавить в корзину: Кабель BNC' }));
      fireEvent.click(screen.getByTestId('add-to-project'));
    };
    await issue();
    await waitFor(() => expect(first.onDone).toHaveBeenCalled());
    first.unmount();
    const [issued] = create.mock.calls[0];
    project.bookings = [{
      ...issued, id: 501, booking_status: BookingStatus.COMPLETED,
      actual_return_date: project.end_date,
    } as Booking];
    renderPanel(project);
    await issue();
    await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
    expect(create.mock.calls[1][0]).toEqual(issued);
  });

  it('edits the custom period in the bottom dock and freezes inputs during submission', async () => {
    let finish!: () => void;
    const create = vi.spyOn(bookingsService, 'create').mockImplementation(async () => {
      await new Promise<void>((resolve) => { finish = resolve; });
      throw new Error('Конфликт');
    });
    renderPanel();
    const add = await screen.findByRole('button', { name: 'Добавить в корзину: Кабель BNC' });
    fireEvent.click(add);
    fireEvent.click(screen.getByTestId('cart-dock-toggle'));
    const dock = within(screen.getByTestId('cart-dock'));
    fireEvent.click(dock.getByRole('checkbox'));
    const range = dock.getByRole('textbox');
    fireEvent.change(range, { target: { value: '15.02.2026 10:00 - 17.02.2026 12:00' } });
    fireEvent.blur(range);
    fireEvent.click(dock.getByRole('button', { name: /Добавить в отгрузку/ }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create.mock.calls[0][0].start_date).toBe(new Date(2026, 1, 15, 10).toISOString());
    expect(create.mock.calls[0][0].end_date).toBe(new Date(2026, 1, 17, 12).toISOString());
    expect(add).toBeDisabled();
    expect(screen.getByTestId('scan-input')).toBeDisabled();
    finish();
    await waitFor(() => expect(screen.getByTestId('scan-input')).toBeEnabled());
  });

  it('freezes the custom period row and its calendar while the batch is submitting', async () => {
    vi.spyOn(bookingsService, 'create').mockReturnValue(new Promise<Booking>(() => {}));
    renderPanel();
    fireEvent.click(await screen.findByRole('button', { name: 'Добавить в корзину: Кабель BNC' }));
    fireEvent.click(screen.getByTestId('cart-dock-toggle'));
    const dock = within(screen.getByTestId('cart-dock'));
    fireEvent.click(dock.getByRole('checkbox'));

    const range = dock.getByRole('textbox');
    const calendar = dock.getByRole('button', { name: 'Открыть календарь' });
    expect(range).toBeEnabled();
    expect(calendar).toBeEnabled();

    fireEvent.click(dock.getByRole('button', { name: /Добавить в отгрузку/ }));
    await waitFor(() => expect(range).toBeDisabled());

    // The trigger looks like a live button unless it carries the state itself.
    expect(calendar).toBeDisabled();
    fireEvent.click(calendar);
    expect(dock.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('drops a barcode lookup that lands after the submission has started', async () => {
    let resolveLookup!: (equipment: Equipment) => void;
    const lookup = new Promise<Equipment>((resolve) => { resolveLookup = resolve; });
    vi.spyOn(equipmentService, 'getByBarcode').mockReturnValue(lookup);
    // The submission stays in flight for the whole test.
    vi.spyOn(bookingsService, 'create').mockReturnValue(new Promise<Booking>(() => {}));

    renderPanel();
    fireEvent.click(await screen.findByRole('button', { name: 'Добавить в корзину: Кабель BNC' }));

    const input = screen.getByTestId('scan-input');
    fireEvent.change(input, { target: { value: '00000000001' } });
    // The scan and the submit overlap within one render: the submit sees the
    // cart before the lookup's position exists.
    await act(async () => {
      fireEvent.submit(input.closest('form') as HTMLFormElement);
      fireEvent.click(screen.getByTestId('add-to-project'));
    });
    await waitFor(() => expect(bookingsService.create).toHaveBeenCalledTimes(1));

    resolveLookup(makeEquipment(1, 'Камера Sony'));
    await waitFor(() => expect(input).toHaveValue(''));

    // The batch was sent without this position: adding it now would book it
    // silently after the fact, so the late answer is thrown away.
    const cart = within(screen.getByTestId('add-equipment-cart'));
    expect(cart.queryByTestId('cart-item-1')).not.toBeInTheDocument();
    expect(cart.getByTestId('cart-item-2')).toBeInTheDocument();
    expect(toast.success).not.toHaveBeenCalledWith('Добавлено в корзину: Камера Sony', {
      duration: 2000,
    });
  });

  it('uses the shipment period for cart and submit defaults when project plan dates are null', async () => {
    const project: Project = {
      ...makeProject(),
      start_date: null,
      end_date: null,
    };
    const shipment: ShipmentWithBookings = {
      id: 101,
      project_id: project.id,
      number: 1,
      name: 'Отгрузка №1',
      contact_client_id: 1,
      contact_client_name: 'Черных Максим',
      start_date: '2026-02-12T09:00:00Z',
      end_date: '2026-05-31T12:00:00Z',
      status: ShipmentStatus.BOOKED,
      bookings: [],
    };
    const create = vi.spyOn(bookingsService, 'create').mockResolvedValue({} as Booking);
    renderPanel(project, shipment);

    fireEvent.click(await screen.findByRole('button', { name: 'Добавить в корзину: Кабель BNC' }));
    const cart = screen.getByTestId('add-equipment-cart');
    expect(cart).toHaveTextContent('12.02.2026 – 31.05.2026');

    fireEvent.click(screen.getByTestId('add-to-project'));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create.mock.calls[0][0]).toMatchObject({
      project_id: 10,
      shipment_id: 101,
      start_date: shipment.start_date,
      end_date: shipment.end_date,
    });
  });

  it('sends project and shipment membership assertions when merging quantity', async () => {
    const project = makeProject();
    const existing = {
      id: 501,
      project_id: 10,
      shipment_id: 101,
      client_id: 1,
      equipment_id: 2,
      start_date: '2026-02-12T09:00:00Z',
      end_date: '2026-05-31T12:00:00Z',
      quantity: 2,
      total_amount: 0,
      booking_status: BookingStatus.ACTIVE,
      payment_status: PaymentStatus.PENDING,
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
      equipment_name: 'Кабель BNC',
      client_name: 'Черных Максим',
    } as Booking;
    project.bookings = [existing];
    const create = vi.spyOn(bookingsService, 'create');
    const update = vi.spyOn(bookingsService, 'update').mockResolvedValue({} as Booking);

    renderPanel(project);
    fireEvent.click(await screen.findByRole('button', { name: 'Добавить в корзину: Кабель BNC' }));
    fireEvent.click(screen.getByTestId('add-to-project'));

    await waitFor(() =>
      expect(update).toHaveBeenCalledWith(501, {
        quantity: 3,
        project_id: 10,
        shipment_id: 101,
      }),
    );
    expect(create).not.toHaveBeenCalled();
  });

  it('keeps only the failed positions, attaches the reason, and retries just those', async () => {
    const create = vi
      .spyOn(bookingsService, 'create')
      .mockImplementation(async (data) => {
        if (data.equipment_id === 2) throw new Error('Конфликт с проектом «Триггер»');
        return {} as never;
      });

    const { onDone } = renderPanel();

    fireEvent.click(await screen.findByRole('button', { name: 'Добавить в корзину: Камера Sony' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Добавить в корзину: Кабель BNC' }));

    const cart = screen.getByTestId('add-equipment-cart');
    expect(within(cart).getByTestId('cart-item-1')).toBeInTheDocument();
    expect(within(cart).getByTestId('cart-item-1')).toHaveTextContent('00000000001');
    expect(within(cart).getByTestId('cart-item-1')).toHaveTextContent('Кабели');
    expect(within(cart).getByTestId('cart-item-2')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('add-to-project'));

    await screen.findByTestId('add-equipment-result-banner');

    // The successful position leaves the cart; the failed one stays with its reason.
    expect(within(cart).queryByTestId('cart-item-1')).not.toBeInTheDocument();
    const failed = within(cart).getByTestId('cart-item-2');
    expect(failed).toBeInTheDocument();
    expect(cart).toHaveTextContent('Конфликт с проектом «Триггер»');
    expect(screen.getByTestId('add-to-project')).toHaveTextContent('Повторить для 1 позиции');
    expect(screen.getByTestId('add-equipment-result-banner')).toHaveTextContent('Добавлено 1 из 2');
    expect(toast.warning).not.toHaveBeenCalled();

    // Retrying sends only the remaining position — the added one cannot double.
    fireEvent.click(screen.getByTestId('add-to-project'));
    await waitFor(() =>
      expect(create.mock.calls.filter(([data]) => data.equipment_id === 1)).toHaveLength(1),
    );
    expect(create.mock.calls.filter(([data]) => data.equipment_id === 2)).toHaveLength(2);
    expect(onDone).not.toHaveBeenCalled();
  });
});

describe('AddEquipmentPanel — shared scan bar', () => {
  it('has neither the Enter keycap nor a scanner status chip', async () => {
    const { container } = renderPanel();
    await screen.findByRole('button', { name: 'Добавить в корзину: Камера Sony' });

    expect(container.querySelector('kbd')).toBeNull();
    expect(screen.queryByText('Сканер готов')).not.toBeInTheDocument();
    expect(screen.queryByText('Сканер запущен')).not.toBeInTheDocument();
    expect(screen.queryByText('Сканер остановлен')).not.toBeInTheDocument();
  });

  it('links the scan input to the hint under the bar', async () => {
    renderPanel();

    const input = await screen.findByTestId('scan-input');
    expect(input).toHaveAccessibleDescription(
      'Скан и ручной ввод штрихкода добавляют позицию в корзину. Каталог ищет по названию, S/N и штрихкоду.',
    );
  });

  it('adds a scanned position when the scan form is submitted', async () => {
    vi.spyOn(equipmentService, 'getByBarcode').mockResolvedValue({
      ...makeEquipment(1, 'Камера Sony'),
      serial_number: 'SN-1',
    });
    renderPanel();

    const input = await screen.findByTestId('scan-input');
    fireEvent.change(input, { target: { value: '00000000001' } });
    fireEvent.submit(input.closest('form') as HTMLFormElement);

    await waitFor(() =>
      expect(
        within(screen.getByTestId('add-equipment-cart')).getByTestId('cart-item-1'),
      ).toBeInTheDocument(),
    );
    const cartItem = screen.getByTestId('cart-item-1');
    expect(cartItem).toHaveTextContent('00000000001');
    expect(cartItem).toHaveTextContent('S/N SN-1');
    expect(cartItem).toHaveTextContent('Кабели');
    expect(toast.success).toHaveBeenCalledWith('Добавлено в корзину: Камера Sony', {
      duration: 2000,
    });
  });

  it('shows the most recently scanned position on top and lifts a rescanned one', async () => {
    vi.spyOn(equipmentService, 'getByBarcode').mockImplementation(async (barcode) =>
      barcode === '00000000001'
        ? makeEquipment(1, 'Камера Sony')
        : makeEquipment(2, 'Кабель BNC'),
    );
    renderPanel();

    const input = await screen.findByTestId('scan-input');
    const scan = async (barcode: string) => {
      fireEvent.change(input, { target: { value: barcode } });
      fireEvent.submit(input.closest('form') as HTMLFormElement);
    };

    await scan('00000000001');
    await waitFor(() =>
      expect(screen.getByTestId('add-equipment-cart')).toHaveTextContent('Камера Sony'),
    );

    await scan('00000000002');
    const cart = screen.getByTestId('add-equipment-cart');
    await waitFor(() => expect(cart).toHaveTextContent('Кабель BNC'));
    expect(
      within(cart)
        .getAllByTestId(/^cart-item-/)
        .map((item) => item.getAttribute('data-testid')),
    ).toEqual(['cart-item-2', 'cart-item-1']);

    // Rescanning the older position bumps its quantity and lifts it to the top.
    await scan('00000000001');
    await waitFor(() =>
      expect(
        within(cart)
          .getAllByTestId(/^cart-item-/)
          .map((item) => item.getAttribute('data-testid')),
      ).toEqual(['cart-item-1', 'cart-item-2']),
    );
  });

  it('gives the cart 44% of every wide layout, with no 1440 px override', async () => {
    renderPanel();

    const grid = await screen.findByTestId('add-equipment-columns');
    expect(grid).toHaveClass('xl:grid-cols-[minmax(0,56fr)_minmax(0,44fr)]');
    expect(grid.className).not.toContain('min-[1440px]');
    expect(grid).not.toHaveClass('min-[1440px]:grid-cols-[minmax(0,1fr)_488px]');
  });
});

describe('AddEquipmentPanel — catalogue preview', () => {
  it('previews a catalogue row with its full composition without adding it', async () => {
    renderPanel();

    fireEvent.click(await screen.findByTestId('equipment-picker-row-1'));

    const strip = screen.getByTestId('scan-result-strip');
    expect(strip).toHaveTextContent('Камера Sony');
    expect(strip).not.toHaveTextContent('Позиция из каталога');
    expect(within(strip).getByRole('link', { name: 'Камера Sony' })).toHaveAttribute(
      'href',
      '/equipment/1',
    );
    expect(await screen.findByTestId('scan-result-description')).toHaveTextContent(
      'Состав оборудования 1',
    );
    expect(screen.queryByTestId('cart-item-1')).not.toBeInTheDocument();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('adds the previewed equipment from the card action', async () => {
    renderPanel();

    fireEvent.click(await screen.findByTestId('equipment-picker-row-1'));
    fireEvent.click(await screen.findByTestId('scan-result-add'));

    expect(screen.getByTestId('cart-item-1')).toBeInTheDocument();
    expect(toast.success).toHaveBeenCalledWith('Добавлено в корзину: Камера Sony', {
      duration: 2000,
    });
    // Once staged, the card offers the cart shortcut instead of a second add.
    expect(screen.queryByTestId('scan-result-add')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Показать в корзине' })).toBeInTheDocument();
  });

  it('opens the preview with Enter on a focused row', async () => {
    renderPanel();

    fireEvent.keyDown(await screen.findByTestId('equipment-picker-row-2'), { key: 'Enter' });

    const strip = screen.getByTestId('scan-result-strip');
    expect(strip).toHaveTextContent('Кабель BNC');
    expect(strip).not.toHaveTextContent('Позиция из каталога');
  });

  it('keeps the «+» button as the cart action and does not open a preview from it', async () => {
    renderPanel();

    fireEvent.click(await screen.findByRole('button', { name: 'Добавить в корзину: Камера Sony' }));

    expect(screen.queryByTestId('scan-result-strip')).not.toBeInTheDocument();
    expect(screen.getByTestId('cart-item-1')).toBeInTheDocument();
    expect(toast.success).toHaveBeenCalledWith('Добавлено в корзину: Камера Sony', {
      duration: 2000,
    });
  });
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function openHeaderPeriod(): Promise<HTMLInputElement> {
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

function makeExistingBooking(
  shipment: ShipmentWithBookings,
  overrides: Partial<ShipmentBooking> = {}
): ShipmentBooking {
  return {
    id: 701,
    project_id: shipment.project_id,
    shipment_id: shipment.id,
    contact_client_id: shipment.contact_client_id,
    contact_client_name: shipment.contact_client_name,
    equipment_id: 2,
    equipment_name: 'Кабель BNC',
    start_date: shipment.start_date,
    end_date: shipment.end_date,
    booking_status: BookingStatus.ACTIVE,
    quantity: 1,
    ...overrides,
  };
}

describe('AddEquipmentPanel — unified add header and immediate PATCH', () => {
  it('renders the shared inline header without statuses or position count and with notes on the right', async () => {
    const project = makeProject();
    const shipment = makeShipment(project);
    shipment.status = ShipmentStatus.ACTIVE;
    shipment.bookings = [
      makeExistingBooking(shipment, { id: 701 }),
      makeExistingBooking(shipment, { id: 702, equipment_id: 1, equipment_name: 'Камера Sony' }),
    ];
    renderPanel(project, shipment);

    const header = await screen.findByTestId('shipment-editor-header');
    expect(within(header).getByRole('heading')).toHaveTextContent('Добавить оборудование');
    expect(screen.getByTestId('shipment-header-project')).toHaveTextContent('Проект: Шахты');
    expect(screen.queryByTestId('shipment-status')).not.toBeInTheDocument();
    expect(screen.queryByTestId('shipment-positions-count')).not.toBeInTheDocument();
    expect(header).not.toHaveTextContent('Позиций:');
    expect(header).not.toHaveTextContent('Статус:');
    const meta = screen.getByTestId('shipment-header-meta');
    expect(meta).toHaveTextContent('Клиент:');
    expect(meta).toHaveTextContent('Черных Максим');
    expect(meta).toHaveTextContent('Отгрузка:');
    expect(meta).toHaveTextContent('Отгрузка №1');
    expect(meta).toHaveTextContent('Период отгрузки:');
    expect(meta).toHaveTextContent(/12\.02\.2026/);
    expect(screen.getByTestId('shipment-name')).toHaveTextContent('Отгрузка №1');
    await waitFor(() =>
      expect(screen.getByLabelText('Клиент')).toHaveTextContent('Черных Максим'),
    );
    expect(screen.getByLabelText('Даты отгрузки')).toBeEnabled();
    expect(screen.getByTestId('shipment-period')).toHaveTextContent(/12\.02\.2026/);
    const notesColumn = screen.getByTestId('shipment-header-notes');
    expect(within(notesColumn).getByText('Заметки')).toBeInTheDocument();
    expect(within(notesColumn).getByTestId('shipment-notes')).toHaveTextContent(
      'Добавить заметки',
    );
    expect(
      meta.compareDocumentPosition(notesColumn) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    // Inline values are text until clicked: no permanently open form fields.
    expect(within(header).queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Название отгрузки')).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Заметки' })).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText('Выберите период')).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Описание' })).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Применить даты ко всем/ }),
    ).not.toBeInTheDocument();
    expect(screen.queryByTestId('add-equipment-page-meta')).not.toBeInTheDocument();

    fireEvent.click(
      await screen.findByRole('button', { name: 'Добавить в корзину: Камера Sony' }),
    );
    expect(screen.getByTestId('add-to-project')).toBeEnabled();
  });

  it('opens name, notes, contact and period editors only on click', async () => {
    renderPanel();

    const header = await screen.findByTestId('shipment-editor-header');
    expect(within(header).queryByRole('textbox')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('shipment-name'));
    const nameInput = screen.getByLabelText('Название отгрузки');
    expect(nameInput).toHaveValue('Отгрузка №1');
    fireEvent.keyDown(nameInput, { key: 'Escape' });
    expect(screen.queryByLabelText('Название отгрузки')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('shipment-notes'));
    const notesInput = screen.getByLabelText('Заметки');
    expect(notesInput).toHaveValue('');
    fireEvent.keyDown(notesInput, { key: 'Escape' });
    expect(screen.queryByRole('textbox', { name: 'Заметки' })).not.toBeInTheDocument();

    const periodInput = await openHeaderPeriod();
    expect(periodInput.value).toContain('12.02.2026');

    fireEvent.click(screen.getByLabelText('Клиент'));
    expect(await screen.findByRole('option', { name: /Анна/ })).toBeInTheDocument();
  });

  it('saves a changed name on blur only, locks the field with a saving indicator and reverts on error', async () => {
    const project = makeProject();
    const shipment = makeShipment(project);
    const updated = { ...shipment, name: 'Камера 1' };
    const request = deferred<ShipmentWithBookings>();
    const update = vi.spyOn(shipmentsService, 'update').mockReturnValue(request.promise);
    renderPanel(project, shipment);

    fireEvent.click(await screen.findByTestId('shipment-name'));
    const input = screen.getByLabelText('Название отгрузки');
    fireEvent.change(input, { target: { value: 'Камера 1' } });
    expect(update).not.toHaveBeenCalled();
    fireEvent.blur(input);

    await waitFor(() =>
      expect(update).toHaveBeenCalledWith(10, 101, { name: 'Камера 1' }),
    );
    expect(screen.getByTestId('shipment-name-saving')).toBeInTheDocument();
    expect(input).toBeDisabled();

    request.resolve(updated);
    await waitFor(() =>
      expect(screen.queryByTestId('shipment-name-saving')).not.toBeInTheDocument(),
    );
    expect(screen.queryByLabelText('Название отгрузки')).not.toBeInTheDocument();
    expect(screen.getByTestId('shipment-name')).toHaveTextContent('Камера 1');

    // An unchanged blur sends nothing; a failed PATCH reverts the field.
    fireEvent.click(screen.getByTestId('shipment-name'));
    fireEvent.blur(screen.getByLabelText('Название отгрузки'));
    await waitFor(() =>
      expect(screen.queryByLabelText('Название отгрузки')).not.toBeInTheDocument(),
    );
    expect(update).toHaveBeenCalledTimes(1);

    update.mockRejectedValueOnce(new Error('Сервер недоступен'));
    fireEvent.click(screen.getByTestId('shipment-name'));
    const retryInput = screen.getByLabelText('Название отгрузки');
    fireEvent.change(retryInput, { target: { value: 'Камера 2' } });
    fireEvent.blur(retryInput);
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Сервер недоступен'));
    await waitFor(() =>
      expect(screen.queryByLabelText('Название отгрузки')).not.toBeInTheDocument(),
    );
    expect(screen.getByTestId('shipment-name')).toHaveTextContent('Камера 1');
    expect(update).toHaveBeenCalledTimes(2);
  });

  it('saves changed notes on blur only and reverts notes on error', async () => {
    const project = makeProject();
    const shipment = makeShipment(project);
    const update = vi
      .spyOn(shipmentsService, 'update')
      .mockResolvedValue({ ...shipment, notes: 'Забрать утром' });
    renderPanel(project, shipment);

    fireEvent.click(await screen.findByTestId('shipment-notes'));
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
    expect(screen.queryByRole('textbox', { name: 'Заметки' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('shipment-notes'));
    fireEvent.blur(screen.getByLabelText('Заметки'));
    await waitFor(() =>
      expect(screen.queryByRole('textbox', { name: 'Заметки' })).not.toBeInTheDocument(),
    );
    expect(update).toHaveBeenCalledTimes(1);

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

  it('saves a different active client immediately and skips PATCH for the same client', async () => {
    const project = makeProject();
    const shipment = makeShipment(project);
    const update = vi.spyOn(shipmentsService, 'update').mockResolvedValue({
      ...shipment,
      contact_client_id: 2,
      contact_client_name: 'Анна',
    });
    renderPanel(project, shipment);

    await waitFor(() =>
      expect(screen.getByLabelText('Клиент')).toHaveTextContent('Черных Максим'),
    );

    fireEvent.click(screen.getByLabelText('Клиент'));
    fireEvent.click(await screen.findByRole('option', { name: /Черных Максим/ }));
    expect(update).not.toHaveBeenCalled();

    fireEvent.click(screen.getByLabelText('Клиент'));
    fireEvent.click(await screen.findByRole('option', { name: /Анна/ }));
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith(10, 101, { contact_client_id: 2 }),
    );
    expect(update).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(screen.getByLabelText('Клиент')).toHaveTextContent('Анна'),
    );

    fireEvent.click(screen.getByLabelText('Клиент'));
    fireEvent.click(await screen.findByRole('option', { name: /Анна/ }));
    expect(update).toHaveBeenCalledTimes(1);
  });

  it('reverts the selected client and reports an error when the contact PATCH fails', async () => {
    const project = makeProject();
    const shipment = makeShipment(project);
    vi.spyOn(shipmentsService, 'update').mockRejectedValue(new Error('Контакт не сохранён'));
    renderPanel(project, shipment);

    await waitFor(() =>
      expect(screen.getByLabelText('Клиент')).toHaveTextContent('Черных Максим'),
    );
    fireEvent.click(screen.getByLabelText('Клиент'));
    fireEvent.click(await screen.findByRole('option', { name: /Анна/ }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Контакт не сохранён'),
    );
    await waitFor(() =>
      expect(screen.getByLabelText('Клиент')).toHaveTextContent('Черных Максим'),
    );
  });

  it('saves a changed date pair, updates default cart dates and invalidates AD-16 caches', async () => {
    const project = makeProject();
    const shipment = makeShipment(project);
    const existing = makeExistingBooking(shipment, {
      booking_status: BookingStatus.COMPLETED,
    });
    shipment.bookings = [existing];
    const newStart = new Date(2026, 5, 3, 10, 0).toISOString();
    const newEnd = new Date(2026, 5, 4, 12, 0).toISOString();
    const update = vi.spyOn(shipmentsService, 'update').mockResolvedValue({
      ...shipment,
      start_date: newStart,
      end_date: newEnd,
      bookings: [{ ...existing, start_date: newStart, end_date: newEnd }],
      date_conflicts: [],
    });
    const { queryClient } = renderPanel(project, shipment);
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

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
      expect(screen.queryByTestId('shipment-period-saving')).not.toBeInTheDocument(),
    );
    await waitFor(() =>
      expect(screen.getByTestId('shipment-period')).toHaveTextContent(/03\.06\.2026/),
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
    expect(keys).toContain(JSON.stringify(['equipment', 2, 'history']));

    const create = vi.spyOn(bookingsService, 'create').mockResolvedValue({} as Booking);
    fireEvent.click(
      await screen.findByRole('button', { name: 'Добавить в корзину: Камера Sony' }),
    );
    fireEvent.click(screen.getByTestId('add-to-project'));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create.mock.calls[0][0]).toMatchObject({
      start_date: newStart,
      end_date: newEnd,
    });
  });

  it('warns about date conflicts while keeping the new period and updating cart defaults', async () => {
    const project = makeProject();
    const shipment = makeShipment(project);
    const existing = makeExistingBooking(shipment);
    shipment.bookings = [existing];
    const newStart = new Date(2026, 5, 3, 10, 0).toISOString();
    const newEnd = new Date(2026, 5, 4, 12, 0).toISOString();
    vi.spyOn(shipmentsService, 'update').mockResolvedValue({
      ...shipment,
      start_date: newStart,
      end_date: newEnd,
      bookings: [existing],
      date_conflicts: [
        {
          booking_id: existing.id,
          equipment_id: existing.equipment_id,
          current_start_date: existing.start_date,
          current_end_date: existing.end_date,
          requested_start_date: newStart,
          requested_end_date: newEnd,
          reason: 'equipment_unavailable',
        },
      ],
    });
    const create = vi.spyOn(bookingsService, 'create').mockResolvedValue({} as Booking);
    renderPanel(project, shipment);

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
    expect(warning).toHaveTextContent('Кабель BNC');
    expect(warning).toHaveTextContent('Оборудование недоступно на выбранный период');
    await waitFor(() =>
      expect(screen.getByTestId('shipment-period')).toHaveTextContent('03.06.2026'),
    );

    fireEvent.click(
      await screen.findByRole('button', { name: 'Добавить в корзину: Камера Sony' }),
    );
    fireEvent.click(screen.getByTestId('add-to-project'));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create.mock.calls[0][0]).toMatchObject({
      start_date: newStart,
      end_date: newEnd,
    });
  });

  it('updates default cart dates after a successful period PATCH while keeping custom dates', async () => {
    const project = makeProject();
    const shipment = makeShipment(project);
    const newStart = new Date(2026, 5, 3, 10, 0).toISOString();
    const newEnd = new Date(2026, 5, 4, 12, 0).toISOString();
    const update = vi.spyOn(shipmentsService, 'update').mockResolvedValue({
      ...shipment,
      start_date: newStart,
      end_date: newEnd,
      bookings: [],
      date_conflicts: [],
    });
    const create = vi.spyOn(bookingsService, 'create').mockResolvedValue({} as Booking);
    renderPanel(project, shipment);

    fireEvent.click(
      await screen.findByRole('button', { name: 'Добавить в корзину: Камера Sony' }),
    );
    fireEvent.click(
      await screen.findByRole('button', { name: 'Добавить в корзину: Кабель BNC' }),
    );
    fireEvent.click(screen.getByLabelText('Даты отгрузки для Камера Sony'));
    const inputs = screen.getAllByPlaceholderText('Выберите период');
    const customInput = inputs[inputs.length - 1];
    fireEvent.change(customInput, {
      target: { value: '01.06.2026 10:00 - 02.06.2026 12:00' },
    });
    fireEvent.blur(customInput);

    const headerInput = await openHeaderPeriod();
    fireEvent.change(headerInput, {
      target: { value: '03.06.2026 10:00 - 04.06.2026 12:00' },
    });
    fireEvent.blur(headerInput);
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith(10, 101, {
        start_date: newStart,
        end_date: newEnd,
      }),
    );
    await waitFor(() =>
      expect(screen.queryByTestId('shipment-period-saving')).not.toBeInTheDocument(),
    );

    fireEvent.click(screen.getByTestId('add-to-project'));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
    const calls = create.mock.calls.map(([data]) => data);
    expect(calls.find((data) => data.equipment_id === 1)).toMatchObject({
      start_date: new Date(2026, 5, 1, 10, 0).toISOString(),
      end_date: new Date(2026, 5, 2, 12, 0).toISOString(),
    });
    expect(calls.find((data) => data.equipment_id === 2)).toMatchObject({
      start_date: newStart,
      end_date: newEnd,
    });
  });

  it('rolls the period field and cart defaults back to the saved period on PATCH error', async () => {
    const project = makeProject();
    const shipment = makeShipment(project);
    vi.spyOn(shipmentsService, 'update').mockRejectedValue(new Error('Нет доступа'));
    const create = vi.spyOn(bookingsService, 'create').mockResolvedValue({} as Booking);
    renderPanel(project, shipment);

    const periodInput = await openHeaderPeriod();
    const savedDisplay = periodInput.value;
    fireEvent.change(periodInput, {
      target: { value: '03.06.2026 10:00 - 04.06.2026 12:00' },
    });
    fireEvent.blur(periodInput);

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Нет доступа'));
    await waitFor(() =>
      expect(screen.getByTestId('shipment-period')).toHaveTextContent(/12\.02\.2026/),
    );
    // The failed PATCH keeps the picker open with the saved period restored.
    const restoredPicker = (await screen.findByPlaceholderText(
      'Выберите период',
    )) as HTMLInputElement;
    expect(restoredPicker.value).toBe(savedDisplay);

    fireEvent.click(
      await screen.findByRole('button', { name: 'Добавить в корзину: Камера Sony' }),
    );
    fireEvent.click(screen.getByTestId('add-to-project'));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create.mock.calls[0][0]).toMatchObject({
      start_date: shipment.start_date,
      end_date: shipment.end_date,
    });
  });

  it('does not PATCH an unchanged or invalid date pair and restores the saved period', async () => {
    const project = makeProject();
    const shipment = makeShipment(project);
    const update = vi.spyOn(shipmentsService, 'update').mockResolvedValue(shipment);
    renderPanel(project, shipment);

    const periodInput = await openHeaderPeriod();
    const savedDisplay = periodInput.value;
    expect(savedDisplay).toContain('12.02.2026');
    fireEvent.blur(periodInput);
    expect(update).not.toHaveBeenCalled();

    fireEvent.change(periodInput, {
      target: { value: '04.06.2026 12:00 - 04.06.2026 12:00' },
    });
    fireEvent.blur(periodInput);
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'Дата окончания должна быть позже даты начала',
      ),
    );
    const restored = (await screen.findByPlaceholderText('Выберите период')) as HTMLInputElement;
    expect(restored.value).toBe(savedDisplay);
    expect(update).not.toHaveBeenCalled();
  });

  it('serializes header PATCHes so a second field waits for the first to finish', async () => {
    const project = makeProject();
    const shipment = makeShipment(project);
    const first = deferred<ShipmentWithBookings>();
    const update = vi
      .spyOn(shipmentsService, 'update')
      .mockReturnValueOnce(first.promise)
      .mockResolvedValue({ ...shipment, notes: 'Заметка' });
    renderPanel(project, shipment);

    fireEvent.click(await screen.findByTestId('shipment-name'));
    const nameInput = screen.getByLabelText('Название отгрузки');
    fireEvent.change(nameInput, { target: { value: 'Камера 1' } });
    fireEvent.blur(nameInput);
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect(update).toHaveBeenNthCalledWith(1, 10, 101, { name: 'Камера 1' });

    fireEvent.click(screen.getByTestId('shipment-notes'));
    const notesInput = screen.getByLabelText('Заметки');
    fireEvent.change(notesInput, { target: { value: 'Заметка' } });
    fireEvent.blur(notesInput);
    await waitFor(() =>
      expect(screen.getByTestId('shipment-notes-saving')).toBeInTheDocument(),
    );
    expect(update).toHaveBeenCalledTimes(1);

    await act(async () => {
      first.resolve({ ...shipment, name: 'Камера 1' });
    });
    await waitFor(() => expect(update).toHaveBeenCalledTimes(2));
    expect(update).toHaveBeenNthCalledWith(2, 10, 101, { notes: 'Заметка' });
  });

  it('saves header fields with an empty cart while the add button stays disabled', async () => {
    const project = makeProject();
    const shipment = makeShipment(project);
    const update = vi
      .spyOn(shipmentsService, 'update')
      .mockResolvedValue({ ...shipment, name: 'Пустая корзина' });
    renderPanel(project, shipment);

    expect(await screen.findByTestId('add-to-project')).toBeDisabled();
    fireEvent.click(screen.getByTestId('shipment-name'));
    const nameInput = screen.getByLabelText('Название отгрузки');
    fireEvent.change(nameInput, { target: { value: 'Пустая корзина' } });
    fireEvent.blur(nameInput);
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith(10, 101, { name: 'Пустая корзина' }),
    );
    expect(screen.getByTestId('add-to-project')).toBeDisabled();
  });

  it('disables the add button while the period PATCH is in flight', async () => {
    const project = makeProject();
    const shipment = makeShipment(project);
    const request = deferred<ShipmentWithBookings>();
    const update = vi.spyOn(shipmentsService, 'update').mockReturnValue(request.promise);
    renderPanel(project, shipment);

    fireEvent.click(
      await screen.findByRole('button', { name: 'Добавить в корзину: Камера Sony' }),
    );
    expect(screen.getByTestId('add-to-project')).toBeEnabled();

    const periodInput = await openHeaderPeriod();
    fireEvent.change(periodInput, {
      target: { value: '03.06.2026 10:00 - 04.06.2026 12:00' },
    });
    fireEvent.blur(periodInput);
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId('add-to-project')).toBeDisabled();

    request.resolve({
      ...shipment,
      start_date: new Date(2026, 5, 3, 10, 0).toISOString(),
      end_date: new Date(2026, 5, 4, 12, 0).toISOString(),
      bookings: [],
      date_conflicts: [],
    });
    await waitFor(() => expect(screen.getByTestId('add-to-project')).toBeEnabled());
  });

  it.each([ShipmentStatus.COMPLETED, ShipmentStatus.CANCELLED])(
    'locks dates and adding in %s while name, contact and notes still save',
    async (status) => {
      const project = makeProject();
      const shipment = makeShipment(project);
      shipment.status = status;
      const update = vi
        .spyOn(shipmentsService, 'update')
        .mockImplementation(async (_projectId, _shipmentId, payload) => ({
          ...shipment,
          ...payload,
          contact_client_name: payload.contact_client_id
            ? 'Анна'
            : shipment.contact_client_name,
        }));
      renderPanel(project, shipment);

      const periodInput = await screen.findByLabelText('Даты отгрузки');
      expect(periodInput).toBeDisabled();
      expect(screen.getByTestId('shipment-period-locked')).toBeInTheDocument();

      fireEvent.click(
        await screen.findByRole('button', { name: 'Добавить в корзину: Камера Sony' }),
      );
      expect(toast.warning).toHaveBeenCalledWith(
        'Отгрузка недоступна для добавления позиций',
      );
      expect(
        within(screen.getByTestId('add-equipment-cart')).queryByTestId('cart-item-1'),
      ).not.toBeInTheDocument();
      expect(screen.getByTestId('add-to-project')).toBeDisabled();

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
    },
  );

  it('does not treat fast keystrokes and Enter in header fields as a barcode scan', async () => {
    const lookup = vi.spyOn(equipmentService, 'getByBarcode');
    renderPanel();

    fireEvent.click(await screen.findByTestId('shipment-notes'));
    const notes = screen.getByLabelText('Заметки');
    for (const key of '00000000101') {
      fireEvent.keyDown(notes, { key });
    }
    fireEvent.keyDown(notes, { key: 'Enter' });

    expect(lookup).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('prefills notes from the existing shipment', async () => {
    const project = makeProject();
    const shipment = { ...makeShipment(project), notes: 'Забрать утром' };
    renderPanel(project, shipment);

    const notes = await screen.findByTestId('shipment-notes');
    expect(notes).toHaveTextContent('Забрать утром');
    fireEvent.click(notes);
    expect(screen.getByLabelText('Заметки')).toHaveValue('Забрать утром');
  });

  it('disables the add button while any header PATCH is in flight', async () => {
    const project = makeProject();
    const shipment = makeShipment(project);
    const request = deferred<ShipmentWithBookings>();
    const update = vi.spyOn(shipmentsService, 'update').mockReturnValue(request.promise);
    renderPanel(project, shipment);

    fireEvent.click(
      await screen.findByRole('button', { name: 'Добавить в корзину: Камера Sony' }),
    );
    expect(screen.getByTestId('add-to-project')).toBeEnabled();

    fireEvent.click(screen.getByTestId('shipment-name'));
    const nameInput = screen.getByLabelText('Название отгрузки');
    fireEvent.change(nameInput, { target: { value: 'Камера 1' } });
    fireEvent.blur(nameInput);
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith(10, 101, { name: 'Камера 1' }),
    );
    expect(screen.getByTestId('add-to-project')).toBeDisabled();

    request.resolve({ ...shipment, name: 'Камера 1' });
    await waitFor(() => expect(screen.getByTestId('add-to-project')).toBeEnabled());
  });

  it('keeps the add button disabled when the shipment has no saved period', async () => {
    const project = makeProject();
    const shipment = {
      ...makeShipment(project),
      start_date: null,
      end_date: null
    } as unknown as ShipmentWithBookings;
    renderPanel(project, shipment);

    fireEvent.click(
      await screen.findByRole('button', { name: 'Добавить в корзину: Камера Sony' }),
    );
    expect(screen.getByTestId('add-to-project')).toBeDisabled();
  });

  it('syncs refreshed server positions and header fields from the parent prop', async () => {
    const project = makeProject();
    const shipment = {
      ...makeShipment(project),
      status: ShipmentStatus.ACTIVE,
      notes: 'Старые заметки'
    };
    const update = vi.spyOn(bookingsService, 'update').mockResolvedValue({} as Booking);
    vi.spyOn(bookingsService, 'create').mockResolvedValue({} as Booking);
    const view = renderPanel(project, shipment);

    fireEvent.click(await screen.findByTestId('shipment-name'));
    const nameInput = screen.getByLabelText('Название отгрузки');
    fireEvent.change(nameInput, { target: { value: 'Мой черновик' } });

    fireEvent.click(
      await screen.findByRole('button', { name: 'Добавить в корзину: Кабель BNC' }),
    );

    const newStart = new Date(2026, 5, 3, 10, 0).toISOString();
    const newEnd = new Date(2026, 5, 4, 12, 0).toISOString();
    const refreshedBooking = makeExistingBooking(shipment, {
      id: 901,
      equipment_id: 2,
      equipment_name: 'Кабель BNC',
      quantity: 1,
      start_date: newStart,
      end_date: newEnd
    });
    view.rerenderWithShipment({
      ...shipment,
      name: 'Серверное имя',
      notes: 'Новые заметки',
      contact_client_id: 2,
      contact_client_name: 'Анна',
      start_date: newStart,
      end_date: newEnd,
      bookings: [refreshedBooking]
    });

    expect(screen.queryByTestId('shipment-positions-count')).not.toBeInTheDocument();
    expect(screen.queryByTestId('shipment-status')).not.toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByTestId('shipment-notes')).toHaveTextContent('Новые заметки'),
    );
    expect(screen.getByLabelText('Клиент')).toHaveTextContent('Анна');
    // An actively edited draft is not overwritten by the refreshed server value.
    expect(screen.getByLabelText('Название отгрузки')).toHaveValue('Мой черновик');

    fireEvent.click(screen.getByTestId('add-to-project'));
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith(901, {
        quantity: 2,
        project_id: 10,
        shipment_id: 101
      }),
    );
  });

  it('locks adding when a refreshed shipment prop becomes COMPLETED', async () => {
    const project = makeProject();
    const shipment = { ...makeShipment(project), status: ShipmentStatus.ACTIVE };
    const view = renderPanel(project, shipment);

    fireEvent.click(
      await screen.findByRole('button', { name: 'Добавить в корзину: Камера Sony' }),
    );
    expect(screen.getByTestId('add-to-project')).toBeEnabled();

    view.rerenderWithShipment({ ...shipment, status: ShipmentStatus.COMPLETED });
    await waitFor(() =>
      expect(screen.getByTestId('add-to-project')).toBeDisabled(),
    );
    expect(screen.queryByTestId('shipment-status')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Даты отгрузки')).toBeDisabled();
    expect(screen.getByTestId('shipment-period-locked')).toBeInTheDocument();
  });

  it('rejects an empty inline name on blur without PATCH and restores the saved value', async () => {
    const project = makeProject();
    const shipment = makeShipment(project);
    const update = vi.spyOn(shipmentsService, 'update');
    renderPanel(project, shipment);

    fireEvent.click(await screen.findByTestId('shipment-name'));
    const nameInput = screen.getByLabelText('Название отгрузки');
    fireEvent.change(nameInput, { target: { value: '   ' } });
    fireEvent.blur(nameInput);

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Введите название отгрузки'),
    );
    expect(screen.queryByLabelText('Название отгрузки')).not.toBeInTheDocument();
    expect(screen.getByTestId('shipment-name')).toHaveTextContent('Отгрузка №1');
    expect(update).not.toHaveBeenCalled();
  });

  it('clears existing notes through the inline editor and sends an empty notes PATCH', async () => {
    const project = makeProject();
    const shipment = { ...makeShipment(project), notes: 'Забрать утром' };
    const update = vi
      .spyOn(shipmentsService, 'update')
      .mockResolvedValue({ ...shipment, notes: '' });
    renderPanel(project, shipment);

    fireEvent.click(await screen.findByTestId('shipment-notes'));
    const notes = screen.getByLabelText('Заметки');
    fireEvent.change(notes, { target: { value: '' } });
    fireEvent.blur(notes);

    await waitFor(() =>
      expect(update).toHaveBeenCalledWith(10, 101, { notes: '' }),
    );
    await waitFor(() =>
      expect(screen.getByTestId('shipment-notes')).toHaveTextContent('Добавить заметки'),
    );
  });

  it('filters clients in the inline contact combobox', async () => {
    renderPanel();
    await waitFor(() =>
      expect(screen.getByLabelText('Клиент')).toHaveTextContent('Черных Максим'),
    );

    fireEvent.click(screen.getByLabelText('Клиент'));
    const search = await screen.findByPlaceholderText('Поиск клиента...');
    fireEvent.change(search, { target: { value: 'Анн' } });

    expect(await screen.findByRole('option', { name: /Анна/ })).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.queryByRole('option', { name: /Черных/ })).not.toBeInTheDocument(),
    );
  });
});
