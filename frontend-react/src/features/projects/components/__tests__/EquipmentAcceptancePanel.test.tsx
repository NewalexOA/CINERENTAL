import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { AxiosError } from 'axios';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { toast } from 'sonner';

import { EquipmentAcceptancePanel } from '../EquipmentAcceptancePanel';
import { ApiError } from '../../../../lib/axios';
import { queryKeys } from '../../../../lib/queryKeys';
import { Booking, BookingStatus, PaymentStatus } from '../../../../services/bookings';
import { shipmentsService } from '../../../../services/shipments';
import { Project, ProjectStatus, ShipmentStatus } from '../../../../types/project';
import type { ShipmentBooking, ShipmentWithBookings } from '../../../../types/shipment';
import {
  draftKey,
  legacyProjectDraftKey,
  type AcceptanceDraft,
} from '../../utils/acceptanceDraft';

const SHIPMENT_ID = 101;
const OTHER_SHIPMENT_ID = 102;

const todayMock = vi.hoisted(() => ({ value: new Date(2026, 4, 17, 12, 0, 0) }));
vi.mock('../../utils/positionStatus', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../utils/positionStatus')>();
  return { ...actual, moscowToday: () => todayMock.value };
});

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
  },
}));

// The global HID hook: capture the handler the panel registers and drive it
// from tests exactly like a scanner would.
const scannerMock = vi.hoisted(() => ({
  start: vi.fn(),
  stop: vi.fn(),
  state: {
    onScan: null as ((barcode: string) => void | Promise<void>) | null,
    isActive: true,
  },
}));

vi.mock('../../../../hooks/useBarcodeScanner', () => ({
  useBarcodeScanner: (options: { onScan: (barcode: string) => void | Promise<void> }) => {
    scannerMock.state.onScan = options.onScan;
    return {
      isActive: scannerMock.state.isActive,
      start: scannerMock.start,
      stop: scannerMock.stop,
    };
  },
}));

const equipmentApiMock = vi.hoisted(() => ({ getByBarcode: vi.fn() }));

vi.mock('../../../../features/scanner/api/equipmentApi', () => ({
  equipmentApi: equipmentApiMock,
}));

const equipmentServiceMock = vi.hoisted(() => ({ getById: vi.fn() }));

vi.mock('../../../../services/equipment', () => ({
  equipmentService: equipmentServiceMock,
}));

const feedbackMock = vi.hoisted(() => ({ triggerFeedback: vi.fn() }));

vi.mock('../../../../features/scanner/hooks/useScanFeedback', () => ({
  useScanFeedback: () => ({
    triggerFeedback: feedbackMock.triggerFeedback,
    setSoundEnabled: vi.fn(),
    soundEnabled: false,
    feedbackClass: null,
  }),
}));

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}

// The panel switches to the narrow layout below 1 280 px. jsdom has no real
// media queries, so the tests own the matchMedia object: the panel registers a
// `change` listener, and `setWideLayout` fires it like a resize would.
const layoutMock = vi.hoisted(() => ({
  wide: true,
  listeners: new Set<(event: MediaQueryListEvent) => void>(),
}));

