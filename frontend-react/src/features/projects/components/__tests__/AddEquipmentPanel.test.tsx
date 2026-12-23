import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { toast } from 'sonner';

import { AddEquipmentPanel } from '../AddEquipmentPanel';
import { categoriesService } from '../../../../services/categories';
import { equipmentService } from '../../../../services/equipment';
import { Booking, BookingStatus, PaymentStatus, bookingsService } from '../../../../services/bookings';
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
    status: ShipmentStatus.DRAFT,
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

  const utils = render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <AddEquipmentPanel project={project} shipment={shipment} onDone={onDone} />
      </MemoryRouter>
    </QueryClientProvider>,
  );

  return { ...utils, onDone };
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
    fireEvent.click(dock.getByRole('button', { name: /Добавить в проект/ }));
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

    fireEvent.click(dock.getByRole('button', { name: /Добавить в проект/ }));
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
      status: ShipmentStatus.DRAFT,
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

    renderPanel();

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