function installMatchMedia() {
  window.matchMedia = ((media: string) => ({
    get matches() {
      return layoutMock.wide;
    },
    media,
    onchange: null,
    addEventListener: (type: string, listener: (event: MediaQueryListEvent) => void) => {
      if (type === 'change') layoutMock.listeners.add(listener);
    },
    removeEventListener: (type: string, listener: (event: MediaQueryListEvent) => void) => {
      if (type === 'change') layoutMock.listeners.delete(listener);
    },
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

/** Cross the 1280 px breakpoint exactly as the media listener would. */
function setWideLayout(wide: boolean) {
  layoutMock.wide = wide;
  act(() => {
    layoutMock.listeners.forEach((listener) =>
      listener({ matches: wide } as MediaQueryListEvent),
    );
  });
}

function makeBooking(overrides: Partial<Booking> & Pick<Booking, 'id'>): Booking {
  return {
    project_id: 10,
    shipment_id: 101,
    client_id: 1,
    equipment_id: overrides.id * 100,
    start_date: '2026-05-10T09:00:00Z',
    end_date: '2026-05-20T09:00:00Z',
    actual_return_date: null,
    quantity: 1,
    total_amount: 1000,
    booking_status: BookingStatus.ACTIVE,
    payment_status: PaymentStatus.PENDING,
    created_at: '2026-05-01T09:00:00Z',
    updated_at: '2026-05-01T09:00:00Z',
    equipment_name: `Оборудование ${overrides.id}`,
    client_name: 'Клиент',
    barcode: `BC-${overrides.id}`,
    category_name: 'Камеры',
    ...overrides,
  };
}

function makeProject(overrides: Partial<Project> = {}): Project {
  return {
    id: 10,
    name: 'Проект',
    client_id: 1,
    start_date: '2026-05-10T09:00:00Z',
    // Moscow day of this instant is 17.05.2026 in every viewer timezone.
    end_date: '2026-05-17T12:00:00Z',
    status: ProjectStatus.ACTIVE,
    bookings: [],
    ...overrides,
  };
}

function makeShipment(
  project: Project,
  id = SHIPMENT_ID,
  status?: ShipmentStatus,
): ShipmentWithBookings {
  return {
    id,
    project_id: project.id,
    number: id === SHIPMENT_ID ? 1 : 2,
    name: id === SHIPMENT_ID ? 'Отгрузка №1' : 'Отгрузка №2',
    contact_client_id: project.client_id,
    contact_client_name: project.client_name ?? '',
    start_date: project.start_date ?? '2026-05-10T09:00:00Z',
    end_date: project.end_date ?? '2026-05-17T12:00:00Z',
    status: status ?? (project.status as unknown as ShipmentStatus),
    bookings: (project.bookings ?? []).filter(
      (booking) => booking.shipment_id == null || booking.shipment_id === id,
    ) as unknown as ShipmentBooking[],
  };
}

function renderPanel(
  project: Project,
  shipmentId = SHIPMENT_ID,
  shipmentOverride?: ShipmentWithBookings,
) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
  const onDone = vi.fn();
  const onCancel = vi.fn();
  const shipment = shipmentOverride ?? makeShipment(project, shipmentId);

  const renderTree = (nextProject: Project) => (
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <EquipmentAcceptancePanel
          project={nextProject}
          shipment={shipmentOverride ?? makeShipment(nextProject, shipmentId)}
          onDone={onDone}
          onCancel={onCancel}
        />
      </MemoryRouter>
    </QueryClientProvider>
  );

  const utils = render(renderTree(project));

  return {
    ...utils,
    queryClient,
    invalidateSpy,
    shipment,
    onDone,
    onCancel,
    rerenderWith: (nextProject: Project) => utils.rerender(renderTree(nextProject)),
  };
}

/** The panel is rendered inline, so there is nothing to open first. */
const openPanel = () => screen.findByTestId('acceptance-list');

function seedDraft(
  shipmentId: number,
  overrides: Partial<AcceptanceDraft> = {},
): AcceptanceDraft {
  const draft: AcceptanceDraft = {
    acceptance_date: '2026-05-16',
    accepted_ids: [],
    reverted_ids: [],
    updated_at: new Date().toISOString(),
    ...overrides,
  };
  localStorage.setItem(draftKey(shipmentId), JSON.stringify(draft));
  return draft;
}

function storedDraft(shipmentId = SHIPMENT_ID): AcceptanceDraft | null {
  const raw = localStorage.getItem(draftKey(shipmentId));
  return raw ? (JSON.parse(raw) as AcceptanceDraft) : null;
}

const row = (bookingId: number) => screen.getByTestId(`acceptance-row-${bookingId}`);
const acceptButton = (bookingId: number) =>
  within(row(bookingId)).getByRole('button', { name: /^Принять:/ });
const clearMarkButton = (bookingId: number) =>
  within(row(bookingId)).getByRole('button', { name: /^Отменить отметку/ });
const revertButton = (bookingId: number) =>
  within(row(bookingId)).getByRole('button', { name: /^Откатить:/ });
const searchInput = () =>
  screen.getByLabelText('Сканирование и поиск позиций: Enter отмечает найденную позицию');
/** The only button that writes to the database, in either layout. */
const submitButton = () => screen.getByTestId('acceptance-submit');
/** The tooltip trigger wraps the button so the forecast opens while disabled. */
const submitTrigger = () => submitButton().parentElement as HTMLElement;
const acceptedCountCell = () => screen.getByTestId('acceptance-accepted-count');
const revertedCountCell = () => screen.getByTestId('acceptance-reverted-count');

/** Radix opens the tooltip on keyboard focus, which jsdom can dispatch. */
async function expectTooltip(trigger: HTMLElement, text: string | RegExp) {
  fireEvent.focus(trigger);
  const tooltip = await screen.findByRole('tooltip');
  expect(tooltip).toHaveTextContent(text);
  fireEvent.blur(trigger);
  return tooltip;
}

/** The badge itself is not focusable; its tooltip trigger is the wrapper span. */
const scanBadgeTrigger = () =>
  screen.getByTestId('acceptance-scan-badge').closest('[tabindex="0"]') as HTMLElement;

/** Enter in the search input — the first of the two scan entrances. */
const scan = (barcode: string) => {
  const input = searchInput();
  fireEvent.change(input, { target: { value: barcode } });
  fireEvent.keyDown(input, { key: 'Enter' });
};

/** The global HID hook — the second entrance, active while the panel is idle. */
const globalScan = async (barcode: string) => {
  const onScan = scannerMock.state.onScan;
  if (!onScan) throw new Error('the global scanner handler is not registered');
  await act(async () => {
    await onScan(barcode);
  });
};

/** A promise the test resolves by hand, to hold a lookup in flight. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** A promise that stays pending for the whole test. */
function never<T>(): Promise<T> {
  return new Promise<T>(() => {
    /* never settles */
  });
}

const foreignEquipment = {
  id: 99,
  name: 'Чужая камера',
  barcode: 'FOREIGN-1',
  serial_number: 'SN-99',
  category_id: 5,
  category_name: 'Камеры',
  status: 'RENTED',
  replacement_cost: 1000,
  description: 'Верхняя ручка (2x); площадка; кабели',
};

const notFoundError = () =>
  new ApiError('Штрих-код не найден', 404, new AxiosError('Not Found'));

beforeAll(() => {
  globalThis.ResizeObserver = ResizeObserverStub as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView = () => {};
  installMatchMedia();
});

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  todayMock.value = new Date(2026, 4, 17, 12, 0, 0);
  scannerMock.state.onScan = null;
  scannerMock.state.isActive = true;
  layoutMock.wide = true;
  layoutMock.listeners.clear();
  // Default lookup: the barcode exists nowhere unless a test says otherwise.
  equipmentApiMock.getByBarcode.mockRejectedValue(notFoundError());
  // Default equipment card: the description is what the preview shows.
  equipmentServiceMock.getById.mockImplementation((id: number) =>
    Promise.resolve({
      id,
      name: `Оборудование ${id}`,
      description: `Состав оборудования ${id}`,
    }),
  );
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('EquipmentAcceptancePanel', () => {
  it('renders the panel for BOOKED, ACTIVE, OVERDUE and COMPLETED shipments and refuses CANCELLED', async () => {
    for (const status of [
      ShipmentStatus.BOOKED,
      ShipmentStatus.ACTIVE,
      ShipmentStatus.OVERDUE,
      ShipmentStatus.COMPLETED,
    ]) {
      const project = makeProject();
      const shipment = makeShipment(project, SHIPMENT_ID, status);
      const { unmount } = renderPanel(project, SHIPMENT_ID, shipment);
      await openPanel();
      expect(screen.getByTestId('acceptance-list')).toBeInTheDocument();
      unmount();
    }

    const project = makeProject();
    renderPanel(
      project,
      SHIPMENT_ID,
      makeShipment(project, SHIPMENT_ID, ShipmentStatus.CANCELLED),
    );
    expect(screen.queryByTestId('acceptance-list')).not.toBeInTheDocument();
    expect(screen.getByText('Приёмка недоступна для этой отгрузки')).toBeInTheDocument();
  });

  it('uses the selected shipment status and positions instead of project fields', async () => {
    const project = makeProject({
      status: ProjectStatus.CANCELLED,
      bookings: [makeBooking({ id: 1, equipment_name: 'Позиция проекта' })],
    });
    const shipment: ShipmentWithBookings = {
      id: SHIPMENT_ID,
      project_id: project.id,
      number: 1,
      name: 'Отгрузка №1',
      contact_client_id: project.client_id,
      contact_client_name: 'Черных Максим',
      start_date: '2026-05-10T09:00:00Z',
      end_date: '2026-05-17T12:00:00Z',
      status: ShipmentStatus.ACTIVE,
      bookings: [
        {
          ...makeBooking({ id: 2, equipment_name: 'Позиция отгрузки' }),
          shipment_id: SHIPMENT_ID,
        } as unknown as ShipmentBooking,
      ],
    };

    renderPanel(project, SHIPMENT_ID, shipment);
    await openPanel();

    expect(row(2)).toBeInTheDocument();
    expect(screen.getByText('Позиция отгрузки')).toBeInTheDocument();
    expect(screen.queryByText('Позиция проекта')).not.toBeInTheDocument();
  });

  it('migrates the legacy project draft once on opening shipment number 1', async () => {
    const project = makeProject({
      bookings: [makeBooking({ id: 1 }), makeBooking({ id: 2 })],
    });
    const legacyKey = legacyProjectDraftKey(project.id);
    const updatedAt = new Date().toISOString();
    localStorage.setItem(
      legacyKey,
      JSON.stringify({
        acceptance_date: '2026-05-16',
        accepted_ids: [1, 999],
        accepted_booking_dates: { 1: '2026-05-15', 999: '2026-05-16' },
        reverted_ids: [],
        updated_at: updatedAt,
      }),
    );

    renderPanel(project);
    await openPanel();

    expect(localStorage.getItem(legacyKey)).toBeNull();
    expect(storedDraft(SHIPMENT_ID)).toEqual({
      acceptance_date: '2026-05-16',
      accepted_ids: [1],
      accepted_booking_dates: { 1: '2026-05-15' },
      reverted_ids: [],
      updated_at: updatedAt,
    });
    expect(clearMarkButton(1)).toHaveTextContent('Будет принято');
  });

  it('does not migrate the legacy draft while the shipment is unavailable', async () => {
    const project = makeProject({
      status: ProjectStatus.DRAFT,
      bookings: [makeBooking({ id: 1 })],
    });
    const legacyKey = legacyProjectDraftKey(project.id);
    const raw = JSON.stringify({
      acceptance_date: '2026-05-16',
      accepted_ids: [1],
      reverted_ids: [],
      updated_at: new Date().toISOString(),
    });
    localStorage.setItem(legacyKey, raw);

    renderPanel(project);
    await screen.findByText('Приёмка недоступна для этой отгрузки');

    expect(localStorage.getItem(legacyKey)).toBe(raw);
    expect(localStorage.getItem(draftKey(SHIPMENT_ID))).toBeNull();
  });

  it('does not touch the legacy project draft when opening another shipment', async () => {
    const project = makeProject({ bookings: [makeBooking({ id: 1 })] });
    const legacyKey = legacyProjectDraftKey(project.id);
    const raw = JSON.stringify({
      acceptance_date: '2026-05-16',
      accepted_ids: [1],
      reverted_ids: [],
      updated_at: '2026-05-16T09:00:00.000Z',
    });
    localStorage.setItem(legacyKey, raw);

    renderPanel(project, OTHER_SHIPMENT_ID);
    await openPanel();

    expect(localStorage.getItem(legacyKey)).toBe(raw);
    expect(localStorage.getItem(draftKey(OTHER_SHIPMENT_ID))).toBeNull();
  });

  it('starts the session from the project end date without an entry date dialog', async () => {
    renderPanel(makeProject());
    await openPanel();

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByTestId('acceptance-date-chip')).toHaveTextContent('17.05.2026');
  });

  it('lists all bookings including accepted and cancelled ones; cancelled rows have no toggle', async () => {
    const project = makeProject({
      bookings: [
        makeBooking({ id: 1, equipment_name: 'Камера Sony' }),
        makeBooking({
          id: 2,
          equipment_name: 'Штатив',
          actual_return_date: '2026-05-15T00:00:00Z',
          booking_status: BookingStatus.COMPLETED,
        }),
        makeBooking({
          id: 3,
          equipment_name: 'Свет',
          booking_status: BookingStatus.CANCELLED,
        }),
      ],
    });
    renderPanel(project);
    await openPanel();

    expect(row(1)).toBeInTheDocument();
    expect(row(2)).toBeInTheDocument();
    expect(row(3)).toBeInTheDocument();

    expect(acceptButton(1)).toBeInTheDocument();
    expect(revertButton(2)).toBeInTheDocument();
    expect(within(row(3)).queryByRole('button')).not.toBeInTheDocument();

    expect(within(row(2)).getByText('Возвращено, 15.05.2026')).toBeInTheDocument();
    expect(within(row(3)).getByText('Отменено')).toBeInTheDocument();
  });

  it('renders positions in a table with the acceptance columns', async () => {
    const project = makeProject({
      bookings: [
        makeBooking({
          id: 1,
          barcode: 'BC-1',
          serial_number: 'SN-1',
          category_name: 'Камеры',
          quantity: 3,
        }),
      ],
    });
    renderPanel(project);
    await openPanel();

    for (const header of ['Позиция', 'Состояние', 'Действие']) {
      expect(screen.getByRole('columnheader', { name: header })).toBeInTheDocument();
    }
    expect(
      screen.queryByRole('columnheader', { name: 'В этой сессии' }),
    ).not.toBeInTheDocument();
    expect(screen.queryByTestId('acceptance-session-1')).not.toBeInTheDocument();

    expect(within(row(1)).getByText('Оборудование 1')).toBeInTheDocument();
    expect(within(row(1)).getByText('BC-1')).toBeInTheDocument();
    expect(within(row(1)).getByText('S/N SN-1')).toBeInTheDocument();
    expect(within(row(1)).getByText('Камеры')).toBeInTheDocument();
    expect(within(row(1)).getByText('3 шт.')).toBeInTheDocument();
    expect(within(row(1)).getByText('В аренде')).toBeInTheDocument();
    // The action button is the only place that reports the session state.
    expect(acceptButton(1)).toHaveTextContent('Принять');
  });

  it('starts on today even when the project end date cannot be read', async () => {
    renderPanel(makeProject({
      end_date: 'not-a-date',
      bookings: [makeBooking({ id: 1 })],
    }));
    await openPanel();

    // The session date no longer depends on the project end date: today is
    // always a valid acceptance day, so the rows stay actionable.
    expect(screen.getByTestId('acceptance-date-chip')).toHaveTextContent('17.05.2026');
    expect(acceptButton(1)).toBeEnabled();
    // With no marks there is still nothing to submit.
    expect(submitButton()).toBeDisabled();
  });

  it('marks an active row as accepted and submits accepted_booking_ids', async () => {
    const project = makeProject({
      bookings: [makeBooking({ id: 1, equipment_name: 'Камера Sony' })],
    });
    const applySpy = vi
      .spyOn(shipmentsService, 'applyAcceptance')
      .mockResolvedValue(makeShipment(project));
    const { invalidateSpy, onDone } = renderPanel(project);
    await openPanel();

    const markButton = acceptButton(1);
    expect(markButton).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(markButton);

    expect(clearMarkButton(1)).toHaveAttribute('aria-pressed', 'true');
    expect(row(1)).toHaveClass('bg-success-subtle/50');
    expect(within(row(1)).getByText('Будет принято')).toBeInTheDocument();
    expect(acceptedCountCell()).toHaveTextContent(/К приёмке\s*1$/);

    fireEvent.click(submitButton());

    await waitFor(() =>
      expect(applySpy).toHaveBeenCalledWith(project.id, SHIPMENT_ID, {
        acceptance_date: '2026-05-17',
        accepted_booking_ids: [1],
        reverted_booking_ids: [],
      }),
    );
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    const expectedKeys: unknown[] = [
      queryKeys.project.detail(project.id),
      queryKeys.projects.all(),
      queryKeys.shipments.list(project.id),
      queryKeys.shipment.detail(project.id, SHIPMENT_ID),
      queryKeys.shipment.bookings(project.id, SHIPMENT_ID),
      queryKeys.bookings.all(),
      queryKeys.equipment.history(100),
      queryKeys.equipment.detail(100),
    ];
    for (const queryKey of expectedKeys) {
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey });
    }
    expect(toast.success).toHaveBeenCalled();
  });

  it('invalidates equipment caches for cascade-affected positions from the response', async () => {
    const project = makeProject({
      bookings: [makeBooking({ id: 1, equipment_name: 'Камера Sony' })],
    });
    const shipment = makeShipment(project);
    const cascadeAffected = makeBooking({
      id: 2,
      equipment_id: 200,
      booking_status: BookingStatus.COMPLETED,
      actual_return_date: '2026-05-17T00:00:00Z',
    });
    const updated = {
      ...shipment,
      bookings: [
        ...(shipment.bookings ?? []),
        cascadeAffected as unknown as ShipmentBooking,
      ],
    };
    const applySpy = vi
      .spyOn(shipmentsService, 'applyAcceptance')
      .mockResolvedValue(updated);
    const { invalidateSpy } = renderPanel(project);
    await openPanel();

    fireEvent.click(acceptButton(1));
    fireEvent.click(submitButton());

    await waitFor(() => expect(applySpy).toHaveBeenCalled());
    for (const queryKey of [
      queryKeys.shipments.list(project.id),
      queryKeys.equipment.history(100),
      queryKeys.equipment.detail(100),
      queryKeys.equipment.history(200),
      queryKeys.equipment.detail(200),
    ]) {
      await waitFor(() =>
        expect(invalidateSpy).toHaveBeenCalledWith({ queryKey }),
      );
    }
  });

  it('names the action by database state and shows the session mark in the button', async () => {
    const project = makeProject({
      bookings: [
        makeBooking({ id: 1, equipment_name: 'Камера Sony' }),
        makeBooking({
          id: 2,
          equipment_name: 'Штатив',
          actual_return_date: '2026-05-15T00:00:00Z',
          booking_status: BookingStatus.COMPLETED,
        }),
      ],
    });
    renderPanel(project);
    await openPanel();

    expect(acceptButton(1)).toHaveTextContent('Принять');
    expect(acceptButton(1)).toHaveAttribute('aria-label', 'Принять: Камера Sony');
    expect(revertButton(2)).toHaveTextContent('Откатить');
    expect(revertButton(2)).toHaveAttribute('aria-label', 'Откатить: Штатив');

    fireEvent.click(acceptButton(1));
    expect(clearMarkButton(1)).toHaveTextContent('Будет принято');
    expect(clearMarkButton(1)).toHaveAttribute(
      'aria-label',
      'Отменить отметку о приёмке: Камера Sony',
    );
    expect(clearMarkButton(1)).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(revertButton(2));
    expect(clearMarkButton(2)).toHaveTextContent('На откате');
    expect(clearMarkButton(2)).toHaveAttribute(
      'aria-label',
      'Отменить отметку об откате: Штатив',
    );
    expect(clearMarkButton(2)).toHaveAttribute('aria-pressed', 'true');
  });

  it('swaps the session label for «Отменить» on hover and restores it on leave', async () => {
    const project = makeProject({
      bookings: [makeBooking({ id: 1, equipment_name: 'Камера Sony' })],
    });
    renderPanel(project);
    await openPanel();

    fireEvent.click(acceptButton(1));
    const button = clearMarkButton(1);
    expect(button).toHaveTextContent('Будет принято');

    fireEvent.mouseEnter(button);
    expect(button).toHaveTextContent('Отменить');
    expect(button).not.toHaveTextContent('Будет принято');

    fireEvent.mouseLeave(button);
    expect(button).toHaveTextContent('Будет принято');
  });

  it('also reveals «Отменить» from the CSS focus-visible contract', async () => {
    const project = makeProject({
      bookings: [makeBooking({ id: 1, equipment_name: 'Камера Sony' })],
    });
    renderPanel(project);
    await openPanel();

    fireEvent.click(acceptButton(1));
    const button = clearMarkButton(1);
    const resting = within(button).getByText('Будет принято');
    const cancel = within(button).getByText('Отменить');

    expect(resting).toHaveClass('group-focus-visible:hidden');
    expect(resting).toHaveClass('group-hover:hidden');
    expect(cancel).toHaveClass('group-focus-visible:inline');
    expect(cancel).toHaveClass('group-hover:inline');
  });

  it('marks an accepted row for revert and submits reverted_booking_ids', async () => {
    const project = makeProject({
      bookings: [
        makeBooking({
          id: 2,
          equipment_name: 'Штатив',
          actual_return_date: '2026-05-15T00:00:00Z',
          booking_status: BookingStatus.COMPLETED,
        }),
      ],
    });
    const applySpy = vi
      .spyOn(shipmentsService, 'applyAcceptance')
      .mockResolvedValue(makeShipment(project));
    renderPanel(project);
    await openPanel();

    fireEvent.click(revertButton(2));

    expect(clearMarkButton(2)).toBeInTheDocument();
    expect(row(2)).not.toHaveClass('bg-success-subtle/50');
    expect(within(row(2)).getByText('На откате')).toBeInTheDocument();
    expect(revertedCountCell()).toHaveTextContent(
      /К откату приёмки\s*1$/
    );

    fireEvent.click(submitButton());

    await waitFor(() =>
      expect(applySpy).toHaveBeenCalledWith(project.id, SHIPMENT_ID, {
        acceptance_date: '2026-05-17',
        accepted_booking_ids: [],
        reverted_booking_ids: [2],
      }),
    );
  });

  it('disables the submit button when nothing is marked and never calls the service', async () => {
    const project = makeProject({ bookings: [makeBooking({ id: 1 })] });
    const applySpy = vi
      .spyOn(shipmentsService, 'applyAcceptance')
      .mockResolvedValue(makeShipment(project));
    renderPanel(project);
    await openPanel();

    const submit = submitButton();
    expect(submit).toBeDisabled();
    expect(submit).toHaveTextContent('Подтвердить приёмку · 0');

    fireEvent.click(submit);

    expect(applySpy).not.toHaveBeenCalled();
    expect(screen.getByTestId('acceptance-list')).toBeInTheDocument();
  });

  it('offers no toggle for PENDING or CONFIRMED rows', async () => {
    const project = makeProject({
      bookings: [
        makeBooking({ id: 1, booking_status: BookingStatus.PENDING }),
        makeBooking({ id: 2, booking_status: BookingStatus.CONFIRMED }),
      ],
    });
    renderPanel(project);
    await openPanel();

    expect(within(row(1)).queryByRole('button')).not.toBeInTheDocument();
    expect(within(row(2)).queryByRole('button')).not.toBeInTheDocument();
    expect(row(1)).toHaveAttribute('title', 'Эту бронь нельзя принять в этом статусе');
    expect(row(2)).toHaveAttribute('title', 'Эту бронь нельзя принять в этом статусе');
  });

  it('keeps the page open and shows an error toast when the endpoint fails', async () => {
    const project = makeProject({
      bookings: [makeBooking({ id: 1 })],
    });
    vi.spyOn(shipmentsService, 'applyAcceptance').mockRejectedValue(
      new Error('Бронь 1 недоступна для отката'),
    );
    const { invalidateSpy } = renderPanel(project);
    await openPanel();

    fireEvent.click(acceptButton(1));
    fireEvent.click(submitButton());

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Бронь 1 недоступна для отката'),
    );
    for (const queryKey of [
      queryKeys.project.detail(project.id),
      queryKeys.shipments.list(project.id),
      queryKeys.shipment.detail(project.id, SHIPMENT_ID),
      queryKeys.shipment.bookings(project.id, SHIPMENT_ID),
      queryKeys.equipment.history(100),
      queryKeys.equipment.detail(100),
    ]) {
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey });
    }
    // A failed submit keeps the selection intact so the manager can retry.
    const markedButton = clearMarkButton(1);
    expect(markedButton).toHaveTextContent('Будет принято');
    expect(markedButton).toHaveAttribute('aria-pressed', 'true');
    expect(acceptedCountCell()).toHaveTextContent(/К приёмке\s*1$/);
    expect(screen.getByTestId('acceptance-list')).toBeInTheDocument();
  });

  it('calls the service again on retry and completes after a successful submit', async () => {
    const project = makeProject({ bookings: [makeBooking({ id: 1 })] });
    const applySpy = vi
      .spyOn(shipmentsService, 'applyAcceptance')
      .mockRejectedValueOnce(new Error('Сервер недоступен'))
      .mockResolvedValueOnce(makeShipment(project));
    const { onDone } = renderPanel(project);
    await openPanel();

    fireEvent.click(acceptButton(1));
    fireEvent.click(submitButton());

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Сервер недоступен'));
    const submit = submitButton();
    await waitFor(() => expect(submit).toBeEnabled());

    fireEvent.click(submit);

    await waitFor(() => expect(applySpy).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
  });

  it('restores marks but not search when the panel is mounted again within the TTL', async () => {
    const project = makeProject({
      bookings: [
        makeBooking({ id: 1, equipment_name: 'Камера Sony' }),
        makeBooking({ id: 2, equipment_name: 'Штатив' }),
      ],
    });
    const first = renderPanel(project);
    await openPanel();

    fireEvent.click(acceptButton(1));
    const search = searchInput();
    fireEvent.change(search, { target: { value: 'Штатив' } });
    expect(screen.queryByTestId('acceptance-row-1')).not.toBeInTheDocument();

    first.unmount();

    renderPanel(project);
    await openPanel();

    // The draft is the same UI snapshot: marks and date come back, search does not.
    expect(clearMarkButton(1)).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('acceptance-date-chip')).toHaveTextContent('17.05.2026');
    expect(searchInput()).toHaveValue('');
    expect(row(2)).toBeInTheDocument();
  });

  it('shows the empty-shipment message when the shipment has no bookings', async () => {
    const project = makeProject({ bookings: [] });
    renderPanel(project);
    await openPanel();

    expect(screen.getByText('В отгрузке нет позиций')).toBeInTheDocument();
    expect(screen.queryByText('Позиции не найдены')).not.toBeInTheDocument();
    expect(screen.getByTestId('acceptance-list')).toBeInTheDocument();
  });

  it('filters by name, barcode, serial number and category, and clears with ×', async () => {
    const project = makeProject({
      bookings: [
        makeBooking({ id: 1, equipment_name: 'Камера Sony', barcode: 'BC-1' }),
        makeBooking({
          id: 2,
          equipment_name: 'Штатив',
          barcode: 'ST-2',
          serial_number: 'SN-42',
          category_name: 'Опоры',
        }),
        makeBooking({ id: 3, equipment_name: 'Свет', barcode: 'LT-3', category_name: 'Освещение' }),
      ],
    });
    renderPanel(project);
    await openPanel();

    const search = searchInput();

    const cases: Array<[string, number]> = [
      ['sony', 1],
      ['ST-2', 2],
      ['sn-42', 2],
      ['освещ', 3],
    ];

    for (const [query, visibleId] of cases) {
      fireEvent.change(search, { target: { value: query } });
      expect(screen.getByTestId(`acceptance-row-${visibleId}`)).toBeInTheDocument();
      for (const otherId of [1, 2, 3].filter((id) => id !== visibleId)) {
        expect(screen.queryByTestId(`acceptance-row-${otherId}`)).not.toBeInTheDocument();
      }
    }

    fireEvent.click(screen.getByTestId('acceptance-search-clear'));

    expect(row(1)).toBeInTheDocument();
    expect(row(2)).toBeInTheDocument();
    expect(row(3)).toBeInTheDocument();
  });

  it('keeps marks while the list is filtered', async () => {
    const project = makeProject({
      bookings: [
        makeBooking({ id: 1, equipment_name: 'Камера Sony' }),
        makeBooking({ id: 2, equipment_name: 'Штатив' }),
      ],
    });
    renderPanel(project);
    await openPanel();

    fireEvent.click(acceptButton(1));

    const search = searchInput();
    fireEvent.change(search, { target: { value: 'Штатив' } });
    expect(screen.queryByTestId('acceptance-row-1')).not.toBeInTheDocument();

    fireEvent.change(search, { target: { value: '' } });

    expect(clearMarkButton(1)).toBeInTheDocument();
    expect(row(1)).toHaveClass('bg-success-subtle/50');
  });

  it('highlights a bulk row in the warning tone so the receiver notices several units', async () => {
    const project = makeProject({
      bookings: [makeBooking({ id: 1, quantity: 5, serial_number: undefined })],
    });
    renderPanel(project);
    await openPanel();

    // Spec: rows with quantity > 1 are visually highlighted. Warning tone belongs
    // to the quantity; the session marks use success (accept) and info (revert).
    expect(row(1)).toHaveClass('bg-warning-subtle/40');
    expect(within(row(1)).getByText('5 шт.')).toBeInTheDocument();
    // A second, unmissable marker next to the name: the meta line can truncate.
    expect(within(row(1)).getByText('×5')).toBeInTheDocument();

    fireEvent.click(acceptButton(1));

    expect(row(1)).toHaveClass('bg-success-subtle/50');
    expect(row(1)).not.toHaveClass('bg-warning-subtle/40');
  });

  it('tints a bulk row marked for revert in the info tone, not in the quantity warning', async () => {
    const project = makeProject({
      bookings: [
        makeBooking({
          id: 1,
          quantity: 5,
          serial_number: undefined,
          booking_status: BookingStatus.COMPLETED,
          actual_return_date: '2026-05-12T09:00:00Z',
        }),
      ],
    });
    renderPanel(project);
    await openPanel();

    expect(row(1)).toHaveClass('bg-warning-subtle/40');

    fireEvent.click(revertButton(1));

    expect(row(1)).toHaveClass('bg-info-subtle/50');
    expect(row(1)).not.toHaveClass('bg-warning-subtle/40');
    expect(within(row(1)).getByText('На откате')).toBeInTheDocument();
  });

  it('changes the session date from the sidebar chip without leaving the page', async () => {
    const project = makeProject({
      bookings: [
        makeBooking({ id: 1 }),
        makeBooking({
          id: 2,
          equipment_name: 'Штатив',
          actual_return_date: '2026-05-15T00:00:00Z',
          booking_status: BookingStatus.COMPLETED,
        }),
      ],
    });
    const applySpy = vi
      .spyOn(shipmentsService, 'applyAcceptance')
      .mockResolvedValue(makeShipment(project));
    renderPanel(project);
    await openPanel();

    fireEvent.click(screen.getByTestId('acceptance-date-chip'));

    const popover = await screen.findByTestId('acceptance-date-chip-popover');
    expect(within(popover).queryByRole('button', { name: 'Готово' })).not.toBeInTheDocument();
    fireEvent.click(within(popover).getByText('20'));

    expect(screen.getByTestId('acceptance-list')).toBeInTheDocument();
    expect(screen.getByTestId('acceptance-date-chip')).toHaveTextContent('20.05.2026');
    // The click applies the date and closes the picker at once.
    expect(screen.queryByTestId('acceptance-date-chip-popover')).not.toBeInTheDocument();
    expect(within(popover).queryByRole('button', { name: 'Готово' })).not.toBeInTheDocument();
    // The already accepted position keeps its own date.
    expect(within(row(2)).getByText('Возвращено, 15.05.2026')).toBeInTheDocument();

    fireEvent.click(acceptButton(1));
    fireEvent.click(submitButton());

    await waitFor(() =>
      expect(applySpy).toHaveBeenCalledWith(project.id, SHIPMENT_ID, {
        acceptance_date: '2026-05-20',
        accepted_booking_ids: [1],
        reverted_booking_ids: [],
      }),
    );
  });

  it('opens on today rather than the project end date', async () => {
    todayMock.value = new Date(2026, 5, 2, 12, 0, 0);
    renderPanel(
      makeProject({
        bookings: [makeBooking({ id: 1 })],
      }),
    );
    await openPanel();

    // The project ends 17.05.2026; the session still opens on the Moscow today.
    expect(screen.getByTestId('acceptance-date-chip')).toHaveTextContent('02.06.2026');
  });

  describe('scanning', () => {
    const twoRows = () =>
      makeProject({
        bookings: [
          makeBooking({ id: 1, equipment_name: 'Камера Sony', barcode: 'BC-1' }),
          makeBooking({ id: 2, equipment_name: 'Штатив', barcode: 'BC-2' }),
        ],
      });

    it('retains the dates of click and scan marks across a reload and submits once', async () => {
      const project = twoRows();
      const apply = vi.spyOn(shipmentsService, 'applyAcceptance').mockResolvedValue(makeShipment(project));
      const first = renderPanel(project);
      await openPanel();
      fireEvent.click(acceptButton(1));
      fireEvent.click(screen.getByTestId('acceptance-date-chip'));
      const picker = await screen.findByTestId('acceptance-date-chip-popover');
      fireEvent.click(within(picker).getByText('20'));
      scan('BC-2');
      // The forecast lives in the submit tooltip, not as a permanent line.
      expect(screen.queryByText(/У каждой позиции сохранится дата её отметки/)).not.toBeInTheDocument();
      await expectTooltip(submitTrigger(), 'У каждой позиции сохранится дата её отметки.');
      first.unmount();

      renderPanel(project);
      await openPanel();
      for (const wide of [true, false]) {
        setWideLayout(wide);
        expect(row(1)).toHaveTextContent('Дата отметки: 17.05.2026');
        expect(row(2)).toHaveTextContent('Дата отметки: 20.05.2026');
      }
      fireEvent.click(submitButton());
      await waitFor(() => expect(apply).toHaveBeenCalledTimes(1));
      expect(apply).toHaveBeenCalledWith(project.id, SHIPMENT_ID, {
        acceptance_date: '2026-05-20',
        accepted_booking_ids: [1, 2],
        accepted_booking_dates: { 1: '2026-05-17', 2: '2026-05-20' },
        reverted_booking_ids: [],
      });
    });

    it('scans only the fresh keyboard burst after an existing search', async () => {
      renderPanel(twoRows());
      await openPanel();
      const input = searchInput();
      input.focus();
      fireEvent.change(input, { target: { value: 'manual' } });
      let text = 'manual';
      for (const key of 'BC-2') {
        fireEvent.keyDown(input, { key });
        text += key;
        fireEvent.change(input, { target: { value: text } });
        fireEvent.keyUp(input, { key });
      }
      fireEvent.keyDown(input, { key: 'Enter' });
      expect(row(2)).toHaveTextContent('Будет принято');
      expect(input).toHaveValue('');
    });

    it('marks a project position on a scanned barcode, clears the search and fills the preview', async () => {
      renderPanel(twoRows());
      await openPanel();

      scan('bc-1');

      expect(row(1)).toHaveClass('bg-success-subtle/50');
      expect(acceptedCountCell()).toHaveTextContent(/К приёмке\s*1$/);
      expect(searchInput()).toHaveValue('');
      // The full list stays visible after a hit.
      expect(row(1)).toBeInTheDocument();
      expect(row(2)).toBeInTheDocument();

      const preview = screen.getByTestId('acceptance-preview-project');
      expect(preview).toHaveTextContent('Камера Sony');
      expect(preview).toHaveTextContent('BC-1');
      expect(preview).toHaveTextContent('Камеры');
      // The card shows the session mark, not the stale database status.
      expect(within(preview).getByText('Будет принято')).toBeInTheDocument();
      // The full composition is loaded by equipment id, like on the scanner page.
      expect(equipmentServiceMock.getById).toHaveBeenCalledWith(100);
      expect(
        await within(preview).findByTestId('acceptance-preview-description'),
      ).toHaveTextContent('Состав оборудования 100');

      expect(feedbackMock.triggerFeedback).toHaveBeenCalledWith('success');
      expect(toast.error).not.toHaveBeenCalled();
      expect(toast.info).not.toHaveBeenCalled();
      expect(equipmentApiMock.getByBarcode).not.toHaveBeenCalled();
    });

    it('shows the full description without a max-height clamp', async () => {
      renderPanel(twoRows());
      await openPanel();

      scan('BC-1');

      const description = await screen.findByTestId('acceptance-preview-description');
      expect(description).toHaveTextContent('Состав оборудования 100');
      expect(description).not.toHaveClass('max-h-28');
    });

    it('reports a repeat scan of an accepted row as a duplicate without changing state', async () => {
      renderPanel(twoRows());
      await openPanel();

      scan('BC-1');
      scan('BC-1');

      expect(acceptedCountCell()).toHaveTextContent(/К приёмке\s*1$/);
      expect(clearMarkButton(1)).toHaveAttribute('aria-pressed', 'true');
      expect(toast.info).toHaveBeenCalledWith('Уже принято');
      expect(feedbackMock.triggerFeedback).toHaveBeenLastCalledWith('duplicate');
      expect(screen.getByTestId('acceptance-preview-project')).toHaveTextContent('Камера Sony');
      // The toast reports the repeat, while the panel reads the live state of the
      // position: it is still marked for acceptance, so it stays «Будет принято».
      const result = screen.getByTestId('acceptance-scan-result');
      expect(within(result).getByText('Будет принято')).toBeInTheDocument();
      expect(screen.getByTestId('acceptance-scan-return-date')).toHaveTextContent('17.05.2026');
      expect(screen.queryByTestId('acceptance-scan-note')).not.toBeInTheDocument();
      await expectTooltip(
        scanBadgeTrigger(),
        'После «Подтвердить» позиция получит дату возврата 17.05.2026.',
      );
    });

    it('closes the result panel on the next scan', async () => {
      renderPanel(twoRows());
      await openPanel();

      scan('BC-1');
      expect(screen.getByTestId('acceptance-scan-result')).toHaveTextContent('Камера Sony');

      scan('BC-2');

      const result = screen.getByTestId('acceptance-scan-result');
      expect(result).toHaveTextContent('Штатив');
      expect(result).not.toHaveTextContent('Камера Sony');
    });

    it('recomputes the result panel when the session mark is removed', async () => {
      renderPanel(twoRows());
      await openPanel();

      scan('BC-1');
      expect(screen.getByTestId('acceptance-scan-result')).toHaveTextContent('Будет принято');

      fireEvent.click(clearMarkButton(1));

      const result = screen.getByTestId('acceptance-scan-result');
      expect(within(result).getByText('В аренде')).toBeInTheDocument();
      expect(within(result).queryByText('Будет принято')).not.toBeInTheDocument();
      expect(screen.queryByTestId('acceptance-scan-note')).not.toBeInTheDocument();
      expect(acceptedCountCell()).toHaveTextContent(/К приёмке\s*0$/);
    });

    it('matches the row status in the preview of a completed booking', async () => {
      const project = makeProject({
        bookings: [makeBooking({ id: 1, booking_status: BookingStatus.COMPLETED })],
      });
      renderPanel(project);
      await openPanel();

      expect(within(row(1)).getByText('Завершено')).toBeInTheDocument();

      // Row click previews without marking, so the panel shows the position's
      // status — it must not fall back to «В аренде».
      fireEvent.click(row(1));

      const result = screen.getByTestId('acceptance-scan-result');
      expect(within(result).getByText('Завершено')).toBeInTheDocument();
      expect(within(result).queryByText('В аренде')).not.toBeInTheDocument();
    });

    it('recomputes the result panel when an accepted row is marked for revert and back', async () => {
      const project = makeProject({
        bookings: [
          makeBooking({
            id: 2,
            barcode: 'BC-2',
            actual_return_date: '2026-05-15T00:00:00Z',
            booking_status: BookingStatus.COMPLETED,
          }),
        ],
      });
      renderPanel(project);
      await openPanel();

      scan('BC-2');
      expect(screen.getByTestId('acceptance-scan-result')).toHaveTextContent(
        /Уже принято, 15\.05\.2026/,
      );

      fireEvent.click(revertButton(2));

      const result = screen.getByTestId('acceptance-scan-result');
      expect(within(result).getByText('На откате')).toBeInTheDocument();
      expect(within(result).queryByText(/Уже принято/)).not.toBeInTheDocument();
      expect(screen.queryByTestId('acceptance-scan-note')).not.toBeInTheDocument();
      await expectTooltip(
        scanBadgeTrigger(),
        'После «Подтвердить» у позиции будет снята дата возврата 15.05.2026.',
      );

      fireEvent.click(clearMarkButton(2));

      expect(screen.getByTestId('acceptance-scan-result')).toHaveTextContent(
        /Уже принято, 15\.05\.2026/,
      );
      expect(screen.queryByTestId('acceptance-scan-note')).not.toBeInTheDocument();
    });

    it('clears the revert mark when a row queued for revert is scanned', async () => {
      const project = makeProject({
        bookings: [
          makeBooking({
            id: 2,
            equipment_name: 'Штатив',
            barcode: 'BC-2',
            actual_return_date: '2026-05-15T00:00:00Z',
            booking_status: BookingStatus.COMPLETED,
          }),
        ],
      });
      renderPanel(project);
      await openPanel();

      fireEvent.click(revertButton(2));
      expect(revertedCountCell()).toHaveTextContent(
        /К откату приёмки\s*1$/
      );

      scan('BC-2');

      expect(revertedCountCell()).toHaveTextContent(
        /К откату приёмки\s*0$/
      );
      // Back to the non-reverted action, i.e. the row is accepted again.
      expect(revertButton(2)).toBeInTheDocument();
      expect(feedbackMock.triggerFeedback).toHaveBeenLastCalledWith('success');
      expect(toast.info).toHaveBeenCalledWith('Откат отменён');
      expect(screen.getByTestId('acceptance-preview-project')).toHaveTextContent('Штатив');
      const result = screen.getByTestId('acceptance-scan-result');
      expect(within(result).getByText('Откат отменён')).toBeInTheDocument();
      expect(screen.queryByTestId('acceptance-scan-note')).not.toBeInTheDocument();
      fireEvent.click(revertButton(2));
      expect(screen.queryByTestId('acceptance-scan-note')).not.toBeInTheDocument();
      await expectTooltip(scanBadgeTrigger(), 'будет снята дата возврата');
    });

    it('shows a foreign card and marks nothing for a barcode of another project', async () => {
      equipmentApiMock.getByBarcode.mockResolvedValue(foreignEquipment);
      renderPanel(twoRows());
      await openPanel();

      scan('FOREIGN-1');

      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith('Позиция не из этой отгрузки'),
      );
      expect(equipmentApiMock.getByBarcode).toHaveBeenCalledWith('FOREIGN-1');
      expect(feedbackMock.triggerFeedback).toHaveBeenLastCalledWith('not_found');

      const foreign = screen.getByTestId('acceptance-preview-foreign');
      expect(foreign).toHaveTextContent('Не из этой отгрузки');
      expect(foreign).toHaveTextContent('Чужая камера');
      expect(foreign).toHaveTextContent('SN-99');
      expect(foreign).toHaveTextContent('Верхняя ручка (2x); площадка; кабели');
      expect(screen.getByTestId('acceptance-scan-note')).toHaveTextContent(
        'Оборудование есть в системе, но не забронировано в этой отгрузке.',
      );

      expect(acceptedCountCell()).toHaveTextContent(/К приёмке\s*0$/);
      expect(acceptButton(1)).toHaveAttribute('aria-pressed', 'false');
    });

    it('replaces the result with a not-found panel for an unknown barcode', async () => {
      const project = twoRows();
      renderPanel(project);
      await openPanel();

      // A project hit first, so the replacement below is observable.
      scan('BC-1');
      expect(screen.getByTestId('acceptance-preview')).toBeInTheDocument();

      scan('UNKNOWN-1');

      await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Штрих-код не найден'));
      expect(screen.getByTestId('acceptance-preview-missing')).toBeInTheDocument();
      expect(screen.getByTestId('acceptance-scan-result')).toHaveTextContent(
        'Штрих-код не найден',
      );
      expect(screen.queryByTestId('acceptance-scan-note')).not.toBeInTheDocument();
      expect(screen.queryByTestId('acceptance-preview-project')).not.toBeInTheDocument();
      expect(feedbackMock.triggerFeedback).toHaveBeenLastCalledWith('not_found');
      expect(acceptedCountCell()).toHaveTextContent(/К приёмке\s*1$/);
    });

    it('refuses PENDING, CONFIRMED and CANCELLED bookings with a toast and no mark', async () => {
      const project = makeProject({
        bookings: [
          makeBooking({ id: 1, barcode: 'PEND-1', booking_status: BookingStatus.PENDING }),
          makeBooking({ id: 2, barcode: 'CONF-1', booking_status: BookingStatus.CONFIRMED }),
          makeBooking({ id: 3, barcode: 'CANC-1', booking_status: BookingStatus.CANCELLED }),
        ],
      });
      renderPanel(project);
      await openPanel();

      for (const [barcode, bookingId] of [
        ['PEND-1', 1],
        ['CONF-1', 2],
        ['CANC-1', 3],
      ] as const) {
        scan(barcode);

        expect(toast.error).toHaveBeenLastCalledWith('Эту бронь нельзя принять');
        expect(feedbackMock.triggerFeedback).toHaveBeenLastCalledWith('not_found');
        expect(screen.getByTestId('acceptance-preview-project')).toBeInTheDocument();
        expect(row(bookingId)).not.toHaveClass('bg-success-subtle/50');
        // The panel names the whole outcome, not only the toast.
        const result = screen.getByTestId('acceptance-scan-result');
        expect(within(result).getByText('Нельзя принять')).toBeInTheDocument();
        expect(screen.queryByTestId('acceptance-scan-note')).not.toBeInTheDocument();
        await expectTooltip(
          scanBadgeTrigger(),
          'Эту бронь нельзя принять в этом статусе. Отметка не поставлена.',
        );
      }

      expect(acceptedCountCell()).toHaveTextContent(/К приёмке\s*0$/);
      expect(equipmentApiMock.getByBarcode).not.toHaveBeenCalled();
    });

    it('clears the preview on manual typing and on the clear button', async () => {
      renderPanel(twoRows());
      await openPanel();

      scan('BC-1');
      expect(screen.getByTestId('acceptance-preview')).toBeInTheDocument();

      fireEvent.change(searchInput(), { target: { value: 'Штатив' } });
      expect(screen.queryByTestId('acceptance-preview')).not.toBeInTheDocument();

      scan('BC-1');
      expect(screen.getByTestId('acceptance-preview')).toBeInTheDocument();

      fireEvent.change(searchInput(), { target: { value: 'BC' } });
      fireEvent.click(screen.getByTestId('acceptance-search-clear'));
      expect(screen.queryByTestId('acceptance-preview')).not.toBeInTheDocument();
    });

    it('marks a row on a global hook scan while the search input is not focused', async () => {
      renderPanel(twoRows());
      await openPanel();

      expect(scannerMock.state.onScan).not.toBeNull();
      await globalScan('BC-2');

      expect(row(2)).toHaveClass('bg-success-subtle/50');
      expect(acceptedCountCell()).toHaveTextContent(/К приёмке\s*1$/);
      expect(searchInput()).toHaveValue('');
      expect(screen.getByTestId('acceptance-preview-project')).toHaveTextContent('Штатив');
      expect(feedbackMock.triggerFeedback).toHaveBeenCalledWith('success');
    });

    it('starts the global hook on mount and stops it while submitting', async () => {
      vi.spyOn(shipmentsService, 'applyAcceptance').mockReturnValue(never<ShipmentWithBookings>());
      renderPanel(twoRows());
      await openPanel();

      expect(scannerMock.start).toHaveBeenCalled();

      scan('BC-1');
      expect(screen.getByTestId('acceptance-preview')).toBeInTheDocument();

      fireEvent.click(submitButton());
      await screen.findByText('Сохранение...');

      expect(scannerMock.stop).toHaveBeenCalled();
    });

    it('does not start the global hook for a project that cannot be accepted', async () => {
      renderPanel(
        makeProject({
          status: ProjectStatus.CANCELLED,
          bookings: [makeBooking({ id: 1 })],
        }),
      );

      expect(screen.queryByTestId('acceptance-list')).not.toBeInTheDocument();
      expect(scannerMock.start).not.toHaveBeenCalled();
    });

    it('looks up a scan in an empty project and marks nothing', async () => {
      equipmentApiMock.getByBarcode.mockRejectedValueOnce(notFoundError());
      renderPanel(makeProject({ bookings: [] }));
      await openPanel();

      await globalScan('UNKNOWN-1');

      await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Штрих-код не найден'));
      expect(equipmentApiMock.getByBarcode).toHaveBeenCalledWith('UNKNOWN-1');
      expect(screen.getByTestId('acceptance-preview-missing')).toBeInTheDocument();
      // The missing code itself is named in the result panel.
      expect(screen.getByTestId('acceptance-scan-result')).toHaveTextContent('UNKNOWN-1');

      // The same path ends in the foreign card when the code exists elsewhere.
      equipmentApiMock.getByBarcode.mockResolvedValueOnce(foreignEquipment);
      await globalScan('FOREIGN-1');

      await waitFor(() =>
        expect(toast.error).toHaveBeenLastCalledWith('Позиция не из этой отгрузки'),
      );
      expect(screen.getByTestId('acceptance-preview-foreign')).toBeInTheDocument();
      expect(acceptedCountCell()).toHaveTextContent(/К приёмке\s*0$/);
    });

    it('drops a malformed barcode from the global path without a lookup', async () => {
      renderPanel(twoRows());
      await openPanel();

      await globalScan('AB/CD');
      await globalScan('WHAT?');

      expect(equipmentApiMock.getByBarcode).not.toHaveBeenCalled();
      expect(toast.error).not.toHaveBeenCalled();
      expect(acceptedCountCell()).toHaveTextContent(/К приёмке\s*0$/);
    });

    it('shows the network error message for a non-404 lookup failure', async () => {
      equipmentApiMock.getByBarcode.mockRejectedValueOnce(
        new ApiError('Сервер недоступен', 0, new AxiosError('Network Error')),
      );
      renderPanel(twoRows());
      await openPanel();

      await globalScan('BC-9');

      await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Сервер недоступен'));
      expect(feedbackMock.triggerFeedback).toHaveBeenLastCalledWith('not_found');
      expect(screen.queryByTestId('acceptance-preview')).not.toBeInTheDocument();
    });

    it('does not let a slow foreign lookup overwrite a later project scan', async () => {
      const lookup = deferred<unknown>();
      equipmentApiMock.getByBarcode.mockReturnValue(lookup.promise);
      renderPanel(twoRows());
      await openPanel();

      scan('FOREIGN-1');
      expect(equipmentApiMock.getByBarcode).toHaveBeenCalledWith('FOREIGN-1');

      scan('BC-1');
      expect(screen.getByTestId('acceptance-preview-project')).toHaveTextContent('Камера Sony');

      await act(async () => {
        lookup.resolve(foreignEquipment);
        await Promise.resolve();
      });

      expect(screen.getByTestId('acceptance-preview-project')).toHaveTextContent('Камера Sony');
      expect(screen.queryByTestId('acceptance-preview-foreign')).not.toBeInTheDocument();
    });

    it('keeps the preview cleared when typing while a lookup is in flight', async () => {
      const lookup = deferred<unknown>();
      equipmentApiMock.getByBarcode.mockReturnValue(lookup.promise);
      renderPanel(twoRows());
      await openPanel();

      scan('FOREIGN-1');
      fireEvent.change(searchInput(), { target: { value: 'Штатив' } });
      expect(screen.queryByTestId('acceptance-preview')).not.toBeInTheDocument();

      await act(async () => {
        lookup.resolve(foreignEquipment);
        await Promise.resolve();
      });

      expect(screen.queryByTestId('acceptance-preview')).not.toBeInTheDocument();
      expect(acceptedCountCell()).toHaveTextContent(/К приёмке\s*0$/);
    });

    it('refuses to mark when several project bookings share one barcode', async () => {
      const project = makeProject({
        bookings: [
          makeBooking({ id: 1, equipment_name: 'Камера A', barcode: 'DUP-1' }),
          makeBooking({ id: 2, equipment_name: 'Камера B', barcode: 'DUP-1' }),
        ],
      });
      renderPanel(project);
      await openPanel();

      scan('DUP-1');

      expect(toast.error).toHaveBeenCalledWith('Найдено несколько позиций с этим штрих-кодом');
      expect(feedbackMock.triggerFeedback).toHaveBeenLastCalledWith('not_found');
      expect(acceptedCountCell()).toHaveTextContent(/К приёмке\s*0$/);
      expect(row(1)).not.toHaveClass('bg-success-subtle/50');
      expect(row(2)).not.toHaveClass('bg-success-subtle/50');
      // The preview still names the first match so the manager sees the conflict.
      expect(screen.getByTestId('acceptance-preview-project')).toHaveTextContent('Камера A');
      const result = screen.getByTestId('acceptance-scan-result');
      expect(within(result).getByText('Несколько позиций')).toBeInTheDocument();
      expect(screen.getByTestId('acceptance-scan-note')).toHaveTextContent(
        'Выберите позицию в списке.',
      );
      expect(equipmentApiMock.getByBarcode).not.toHaveBeenCalled();
    });

    it('ignores a scan while the acceptance is being submitted', async () => {
      vi.spyOn(shipmentsService, 'applyAcceptance').mockReturnValue(never<ShipmentWithBookings>());
      renderPanel(twoRows());
      await openPanel();

      fireEvent.click(acceptButton(1));
      fireEvent.click(submitButton());
      await screen.findByText('Сохранение...');

      // The chip looks like a control but must not open during the submit.
      const chip = screen.getByTestId('acceptance-date-chip');
      expect(chip).toBeDisabled();
      fireEvent.click(chip);
      expect(screen.queryByTestId('acceptance-date-chip-popover')).not.toBeInTheDocument();

      await globalScan('BC-2');

      expect(acceptedCountCell()).toHaveTextContent(/К приёмке\s*1$/);
      expect(toast.error).not.toHaveBeenCalled();
      expect(screen.queryByTestId('acceptance-preview')).not.toBeInTheDocument();
    });

    it('treats a long slow keyboard burst as a scan, not as manual typing', async () => {
      const now = vi.spyOn(Date, 'now');
      const barcode = 'BC-2-LONG';
      renderPanel(makeProject({ bookings: [
        makeBooking({ id: 1, barcode: 'BC-1' }),
        makeBooking({ id: 2, barcode }),
      ] }));
      await openPanel();
      const input = searchInput();
      input.focus();

      // The manager already searched for something else.
      now.mockReturnValue(1_000_000);
      fireEvent.change(input, { target: { value: 'manual' } });

      // A long burst typed well below scanner speed: the 20 ms rule never
      // applies, only the trusted length of the buffer does.
      let time = 1_000_000;
      let text = 'manual';
      for (const key of barcode) {
        time += 50;
        now.mockReturnValue(time);
        fireEvent.keyDown(input, { key });
        text += key;
        fireEvent.change(input, { target: { value: text } });
      }
      time += 50;
      now.mockReturnValue(time);
      fireEvent.keyDown(input, { key: 'Enter' });

      expect(row(2)).toHaveTextContent('Будет принято');
      expect(input).toHaveValue('');
      expect(equipmentApiMock.getByBarcode).not.toHaveBeenCalled();
    });

    it('does not treat Enter on a manual search term as a scan', async () => {
      const now = vi.spyOn(Date, 'now');
      renderPanel(twoRows());
      await openPanel();

      now.mockReturnValue(1_000_000);
      fireEvent.change(searchInput(), { target: { value: 'Canon' } });
      // 100 ms since the last keystroke: a human pressing Enter, not a scanner.
      now.mockReturnValue(1_000_100);
      fireEvent.keyDown(searchInput(), { key: 'Enter' });

      expect(searchInput()).toHaveValue('Canon');
      expect(equipmentApiMock.getByBarcode).not.toHaveBeenCalled();
      expect(toast.error).not.toHaveBeenCalled();
      expect(screen.queryByTestId('acceptance-preview')).not.toBeInTheDocument();
      // The list stays filtered by the manual term.
      expect(screen.queryByTestId('acceptance-row-2')).not.toBeInTheDocument();
    });
  });

  describe('row preview', () => {
    const twoRows = () =>
      makeProject({
        bookings: [
          makeBooking({ id: 1, equipment_name: 'Камера Sony', barcode: 'BC-1' }),
          makeBooking({ id: 2, equipment_name: 'Штатив', barcode: 'BC-2' }),
        ],
      });

    it('opens the position card with the full composition when a row is clicked', async () => {
      renderPanel(twoRows());
      await openPanel();

      fireEvent.click(row(1));

      const preview = screen.getByTestId('acceptance-preview-project');
      expect(preview).toHaveTextContent('Камера Sony');
      expect(within(preview).getByRole('link', { name: 'Камера Sony' })).toHaveAttribute(
        'href',
        '/equipment/100',
      );
      expect(
        await within(preview).findByTestId('acceptance-preview-description'),
      ).toHaveTextContent('Состав оборудования 100');
      // A click previews only: no mark, no scan feedback, no barcode lookup.
      expect(acceptedCountCell()).toHaveTextContent(/К приёмке\s*0$/);
      expect(feedbackMock.triggerFeedback).not.toHaveBeenCalled();
      expect(equipmentApiMock.getByBarcode).not.toHaveBeenCalled();
    });

    it('opens the card with Enter on a focused row', async () => {
      renderPanel(twoRows());
      await openPanel();

      fireEvent.keyDown(row(1), { key: 'Enter' });

      expect(screen.getByTestId('acceptance-preview-project')).toHaveTextContent('Камера Sony');
      expect(acceptedCountCell()).toHaveTextContent(/К приёмке\s*0$/);
    });

    it('does not open the card when the row action button is clicked', async () => {
      renderPanel(twoRows());
      await openPanel();

      fireEvent.click(acceptButton(1));

      expect(screen.queryByTestId('acceptance-preview')).not.toBeInTheDocument();
      expect(row(1)).toHaveTextContent('Будет принято');
    });

    it('marks the position from the card and offers undo without closing it', async () => {
      renderPanel(twoRows());
      await openPanel();

      fireEvent.click(row(1));
      const card = screen.getByTestId('acceptance-scan-result');
      fireEvent.click(within(card).getByRole('button', { name: 'Принять: Камера Sony' }));

      expect(row(1)).toHaveTextContent('Будет принято');
      expect(acceptedCountCell()).toHaveTextContent(/К приёмке\s*1$/);
      expect(within(card).getByText('Будет принято')).toBeInTheDocument();
      const undo = within(card).getByRole('button', {
        name: 'Отменить отметку о приёмке: Камера Sony',
      });
      expect(undo).toBeInTheDocument();

      fireEvent.click(undo);

      expect(acceptedCountCell()).toHaveTextContent(/К приёмке\s*0$/);
      expect(within(card).getByRole('button', { name: 'Принять: Камера Sony' })).toBeInTheDocument();
    });

    it('offers «Откатить» for a position already accepted in the database', async () => {
      renderPanel(
        makeProject({
          bookings: [
            makeBooking({
              id: 1,
              equipment_name: 'Камера Sony',
              barcode: 'BC-1',
              actual_return_date: '2026-05-10T09:00:00Z',
            }),
          ],
        }),
      );
      await openPanel();

      fireEvent.click(row(1));

      expect(
        within(screen.getByTestId('acceptance-scan-result')).getByRole('button', {
          name: 'Откатить: Камера Sony',
        }),
      ).toBeInTheDocument();
    });
  });

  describe('drafts', () => {
    it('restores a fresh draft on mount with its marks and date, and says so', async () => {
      const project = makeProject({
        bookings: [makeBooking({ id: 1 }), makeBooking({ id: 2 })],
      });
      seedDraft(SHIPMENT_ID, { acceptance_date: '2026-05-16', accepted_ids: [1] });
      renderPanel(project);

      await openPanel();
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(screen.getByTestId('acceptance-date-chip')).toHaveTextContent('16.05.2026');
      expect(clearMarkButton(1)).toHaveAttribute('aria-pressed', 'true');
      expect(acceptedCountCell()).toHaveTextContent(/К приёмке\s*1$/);
      expect(acceptButton(2)).toHaveAttribute('aria-pressed', 'false');
      expect(toast.info).toHaveBeenCalledWith('Черновик приёмки восстановлен');
      expect(screen.getByTestId('acceptance-draft-indicator')).toHaveTextContent(
        /Черновик сохранён в \d{2}:\d{2}/,
      );
    });

    it('renders a stale draft as an inline banner, and restoring it keeps updated_at', async () => {
      const project = makeProject({ bookings: [makeBooking({ id: 1 })] });
      const updatedAt = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString();
      const seeded = seedDraft(SHIPMENT_ID, {
        acceptance_date: '2026-05-16',
        accepted_ids: [1],
        updated_at: updatedAt,
      });
      renderPanel(project);

      await openPanel();
      expect(screen.getByTestId('acceptance-stale-banner')).toBeInTheDocument();
      expect(screen.getByTestId('acceptance-stale-banner')).toHaveTextContent(
        /Черновик от \d{2}\.\d{2}\.\d{4} \d{2}:\d{2}: к приёмке 1, к откату приёмки 0\. Хранится в этом браузере 24 часа — сам он уже не применится\./,
      );
      // The session starts fresh until the banner is answered.
      expect(screen.getByTestId('acceptance-date-chip')).toHaveTextContent('17.05.2026');
      expect(acceptedCountCell()).toHaveTextContent(/К приёмке\s*0$/);

      fireEvent.click(screen.getByRole('button', { name: 'Восстановить черновик' }));

      expect(clearMarkButton(1)).toHaveAttribute('aria-pressed', 'true');
      expect(screen.getByTestId('acceptance-date-chip')).toHaveTextContent('16.05.2026');
      expect(screen.queryByTestId('acceptance-stale-banner')).not.toBeInTheDocument();
      // An explicit restore needs no toast, and it is not an edit: the draft
      // keeps its own timestamp.
      expect(toast.info).not.toHaveBeenCalledWith('Черновик приёмки восстановлен');
      expect(storedDraft()).toEqual(seeded);
    });

    it('starts over from a stale draft: deletes it and keeps the default session', async () => {
      const project = makeProject({ bookings: [makeBooking({ id: 1 })] });
      seedDraft(SHIPMENT_ID, {
        accepted_ids: [1],
        updated_at: new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString(),
      });
      renderPanel(project);

      await openPanel();
      expect(screen.getByTestId('acceptance-stale-banner')).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: 'Начать заново' }));

      await waitFor(() => expect(localStorage.getItem(draftKey(SHIPMENT_ID))).toBeNull());
      expect(screen.queryByTestId('acceptance-stale-banner')).not.toBeInTheDocument();
      expect(screen.getByTestId('acceptance-date-chip')).toHaveTextContent('17.05.2026');
      expect(acceptedCountCell()).toHaveTextContent(/К приёмке\s*0$/);
      expect(acceptButton(1)).toHaveAttribute('aria-pressed', 'false');
    });

    it('persists every toggle and the chip date change', async () => {
      const project = makeProject({ bookings: [makeBooking({ id: 1 })] });
      renderPanel(project);
      await openPanel();

      // An untouched session writes nothing.
      expect(storedDraft()).toBeNull();

      fireEvent.click(acceptButton(1));

      expect(storedDraft()).toMatchObject({
        acceptance_date: '2026-05-17',
        accepted_ids: [1],
        reverted_ids: [],
      });

      fireEvent.click(screen.getByTestId('acceptance-date-chip'));
      const popover = await screen.findByTestId('acceptance-date-chip-popover');
      fireEvent.click(within(popover).getByText('20'));

      expect(storedDraft()).toMatchObject({
        acceptance_date: '2026-05-20',
        accepted_ids: [1],
        reverted_ids: [],
      });
    });

    it('persists a scan-driven mark in the draft', async () => {
      const project = makeProject({
        bookings: [makeBooking({ id: 1, barcode: 'BC-1' })],
      });
      renderPanel(project);
      await openPanel();

      scan('BC-1');

      expect(clearMarkButton(1)).toHaveAttribute('aria-pressed', 'true');
      expect(storedDraft()).toMatchObject({ accepted_ids: [1], reverted_ids: [] });
    });

    it('drops draft ids that are no longer bookings of the project', async () => {
      const project = makeProject({ bookings: [makeBooking({ id: 1 })] });
      const seeded = seedDraft(SHIPMENT_ID, { accepted_ids: [1, 999] });
      renderPanel(project);

      await openPanel();

      expect(acceptedCountCell()).toHaveTextContent(/К приёмке\s*1$/);
      expect(screen.queryByTestId('acceptance-row-999')).not.toBeInTheDocument();
      expect(storedDraft()?.accepted_ids).toEqual([1]);
      expect(storedDraft()?.updated_at).toBe(seeded.updated_at);
    });

    it('reports marks removed by a background refetch', async () => {
      const project = makeProject({
        bookings: [makeBooking({ id: 1 }), makeBooking({ id: 2 })],
      });
      const { rerenderWith } = renderPanel(project);
      await openPanel();
      fireEvent.click(acceptButton(1));
      expect(acceptedCountCell()).toHaveTextContent(/К приёмке\s*1$/);

      rerenderWith({ ...project, bookings: [
        makeBooking({ id: 1, actual_return_date: '2026-05-17' }),
        makeBooking({ id: 2 }),
      ] });

      // The mark is gone and the manager is told why, instead of watching it vanish.
      expect(acceptedCountCell()).toHaveTextContent(/К приёмке\s*0$/);
      expect(storedDraft()).toBeNull();
      expect(toast.info).toHaveBeenCalledTimes(1);
      expect(toast.info).toHaveBeenCalledWith(
        'Часть отметок снята: статусы позиций изменились',
      );
    });

    it('restores a draft without per-mark dates on its own date and stores the dates', async () => {
      const project = makeProject({
        bookings: [makeBooking({ id: 1 }), makeBooking({ id: 2 })],
      });
      const seeded = seedDraft(SHIPMENT_ID, { acceptance_date: '2026-05-16', accepted_ids: [1, 2] });
      expect(seeded.accepted_booking_dates).toBeUndefined();

      renderPanel(project);
      await openPanel();

      // The legacy draft restores with the draft date for every mark.
      expect(row(1)).toHaveTextContent('Дата отметки: 16.05.2026');
      expect(row(2)).toHaveTextContent('Дата отметки: 16.05.2026');
      // The compatibility path upgrades the stored draft to the current format.
      expect(storedDraft()).toEqual({
        ...seeded,
        accepted_booking_dates: { 1: '2026-05-16', 2: '2026-05-16' },
      });
      expect(storedDraft()?.updated_at).toBe(seeded.updated_at);
    });

    it('reconciles both sides after refetch and keeps other marks removable', async () => {
      const day = '2026-05-17';
      const project = makeProject({ bookings: [
        makeBooking({ id: 1 }), makeBooking({ id: 2, actual_return_date: day }),
        makeBooking({ id: 3 }), makeBooking({ id: 4 }),
      ] });
      seedDraft(SHIPMENT_ID, { accepted_ids: [1, 3, 4], reverted_ids: [2] });
      const { rerenderWith } = renderPanel(project);
      await openPanel();
      rerenderWith({ ...project, bookings: [
        makeBooking({ id: 1, actual_return_date: day }), makeBooking({ id: 2 }),
        makeBooking({ id: 3, booking_status: BookingStatus.CANCELLED }), makeBooking({ id: 4 }),
      ] });
      expect(storedDraft()).toMatchObject({ accepted_ids: [4], reverted_ids: [] });
      fireEvent.click(clearMarkButton(4));
      expect(storedDraft()).toBeNull();
    });

    it('drops restored marks whose booking has no toggle', async () => {
      const project = makeProject({
        bookings: [
          makeBooking({ id: 1, booking_status: BookingStatus.PENDING }),
          makeBooking({ id: 2, booking_status: BookingStatus.CANCELLED }),
        ],
      });
      seedDraft(SHIPMENT_ID, { accepted_ids: [1], reverted_ids: [2] });
      renderPanel(project);

      await openPanel();

      expect(acceptedCountCell()).toHaveTextContent(/К приёмке\s*0$/);
      expect(revertedCountCell()).toHaveTextContent(
        /К откату приёмки\s*0$/
      );
      expect(row(1)).not.toHaveClass('bg-success-subtle/50');
      expect(within(row(1)).queryByRole('button')).not.toBeInTheDocument();
      expect(within(row(2)).queryByRole('button')).not.toBeInTheDocument();
    });

    it('drops a restored accepted mark whose booking now has actual_return_date', async () => {
      const project = makeProject({
        bookings: [
          makeBooking({
            id: 2,
            actual_return_date: '2026-05-15T00:00:00Z',
            booking_status: BookingStatus.COMPLETED,
          }),
        ],
      });
      const applySpy = vi
        .spyOn(shipmentsService, 'applyAcceptance')
        .mockResolvedValue(makeShipment(project));
      seedDraft(SHIPMENT_ID, { acceptance_date: '2026-05-16', accepted_ids: [2] });
      renderPanel(project);

      await openPanel();

      // The mark is dropped, not flipped into a revert the manager never chose.
      expect(acceptedCountCell()).toHaveTextContent(/К приёмке\s*0$/);
      expect(revertedCountCell()).toHaveTextContent(
        /К откату приёмки\s*0$/
      );
      expect(revertButton(2)).toHaveAttribute('aria-pressed', 'false');

      // Nothing is marked, so the only button that writes is disabled — its
      // tooltip still explains why and what to do next.
      expect(submitButton()).toBeDisabled();
      await expectTooltip(submitTrigger(), 'Пока ничего не отмечено');
      fireEvent.click(submitButton());

      expect(applySpy).not.toHaveBeenCalled();
    });

    it('drops a restored revert mark whose booking lost actual_return_date', async () => {
      const project = makeProject({
        bookings: [makeBooking({ id: 1 })],
      });
      const applySpy = vi
        .spyOn(shipmentsService, 'applyAcceptance')
        .mockResolvedValue(makeShipment(project));
      seedDraft(SHIPMENT_ID, { acceptance_date: '2026-05-16', reverted_ids: [1] });
      renderPanel(project);

      await openPanel();

      // The revert mark is dropped, not flipped into an acceptance.
      expect(revertedCountCell()).toHaveTextContent(
        /К откату приёмки\s*0$/
      );
      expect(acceptedCountCell()).toHaveTextContent(/К приёмке\s*0$/);
      expect(acceptButton(1)).toHaveAttribute('aria-pressed', 'false');

      // Nothing is marked, so the only button that writes is disabled.
      expect(submitButton()).toBeDisabled();
      fireEvent.click(submitButton());

      expect(applySpy).not.toHaveBeenCalled();
    });

    it('round-trips a revert mark through the draft and submits it', async () => {
      const project = makeProject({
        bookings: [
          makeBooking({
            id: 2,
            actual_return_date: '2026-05-15T00:00:00Z',
            booking_status: BookingStatus.COMPLETED,
          }),
        ],
      });
      const applySpy = vi
        .spyOn(shipmentsService, 'applyAcceptance')
        .mockResolvedValue(makeShipment(project));
      const first = renderPanel(project);
      await openPanel();

      fireEvent.click(revertButton(2));

      expect(storedDraft()).toMatchObject({ accepted_ids: [], reverted_ids: [2] });

      first.unmount();

      renderPanel(project);
      await openPanel();

      expect(revertedCountCell()).toHaveTextContent(
        /К откату приёмки\s*1$/
      );
      expect(clearMarkButton(2)).toHaveAttribute('aria-pressed', 'true');

      fireEvent.click(submitButton());

      await waitFor(() =>
        expect(applySpy).toHaveBeenCalledWith(project.id, SHIPMENT_ID, {
          acceptance_date: '2026-05-17',
          accepted_booking_ids: [],
          reverted_booking_ids: [2],
        }),
      );
    });

    it('removes the draft when the shipment becomes inapplicable while the page is open', async () => {
      const project = makeProject({ bookings: [makeBooking({ id: 1 })] });
      const { rerenderWith, onCancel } = renderPanel(project);
      await openPanel();

      fireEvent.click(acceptButton(1));
      expect(storedDraft()).not.toBeNull();

      rerenderWith({ ...project, status: ProjectStatus.CANCELLED });

      await waitFor(() => expect(localStorage.getItem(draftKey(SHIPMENT_ID))).toBeNull());
      expect(screen.queryByTestId('acceptance-list')).not.toBeInTheDocument();
      expect(onCancel).toHaveBeenCalled();
    });

    it('clears a draft whose date cannot be read and keeps the default session', async () => {
      const project = makeProject({ bookings: [makeBooking({ id: 1 })] });
      // Passes the shape check but has no Moscow calendar day (year 0).
      seedDraft(SHIPMENT_ID, { acceptance_date: '0000-01-01', accepted_ids: [1] });
      renderPanel(project);

      await openPanel();

      expect(screen.queryByTestId('acceptance-stale-banner')).not.toBeInTheDocument();
      expect(localStorage.getItem(draftKey(SHIPMENT_ID))).toBeNull();
      expect(screen.getByTestId('acceptance-date-chip')).toHaveTextContent('17.05.2026');
      expect(acceptedCountCell()).toHaveTextContent(/К приёмке\s*0$/);
    });

    it('treats an empty draft as no draft', async () => {
      const project = makeProject({ bookings: [makeBooking({ id: 1 })] });
      seedDraft(SHIPMENT_ID, {});
      renderPanel(project);

      await openPanel();

      expect(localStorage.getItem(draftKey(SHIPMENT_ID))).toBeNull();
      expect(screen.queryByTestId('acceptance-stale-banner')).not.toBeInTheDocument();
      expect(screen.getByTestId('acceptance-date-chip')).toHaveTextContent('17.05.2026');
    });

    it('removes a corrupted draft and keeps the default session', async () => {
      const project = makeProject({ bookings: [makeBooking({ id: 1 })] });
      localStorage.setItem(draftKey(SHIPMENT_ID), '{not json');
      renderPanel(project);

      await openPanel();

      expect(localStorage.getItem(draftKey(SHIPMENT_ID))).toBeNull();
      expect(screen.getByTestId('acceptance-date-chip')).toHaveTextContent('17.05.2026');
    });

    it('keeps independent drafts for different shipments', async () => {
      seedDraft(SHIPMENT_ID, { accepted_ids: [1] });
      const otherProject = makeProject({
        id: 11,
        bookings: [makeBooking({ id: 1 })],
      });
      renderPanel(otherProject, OTHER_SHIPMENT_ID);

      await openPanel();

      expect(screen.queryByTestId('acceptance-stale-banner')).not.toBeInTheDocument();
      expect(storedDraft(SHIPMENT_ID)?.accepted_ids).toEqual([1]);
      expect(storedDraft(OTHER_SHIPMENT_ID)).toBeNull();
      expect(screen.getByTestId('acceptance-date-chip')).toHaveTextContent('17.05.2026');
    });

    it('refreshes updated_at on a real edit but not on a restore', async () => {
      const project = makeProject({
        bookings: [makeBooking({ id: 1 }), makeBooking({ id: 2 })],
      });
      const seeded = seedDraft(SHIPMENT_ID, {
        accepted_ids: [1],
        updated_at: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
      });
      renderPanel(project);

      await openPanel();

      expect(storedDraft()?.updated_at).toBe(seeded.updated_at);

      fireEvent.click(acceptButton(2));

      expect(Date.parse(storedDraft()?.updated_at ?? '')).toBeGreaterThan(
        Date.parse(seeded.updated_at),
      );
      expect(storedDraft()?.accepted_ids).toEqual([1, 2]);
    });

    it('clears the draft and the marks on a confirmed reset, keeping the page open', async () => {
      const project = makeProject({ bookings: [makeBooking({ id: 1 })] });
      seedDraft(SHIPMENT_ID, { accepted_ids: [1] });
      renderPanel(project);

      await openPanel();
      expect(storedDraft()).not.toBeNull();
      expect(screen.getByTestId('acceptance-draft-indicator')).toBeInTheDocument();

      fireEvent.click(screen.getByTestId('acceptance-reset'));

      await screen.findByText('Сбросить отметки?');
      expect(
        screen.getByText(
          'К приёмке: 1, к отмене приёмки: 0. Черновик будет удалён, дата приёмки сохранится.',
        ),
      ).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: 'Сбросить' }));

      await waitFor(() => expect(localStorage.getItem(draftKey(SHIPMENT_ID))).toBeNull());
      expect(screen.getByTestId('acceptance-list')).toBeInTheDocument();
      expect(acceptedCountCell()).toHaveTextContent(/К приёмке\s*0$/);
      expect(acceptButton(1)).toHaveAttribute('aria-pressed', 'false');
      // The session date survives the reset; only the marks and the draft go.
      expect(screen.getByTestId('acceptance-date-chip')).toHaveTextContent('16.05.2026');
      expect(screen.queryByTestId('acceptance-draft-indicator')).not.toBeInTheDocument();
    });

    it('keeps marks and the draft when the reset is cancelled', async () => {
      const project = makeProject({ bookings: [makeBooking({ id: 1 })] });
      renderPanel(project);
      await openPanel();

      fireEvent.click(acceptButton(1));
      fireEvent.click(screen.getByTestId('acceptance-reset'));
      await screen.findByText('Сбросить отметки?');

      fireEvent.click(screen.getByRole('button', { name: 'Отмена' }));

      await waitFor(() =>
        expect(screen.queryByText('Сбросить отметки?')).not.toBeInTheDocument(),
      );
      expect(clearMarkButton(1)).toHaveAttribute('aria-pressed', 'true');
      expect(storedDraft()?.accepted_ids).toEqual([1]);
    });

    it('clears the search filter on reset and shows the filtered-out rows', async () => {
      const project = makeProject({
        bookings: [
          makeBooking({ id: 1, equipment_name: 'Камера Sony' }),
          makeBooking({ id: 2, equipment_name: 'Штатив' }),
        ],
      });
      renderPanel(project);
      await openPanel();

      fireEvent.click(acceptButton(1));
      fireEvent.change(searchInput(), { target: { value: 'Штатив' } });
      expect(screen.queryByTestId('acceptance-row-1')).not.toBeInTheDocument();

      fireEvent.click(screen.getByTestId('acceptance-reset'));
      await screen.findByText('Сбросить отметки?');
      fireEvent.click(screen.getByRole('button', { name: 'Сбросить' }));

      await waitFor(() => expect(localStorage.getItem(draftKey(SHIPMENT_ID))).toBeNull());
      expect(searchInput()).toHaveValue('');
      expect(row(1)).toBeInTheDocument();
      expect(row(2)).toBeInTheDocument();
    });

    it('removes the draft on a successful submit and keeps it when the submit fails', async () => {
      const project = makeProject({ bookings: [makeBooking({ id: 1 })] });
      const applySpy = vi
        .spyOn(shipmentsService, 'applyAcceptance')
        .mockRejectedValueOnce(new Error('Сервер недоступен'))
        .mockResolvedValueOnce(makeShipment(project));
      const { onDone } = renderPanel(project);
      await openPanel();

      fireEvent.click(acceptButton(1));
      fireEvent.click(submitButton());

      await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Сервер недоступен'));
      expect(storedDraft()?.accepted_ids).toEqual([1]);

      const submit = submitButton();
      await waitFor(() => expect(submit).toBeEnabled());
      fireEvent.click(submit);

      await waitFor(() => expect(localStorage.getItem(draftKey(SHIPMENT_ID))).toBeNull());
      await waitFor(() => expect(onDone).toHaveBeenCalled());
      expect(applySpy).toHaveBeenCalledTimes(2);
    });

    it('warns once per session when the draft cannot be stored, and again after remounting', async () => {
      const project = makeProject({
        bookings: [makeBooking({ id: 1 }), makeBooking({ id: 2 })],
      });
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
      });
      const first = renderPanel(project);

      await openPanel();

      // An untouched session writes nothing, so it cannot warn.
      expect(toast.warning).not.toHaveBeenCalled();

      fireEvent.click(acceptButton(1));

      expect(toast.warning).toHaveBeenCalledTimes(1);
      expect(toast.warning).toHaveBeenCalledWith(
        'Черновик не сохранился: отметки останутся только в этой вкладке',
      );

      fireEvent.click(acceptButton(2));

      expect(acceptedCountCell()).toHaveTextContent(/К приёмке\s*2$/);
      expect(toast.warning).toHaveBeenCalledTimes(1);

      first.unmount();

      renderPanel(project);
      await openPanel();
      fireEvent.click(acceptButton(1));

      expect(toast.warning).toHaveBeenCalledTimes(2);
    });

    it('drops a stale save time when a write fails and shows it again after a successful write', async () => {
      const project = makeProject({
        bookings: [makeBooking({ id: 1 }), makeBooking({ id: 2 }), makeBooking({ id: 3 })],
      });
      const originalSetItem = Storage.prototype.setItem;
      let writes = 0;
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
        this: Storage,
        key: string,
        value: string,
      ) {
        writes += 1;
        // The second mark cannot be persisted: localStorage is full.
        if (writes === 2) {
          throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
        }
        originalSetItem.call(this, key, value);
      });
      renderPanel(project);
      await openPanel();

      fireEvent.click(acceptButton(1));

      const indicator = screen.getByTestId('acceptance-draft-indicator');
      expect(indicator).toHaveTextContent(/Черновик сохранён в \d{2}:\d{2}/);

      fireEvent.click(acceptButton(2));

      expect(indicator).toHaveTextContent(
        'Черновик не сохранён — отметки останутся только в этой вкладке',
      );
      expect(indicator).not.toHaveTextContent(/сохранён в \d{2}:\d{2}/);
      expect(screen.getByTestId('acceptance-draft-card')).toHaveTextContent(
        '2 отметки хранятся только в текущей вкладке',
      );

      fireEvent.click(acceptButton(3));

      expect(indicator).toHaveTextContent(/Черновик сохранён в \d{2}:\d{2}/);
    });
  });

  describe('session summary', () => {
    it('forecasts the acceptance result and names the button with its count', async () => {
      const project = makeProject({
        bookings: [
          makeBooking({ id: 1 }),
          makeBooking({ id: 2, booking_status: BookingStatus.COMPLETED, actual_return_date: '2026-05-15' }),
          makeBooking({ id: 3, booking_status: BookingStatus.CANCELLED }),
        ],
      });
      renderPanel(project);
      await openPanel();

      fireEvent.click(acceptButton(1));

      expect(screen.getByTestId('acceptance-summary')).toBeInTheDocument();
      expect(screen.getByTestId('acceptance-summary-marked')).toHaveTextContent('1');
      expect(screen.queryByTestId('acceptance-outcome')).not.toBeInTheDocument();
      await expectTooltip(
        submitTrigger(),
        '1 позиция получит дату возврата 17.05.2026. Без изменений: 2.',
      );
      expect(screen.getByTestId('acceptance-unchanged-count')).toHaveTextContent(
        /Без изменений\s*2$/,
      );
      expect(submitButton()).toHaveTextContent('Подтвердить приёмку · 1');
      expect(submitButton()).toBeEnabled();
    });

    it('forecasts the revert result for a completed shipment', async () => {
      const project = makeProject({
        status: ProjectStatus.COMPLETED,
        bookings: [
          makeBooking({
            id: 2,
            actual_return_date: '2026-05-15T00:00:00Z',
            booking_status: BookingStatus.COMPLETED,
          }),
          makeBooking({
            id: 3,
            actual_return_date: '2026-05-15T00:00:00Z',
            booking_status: BookingStatus.COMPLETED,
          }),
        ],
      });
      renderPanel(project);
      await openPanel();

      fireEvent.click(revertButton(2));

      await expectTooltip(
        submitTrigger(),
        'У 1 позиции будет снята дата возврата — она снова станет в аренде.',
      );
      expect(submitButton()).toHaveTextContent('Подтвердить откат · 1');
    });

    it('labels a mixed delta as «Подтвердить изменения» with the total count', async () => {
      const project = makeProject({
        bookings: [
          makeBooking({ id: 1 }),
          makeBooking({
            id: 2,
            actual_return_date: '2026-05-15T00:00:00Z',
            booking_status: BookingStatus.COMPLETED,
          }),
        ],
      });
      renderPanel(project);
      await openPanel();

      fireEvent.click(acceptButton(1));
      fireEvent.click(revertButton(2));

      fireEvent.focus(submitTrigger());
      const forecast = await screen.findByRole('tooltip');
      expect(forecast).toHaveTextContent('1 позиция получит дату возврата 17.05.2026.');
      expect(forecast).toHaveTextContent(
        'У 1 позиции будет снята дата возврата — она снова станет в аренде.',
      );
      fireEvent.blur(submitTrigger());
      expect(submitButton()).toHaveTextContent('Подтвердить изменения · 2');
    });

    it('collapses the summary into a pinned action bar below 1280 px', async () => {
      layoutMock.wide = false;
      const project = makeProject({
        bookings: [makeBooking({ id: 1, equipment_name: 'Камера Sony' })],
      });
      const applySpy = vi
        .spyOn(shipmentsService, 'applyAcceptance')
        .mockResolvedValue(makeShipment(project));
      renderPanel(project);
      await openPanel();

      // The right column is gone in the narrow layout; the session column is
      // gone in both — the action button carries the state.
      expect(screen.queryByTestId('acceptance-summary')).not.toBeInTheDocument();
      expect(screen.getByTestId('acceptance-action-bar')).toBeInTheDocument();
      expect(
        screen.queryByRole('columnheader', { name: 'В этой сессии' }),
      ).not.toBeInTheDocument();
      expect(screen.queryByTestId('acceptance-narrow-outcome')).not.toBeInTheDocument();
      expect(screen.queryByText(/Пока ничего не отмечено/)).not.toBeInTheDocument();

      fireEvent.click(acceptButton(1));

      // The mark moves into the button text itself.
      expect(within(row(1)).getByText('Будет принято')).toBeInTheDocument();
      expect(screen.queryByTestId('acceptance-narrow-outcome')).not.toBeInTheDocument();
      await expectTooltip(submitTrigger(), '1 позиция получит дату возврата 17.05.2026');

      fireEvent.click(submitButton());

      await waitFor(() =>
        expect(applySpy).toHaveBeenCalledWith(project.id, SHIPMENT_ID, {
          acceptance_date: '2026-05-17',
          accepted_booking_ids: [1],
          reverted_booking_ids: [],
        }),
      );
    });
  });

  describe('number grammar', () => {
    const bookings = (count: number) =>
      Array.from({ length: count }, (_, index) => makeBooking({ id: index + 1 }));

    const markAll = (count: number) => {
      for (let id = 1; id <= count; id += 1) fireEvent.click(acceptButton(id));
    };

    it('uses the genitive after «из» for 1 position', async () => {
      renderPanel(makeProject({ bookings: bookings(1) }));
      await openPanel();

      expect(screen.getByTestId('acceptance-summary')).toHaveTextContent('из 1 позиции');
      expect(screen.getByTestId('acceptance-summary')).not.toHaveTextContent('из 1 позиция ');
    });

    it('uses the genitive after «из» for 3 and 14 positions', async () => {
      const three = renderPanel(makeProject({ bookings: bookings(3) }));
      await openPanel();
      expect(screen.getByTestId('acceptance-summary')).toHaveTextContent('из 3 позиций');
      three.unmount();
      localStorage.clear();

      renderPanel(makeProject({ bookings: bookings(14) }));
      await openPanel();
      expect(screen.getByTestId('acceptance-summary')).toHaveTextContent('из 14 позиций');
    });

    it('agrees the verb with 1 and 3 marked positions', async () => {
      const one = renderPanel(makeProject({ bookings: bookings(1) }));
      await openPanel();
      markAll(1);
      await expectTooltip(submitTrigger(), '1 позиция получит дату возврата 17.05.2026.');
      await expectTooltip(
        screen.getByRole('button', { name: 'Сколько хранится черновик' }),
        '1 отметка хранится',
      );
      one.unmount();
      localStorage.clear();

      renderPanel(makeProject({ bookings: bookings(3) }));
      await openPanel();
      markAll(3);
      await expectTooltip(submitTrigger(), '3 позиции получат дату возврата 17.05.2026.');
      await expectTooltip(
        screen.getByRole('button', { name: 'Сколько хранится черновик' }),
        '3 отметки хранятся',
      );
    });

    it('treats 21 by its last digit and 14 as plural', async () => {
      const twentyOne = renderPanel(makeProject({ bookings: bookings(21) }));
      await openPanel();
      markAll(21);
      expect(screen.getByTestId('acceptance-summary')).toHaveTextContent('из 21 позиции');
      await expectTooltip(submitTrigger(), '21 позиция получит дату возврата 17.05.2026.');
      await expectTooltip(
        screen.getByRole('button', { name: 'Сколько хранится черновик' }),
        '21 отметка хранится',
      );
      twentyOne.unmount();
      localStorage.clear();

      renderPanel(makeProject({ bookings: bookings(14) }));
      await openPanel();
      markAll(14);
      await expectTooltip(submitTrigger(), '14 позиций получат дату возврата 17.05.2026.');
      await expectTooltip(
        screen.getByRole('button', { name: 'Сколько хранится черновик' }),
        '14 отметок хранятся',
      );
    });
  });

  describe('layout and sidebar cards', () => {
    it('rebuilds the layout when the 1280 px breakpoint is crossed', async () => {
      renderPanel(makeProject({ bookings: [makeBooking({ id: 1 })] }));
      await openPanel();

      expect(
        screen.queryByRole('columnheader', { name: 'В этой сессии' }),
      ).not.toBeInTheDocument();
      expect(screen.getByTestId('acceptance-summary')).toBeInTheDocument();
      expect(screen.queryByTestId('acceptance-action-bar')).not.toBeInTheDocument();
      expect(screen.queryByTestId('acceptance-narrow-outcome')).not.toBeInTheDocument();

      setWideLayout(false);

      expect(
        screen.queryByRole('columnheader', { name: 'В этой сессии' }),
      ).not.toBeInTheDocument();
      expect(screen.queryByTestId('acceptance-summary')).not.toBeInTheDocument();
      expect(screen.getByTestId('acceptance-action-bar')).toBeInTheDocument();
      expect(screen.queryByTestId('acceptance-narrow-outcome')).not.toBeInTheDocument();

      setWideLayout(true);

      expect(
        screen.queryByRole('columnheader', { name: 'В этой сессии' }),
      ).not.toBeInTheDocument();
      expect(screen.getByTestId('acceptance-summary')).toBeInTheDocument();
      expect(screen.queryByTestId('acceptance-action-bar')).not.toBeInTheDocument();
    });

    it('shows the date and draft cards, including the saved draft state', async () => {
      renderPanel(makeProject({ bookings: [makeBooking({ id: 1 })] }));
      await openPanel();

      const dateCard = screen.getByTestId('acceptance-date-card');
      expect(dateCard).toHaveTextContent('Дата приёмки');
      // The explanation lives in the tooltip; only the screen-reader copy is
      // present in the DOM while the tooltip is closed.
      expect(
        within(dateCard).getByText(
          'Смена даты применяется к следующим отметкам: уже поставленные отметки сохраняют свою дату.',
        ),
      ).toHaveClass('sr-only');
      await expectTooltip(
        within(dateCard).getByRole('button', { name: 'Как применяется дата приёмки' }),
        'Смена даты применяется к следующим отметкам',
      );

      const draftCard = screen.getByTestId('acceptance-draft-card');
      expect(draftCard).toHaveTextContent('Черновик');
      expect(draftCard).toHaveTextContent('Черновика нет');
      expect(draftCard).not.toHaveTextContent('Черновик появится после первой отметки');

      fireEvent.click(acceptButton(1));

      expect(draftCard).toHaveTextContent(/Черновик сохранён в \d{2}:\d{2}/);
      await expectTooltip(
        within(draftCard).getByRole('button', { name: 'Сколько хранится черновик' }),
        '1 отметка хранится в этом браузере 24 часа.',
      );
    });
  });

  it('describes the scan field as scanning plus search and links the hint', async () => {
    renderPanel(makeProject({ bookings: [makeBooking({ id: 1 })] }));
    await openPanel();

    const input = screen.getByLabelText(
      'Сканирование и поиск позиций: Enter отмечает найденную позицию',
    );
    expect(input).toHaveAccessibleDescription(
      'Скан сразу отмечает позицию к приёмке. Ручной ввод фильтрует список и ничего не меняет.',
    );
  });

  it('uses the shared scan bar without the Enter keycap or scanner status chip', async () => {
    const { container } = renderPanel(makeProject({ bookings: [makeBooking({ id: 1 })] }));
    await openPanel();

    expect(container.querySelector('kbd')).toBeNull();
    expect(screen.queryByText('Сканер готов')).not.toBeInTheDocument();
    expect(screen.queryByText('Сканер запускается…')).not.toBeInTheDocument();
    expect(screen.queryByText('Сканер остановлен')).not.toBeInTheDocument();
    expect(screen.queryByTestId('acceptance-scanner-status')).not.toBeInTheDocument();
  });
});
