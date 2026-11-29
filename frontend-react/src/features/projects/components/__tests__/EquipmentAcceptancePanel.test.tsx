import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AxiosError } from 'axios';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { toast } from 'sonner';

import { EquipmentAcceptancePanel } from '../EquipmentAcceptancePanel';
import { ApiError } from '../../../../lib/axios';
import { Booking, BookingStatus, PaymentStatus } from '../../../../services/bookings';
import { projectsService } from '../../../../services/projects';
import { Project, ProjectStatus } from '../../../../types/project';
import { draftKey, type AcceptanceDraft } from '../../utils/acceptanceDraft';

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
  state: { onScan: null as ((barcode: string) => void | Promise<void>) | null },
}));

vi.mock('../../../../hooks/useBarcodeScanner', () => ({
  useBarcodeScanner: (options: { onScan: (barcode: string) => void | Promise<void> }) => {
    scannerMock.state.onScan = options.onScan;
    return { isActive: true, start: scannerMock.start, stop: scannerMock.stop };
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

function makeBooking(overrides: Partial<Booking> & Pick<Booking, 'id'>): Booking {
  return {
    project_id: 10,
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

function renderPanel(project: Project) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
  const onDone = vi.fn();
  const onCancel = vi.fn();

  const renderTree = (nextProject: Project) => (
    <QueryClientProvider client={queryClient}>
      <EquipmentAcceptancePanel
        project={nextProject}
        onDone={onDone}
        onCancel={onCancel}
      />
    </QueryClientProvider>
  );

  const utils = render(renderTree(project));

  return {
    ...utils,
    queryClient,
    invalidateSpy,
    onDone,
    onCancel,
    rerenderWith: (nextProject: Project) => utils.rerender(renderTree(nextProject)),
  };
}

/** The panel is rendered inline, so there is nothing to open first. */
const openPanel = () => screen.findByTestId('acceptance-list');

function seedDraft(
  projectId: number,
  overrides: Partial<AcceptanceDraft> = {},
): AcceptanceDraft {
  const draft: AcceptanceDraft = {
    acceptance_date: '2026-05-16',
    accepted_ids: [],
    reverted_ids: [],
    updated_at: new Date().toISOString(),
    ...overrides,
  };
  localStorage.setItem(draftKey(projectId), JSON.stringify(draft));
  return draft;
}

function storedDraft(projectId = 10): AcceptanceDraft | null {
  const raw = localStorage.getItem(draftKey(projectId));
  return raw ? (JSON.parse(raw) as AcceptanceDraft) : null;
}

const row = (bookingId: number) => screen.getByTestId(`acceptance-row-${bookingId}`);
const acceptButton = (bookingId: number) =>
  within(row(bookingId)).getByRole('button', { name: /^Принять:/ });
const clearMarkButton = (bookingId: number) =>
  within(row(bookingId)).getByRole('button', { name: /^Снять отметку:/ });
const revertButton = (bookingId: number) =>
  within(row(bookingId)).getByRole('button', { name: /^Отменить приёмку:/ });
const searchInput = () => screen.getByLabelText('Поиск позиций');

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
});

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  scannerMock.state.onScan = null;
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
  it('renders the panel for ACTIVE and COMPLETED projects and refuses other statuses', async () => {
    for (const status of [ProjectStatus.ACTIVE, ProjectStatus.COMPLETED]) {
      const { unmount } = renderPanel(makeProject({ status }));
      await openPanel();
      expect(screen.getByTestId('acceptance-list')).toBeInTheDocument();
      unmount();
    }

    for (const status of [ProjectStatus.DRAFT, ProjectStatus.CANCELLED]) {
      const { unmount } = renderPanel(makeProject({ status }));
      expect(screen.queryByTestId('acceptance-list')).not.toBeInTheDocument();
      expect(screen.getByText('Приёмка недоступна для этого проекта')).toBeInTheDocument();
      unmount();
    }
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

    for (const header of [
      'Оборудование',
      'Штрих-код / S/N',
      'Категория',
      'Кол-во',
      'Статус',
      'Действие',
    ]) {
      expect(screen.getByRole('columnheader', { name: header })).toBeInTheDocument();
    }

    expect(within(row(1)).getByText('Оборудование 1')).toBeInTheDocument();
    expect(within(row(1)).getByText('BC-1')).toBeInTheDocument();
    expect(within(row(1)).getByText('S/N SN-1')).toBeInTheDocument();
    expect(within(row(1)).getByText('Камеры')).toBeInTheDocument();
    expect(within(row(1)).getByText('×3')).toBeInTheDocument();
  });

  it('marks an active row as accepted and submits accepted_booking_ids', async () => {
    const project = makeProject({
      bookings: [makeBooking({ id: 1, equipment_name: 'Камера Sony' })],
    });
    const applySpy = vi
      .spyOn(projectsService, 'applyAcceptance')
      .mockResolvedValue(project);
    const { invalidateSpy, onDone } = renderPanel(project);
    await openPanel();

    const markButton = acceptButton(1);
    expect(markButton).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(markButton);

    expect(clearMarkButton(1)).toHaveAttribute('aria-pressed', 'true');
    expect(row(1)).toHaveClass('bg-primary/5');
    expect(within(row(1)).getByText('Будет принято')).toBeInTheDocument();
    expect(screen.getByTestId('acceptance-accepted-count')).toHaveTextContent('К приёмке: 1');

    fireEvent.click(screen.getByRole('button', { name: 'Подтвердить' }));

    await waitFor(() =>
      expect(applySpy).toHaveBeenCalledWith(project.id, {
        acceptance_date: '2026-05-17',
        accepted_booking_ids: [1],
        reverted_booking_ids: [],
      }),
    );
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['project', project.id] });
    expect(toast.success).toHaveBeenCalled();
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
      .spyOn(projectsService, 'applyAcceptance')
      .mockResolvedValue(project);
    renderPanel(project);
    await openPanel();

    fireEvent.click(revertButton(2));

    expect(clearMarkButton(2)).toBeInTheDocument();
    expect(row(2)).not.toHaveClass('bg-primary/5');
    expect(within(row(2)).getByText('На откате')).toBeInTheDocument();
    expect(screen.getByTestId('acceptance-reverted-count')).toHaveTextContent(
      'К отмене приёмки: 1',
    );

    fireEvent.click(screen.getByRole('button', { name: 'Подтвердить' }));

    await waitFor(() =>
      expect(applySpy).toHaveBeenCalledWith(project.id, {
        acceptance_date: '2026-05-17',
        accepted_booking_ids: [],
        reverted_booking_ids: [2],
      }),
    );
  });

  it('shows an info toast and does not call the service when nothing is marked', async () => {
    const project = makeProject({ bookings: [makeBooking({ id: 1 })] });
    const applySpy = vi
      .spyOn(projectsService, 'applyAcceptance')
      .mockResolvedValue(project);
    renderPanel(project);
    await openPanel();

    fireEvent.click(screen.getByRole('button', { name: 'Подтвердить' }));

    await waitFor(() =>
      expect(toast.info).toHaveBeenCalledWith('Отметьте хотя бы одну позицию'),
    );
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
    vi.spyOn(projectsService, 'applyAcceptance').mockRejectedValue(
      new Error('Бронь 1 недоступна для отката'),
    );
    renderPanel(project);
    await openPanel();

    fireEvent.click(acceptButton(1));
    fireEvent.click(screen.getByRole('button', { name: 'Подтвердить' }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Бронь 1 недоступна для отката'),
    );
    // A failed submit keeps the selection intact so the manager can retry.
    const markedButton = clearMarkButton(1);
    expect(markedButton).toHaveTextContent('Отмена');
    expect(markedButton).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('acceptance-accepted-count')).toHaveTextContent('К приёмке: 1');
    expect(screen.getByTestId('acceptance-list')).toBeInTheDocument();
  });

  it('calls the service again on retry and completes after a successful submit', async () => {
    const project = makeProject({ bookings: [makeBooking({ id: 1 })] });
    const applySpy = vi
      .spyOn(projectsService, 'applyAcceptance')
      .mockRejectedValueOnce(new Error('Сервер недоступен'))
      .mockResolvedValueOnce(project);
    const { onDone } = renderPanel(project);
    await openPanel();

    fireEvent.click(acceptButton(1));
    fireEvent.click(screen.getByRole('button', { name: 'Подтвердить' }));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Сервер недоступен'));
    const submit = screen.getByRole('button', { name: 'Подтвердить' });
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
    const search = screen.getByLabelText('Поиск позиций');
    fireEvent.change(search, { target: { value: 'Штатив' } });
    expect(screen.queryByTestId('acceptance-row-1')).not.toBeInTheDocument();

    first.unmount();

    renderPanel(project);
    await openPanel();

    // The draft is the same UI snapshot: marks and date come back, search does not.
    expect(clearMarkButton(1)).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('acceptance-date-chip')).toHaveTextContent('17.05.2026');
    expect(screen.getByLabelText('Поиск позиций')).toHaveValue('');
    expect(row(2)).toBeInTheDocument();
  });

  it('shows the empty-project message when the project has no bookings', async () => {
    const project = makeProject({ bookings: [] });
    renderPanel(project);
    await openPanel();

    expect(screen.getByText('В проекте нет позиций')).toBeInTheDocument();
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

    const search = screen.getByLabelText('Поиск позиций');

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

    const search = screen.getByLabelText('Поиск позиций');
    fireEvent.change(search, { target: { value: 'Штатив' } });
    expect(screen.queryByTestId('acceptance-row-1')).not.toBeInTheDocument();

    fireEvent.change(search, { target: { value: '' } });

    expect(clearMarkButton(1)).toBeInTheDocument();
    expect(row(1)).toHaveClass('bg-primary/5');
  });

  it('highlights bulk rows as a whole row and marks selection with a ring', async () => {
    const project = makeProject({
      bookings: [makeBooking({ id: 1, quantity: 5, serial_number: undefined })],
    });
    renderPanel(project);
    await openPanel();

    expect(row(1)).toHaveClass('bg-amber-500/10');
    expect(within(row(1)).getByText('×5')).toBeInTheDocument();

    fireEvent.click(acceptButton(1));

    expect(row(1)).toHaveClass('bg-amber-500/10');
    expect(row(1)).toHaveClass('ring-primary');
    expect(row(1)).not.toHaveClass('bg-primary/5');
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
      .spyOn(projectsService, 'applyAcceptance')
      .mockResolvedValue(project);
    renderPanel(project);
    await openPanel();

    fireEvent.click(screen.getByTestId('acceptance-date-chip'));

    const popover = await screen.findByTestId('acceptance-date-chip-popover');
    fireEvent.click(within(popover).getByText('20'));
    fireEvent.click(within(popover).getByRole('button', { name: 'Готово' }));

    expect(screen.getByTestId('acceptance-list')).toBeInTheDocument();
    expect(screen.getByTestId('acceptance-date-chip')).toHaveTextContent('20.05.2026');
    // The already accepted position keeps its own date.
    expect(within(row(2)).getByText('Возвращено, 15.05.2026')).toBeInTheDocument();

    fireEvent.click(acceptButton(1));
    fireEvent.click(screen.getByRole('button', { name: 'Подтвердить' }));

    await waitFor(() =>
      expect(applySpy).toHaveBeenCalledWith(project.id, {
        acceptance_date: '2026-05-20',
        accepted_booking_ids: [1],
        reverted_booking_ids: [],
      }),
    );
  });

  describe('scanning', () => {
    const twoRows = () =>
      makeProject({
        bookings: [
          makeBooking({ id: 1, equipment_name: 'Камера Sony', barcode: 'BC-1' }),
          makeBooking({ id: 2, equipment_name: 'Штатив', barcode: 'BC-2' }),
        ],
      });

    it('marks a project position on a scanned barcode, clears the search and fills the preview', async () => {
      renderPanel(twoRows());
      await openPanel();

      scan('bc-1');

      expect(row(1)).toHaveClass('bg-primary/5');
      expect(screen.getByTestId('acceptance-accepted-count')).toHaveTextContent('К приёмке: 1');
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

      expect(screen.getByTestId('acceptance-accepted-count')).toHaveTextContent('К приёмке: 1');
      expect(clearMarkButton(1)).toHaveAttribute('aria-pressed', 'true');
      expect(toast.info).toHaveBeenCalledWith('Уже принято');
      expect(feedbackMock.triggerFeedback).toHaveBeenLastCalledWith('duplicate');
      expect(screen.getByTestId('acceptance-preview-project')).toHaveTextContent('Камера Sony');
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
      expect(screen.getByTestId('acceptance-reverted-count')).toHaveTextContent(
        'К отмене приёмки: 1',
      );

      scan('BC-2');

      expect(screen.getByTestId('acceptance-reverted-count')).toHaveTextContent(
        'К отмене приёмки: 0',
      );
      // Back to the non-reverted action, i.e. the row is accepted again.
      expect(revertButton(2)).toBeInTheDocument();
      expect(feedbackMock.triggerFeedback).toHaveBeenLastCalledWith('success');
      expect(toast.info).toHaveBeenCalledWith('Откат отменён');
      expect(screen.getByTestId('acceptance-preview-project')).toHaveTextContent('Штатив');
    });

    it('shows a foreign card and marks nothing for a barcode of another project', async () => {
      equipmentApiMock.getByBarcode.mockResolvedValue(foreignEquipment);
      renderPanel(twoRows());
      await openPanel();

      scan('FOREIGN-1');

      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith('Позиция не из этого проекта'),
      );
      expect(equipmentApiMock.getByBarcode).toHaveBeenCalledWith('FOREIGN-1');
      expect(feedbackMock.triggerFeedback).toHaveBeenLastCalledWith('not_found');

      const foreign = screen.getByTestId('acceptance-preview-foreign');
      expect(foreign).toHaveTextContent('Не из этого проекта');
      expect(foreign).toHaveTextContent('Чужая камера');
      expect(foreign).toHaveTextContent('SN-99');
      expect(foreign).toHaveTextContent('Верхняя ручка (2x); площадка; кабели');
      expect(foreign).toHaveClass('bg-amber-500/10');

      expect(screen.getByTestId('acceptance-accepted-count')).toHaveTextContent('К приёмке: 0');
      expect(acceptButton(1)).toHaveAttribute('aria-pressed', 'false');
    });

    it('clears the preview and reports an unknown barcode', async () => {
      const project = twoRows();
      renderPanel(project);
      await openPanel();

      // A project hit first, so the clearing below is observable.
      scan('BC-1');
      expect(screen.getByTestId('acceptance-preview')).toBeInTheDocument();

      scan('UNKNOWN-1');

      await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Штрих-код не найден'));
      expect(screen.queryByTestId('acceptance-preview')).not.toBeInTheDocument();
      expect(feedbackMock.triggerFeedback).toHaveBeenLastCalledWith('not_found');
      expect(screen.getByTestId('acceptance-accepted-count')).toHaveTextContent('К приёмке: 1');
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
        expect(row(bookingId)).not.toHaveClass('bg-primary/5');
      }

      expect(screen.getByTestId('acceptance-accepted-count')).toHaveTextContent('К приёмке: 0');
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

      expect(row(2)).toHaveClass('bg-primary/5');
      expect(screen.getByTestId('acceptance-accepted-count')).toHaveTextContent('К приёмке: 1');
      expect(searchInput()).toHaveValue('');
      expect(screen.getByTestId('acceptance-preview-project')).toHaveTextContent('Штатив');
      expect(feedbackMock.triggerFeedback).toHaveBeenCalledWith('success');
    });

    it('starts the global hook on mount and stops it while submitting', async () => {
      vi.spyOn(projectsService, 'applyAcceptance').mockReturnValue(never<Project>());
      renderPanel(twoRows());
      await openPanel();

      expect(scannerMock.start).toHaveBeenCalled();

      scan('BC-1');
      expect(screen.getByTestId('acceptance-preview')).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: 'Подтвердить' }));
      await screen.findByRole('button', { name: 'Сохранение...' });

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
      expect(screen.queryByTestId('acceptance-preview')).not.toBeInTheDocument();

      // The same path ends in the foreign card when the code exists elsewhere.
      equipmentApiMock.getByBarcode.mockResolvedValueOnce(foreignEquipment);
      await globalScan('FOREIGN-1');

      await waitFor(() =>
        expect(toast.error).toHaveBeenLastCalledWith('Позиция не из этого проекта'),
      );
      expect(screen.getByTestId('acceptance-preview-foreign')).toBeInTheDocument();
      expect(screen.getByTestId('acceptance-accepted-count')).toHaveTextContent('К приёмке: 0');
    });

    it('drops a malformed barcode from the global path without a lookup', async () => {
      renderPanel(twoRows());
      await openPanel();

      await globalScan('AB/CD');
      await globalScan('WHAT?');

      expect(equipmentApiMock.getByBarcode).not.toHaveBeenCalled();
      expect(toast.error).not.toHaveBeenCalled();
      expect(screen.getByTestId('acceptance-accepted-count')).toHaveTextContent('К приёмке: 0');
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
      expect(screen.getByTestId('acceptance-accepted-count')).toHaveTextContent('К приёмке: 0');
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
      expect(screen.getByTestId('acceptance-accepted-count')).toHaveTextContent('К приёмке: 0');
      expect(row(1)).not.toHaveClass('bg-primary/5');
      expect(row(2)).not.toHaveClass('bg-primary/5');
      // The preview still names the first match so the manager sees the conflict.
      expect(screen.getByTestId('acceptance-preview-project')).toHaveTextContent('Камера A');
      expect(equipmentApiMock.getByBarcode).not.toHaveBeenCalled();
    });

    it('ignores a scan while the acceptance is being submitted', async () => {
      vi.spyOn(projectsService, 'applyAcceptance').mockReturnValue(never<Project>());
      renderPanel(twoRows());
      await openPanel();

      fireEvent.click(acceptButton(1));
      fireEvent.click(screen.getByRole('button', { name: 'Подтвердить' }));
      await screen.findByRole('button', { name: 'Сохранение...' });

      await globalScan('BC-2');

      expect(screen.getByTestId('acceptance-accepted-count')).toHaveTextContent('К приёмке: 1');
      expect(toast.error).not.toHaveBeenCalled();
      expect(screen.queryByTestId('acceptance-preview')).not.toBeInTheDocument();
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

  describe('drafts', () => {
    it('restores a fresh draft on mount with its marks and date, and says so', async () => {
      const project = makeProject({
        bookings: [makeBooking({ id: 1 }), makeBooking({ id: 2 })],
      });
      seedDraft(10, { acceptance_date: '2026-05-16', accepted_ids: [1] });
      renderPanel(project);

      await openPanel();
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(screen.getByTestId('acceptance-date-chip')).toHaveTextContent('16.05.2026');
      expect(clearMarkButton(1)).toHaveAttribute('aria-pressed', 'true');
      expect(screen.getByTestId('acceptance-accepted-count')).toHaveTextContent('К приёмке: 1');
      expect(acceptButton(2)).toHaveAttribute('aria-pressed', 'false');
      expect(toast.info).toHaveBeenCalledWith('Черновик приёмки восстановлен');
      expect(screen.getByTestId('acceptance-draft-indicator')).toHaveTextContent(
        'Черновик от 16.05.2026',
      );
    });

    it('renders a stale draft as an inline banner, and restoring it keeps updated_at', async () => {
      const project = makeProject({ bookings: [makeBooking({ id: 1 })] });
      const updatedAt = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString();
      const seeded = seedDraft(10, {
        acceptance_date: '2026-05-16',
        accepted_ids: [1],
        updated_at: updatedAt,
      });
      renderPanel(project);

      await openPanel();
      expect(screen.getByTestId('acceptance-stale-banner')).toBeInTheDocument();
      expect(
        screen.getByText(
          'Черновик приёмки от 16.05.2026: к приёмке 1, к отмене приёмки 0. Черновик хранится в этом браузере 24 часа.',
        ),
      ).toBeInTheDocument();
      // The session starts fresh until the banner is answered.
      expect(screen.getByTestId('acceptance-date-chip')).toHaveTextContent('17.05.2026');
      expect(screen.getByTestId('acceptance-accepted-count')).toHaveTextContent('К приёмке: 0');

      fireEvent.click(screen.getByRole('button', { name: 'Восстановить' }));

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
      seedDraft(10, {
        accepted_ids: [1],
        updated_at: new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString(),
      });
      renderPanel(project);

      await openPanel();
      expect(screen.getByTestId('acceptance-stale-banner')).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: 'Начать заново' }));

      await waitFor(() => expect(localStorage.getItem(draftKey(10))).toBeNull());
      expect(screen.queryByTestId('acceptance-stale-banner')).not.toBeInTheDocument();
      expect(screen.getByTestId('acceptance-date-chip')).toHaveTextContent('17.05.2026');
      expect(screen.getByTestId('acceptance-accepted-count')).toHaveTextContent('К приёмке: 0');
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
      fireEvent.click(within(popover).getByRole('button', { name: 'Готово' }));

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
      const seeded = seedDraft(10, { accepted_ids: [1, 999] });
      renderPanel(project);

      await openPanel();

      expect(screen.getByTestId('acceptance-accepted-count')).toHaveTextContent('К приёмке: 1');
      expect(screen.queryByTestId('acceptance-row-999')).not.toBeInTheDocument();
      expect(storedDraft()?.updated_at).toBe(seeded.updated_at);
    });

    it('drops restored marks whose booking has no toggle', async () => {
      const project = makeProject({
        bookings: [
          makeBooking({ id: 1, booking_status: BookingStatus.PENDING }),
          makeBooking({ id: 2, booking_status: BookingStatus.CANCELLED }),
        ],
      });
      seedDraft(10, { accepted_ids: [1], reverted_ids: [2] });
      renderPanel(project);

      await openPanel();

      expect(screen.getByTestId('acceptance-accepted-count')).toHaveTextContent('К приёмке: 0');
      expect(screen.getByTestId('acceptance-reverted-count')).toHaveTextContent(
        'К отмене приёмки: 0',
      );
      expect(row(1)).not.toHaveClass('bg-primary/5');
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
        .spyOn(projectsService, 'applyAcceptance')
        .mockResolvedValue(project);
      seedDraft(10, { acceptance_date: '2026-05-16', accepted_ids: [2] });
      renderPanel(project);

      await openPanel();

      // The mark is dropped, not flipped into a revert the manager never chose.
      expect(screen.getByTestId('acceptance-accepted-count')).toHaveTextContent('К приёмке: 0');
      expect(screen.getByTestId('acceptance-reverted-count')).toHaveTextContent(
        'К отмене приёмки: 0',
      );
      expect(revertButton(2)).toHaveAttribute('aria-pressed', 'false');

      fireEvent.click(screen.getByRole('button', { name: 'Подтвердить' }));

      await waitFor(() =>
        expect(toast.info).toHaveBeenCalledWith('Отметьте хотя бы одну позицию'),
      );
      expect(applySpy).not.toHaveBeenCalled();
    });

    it('drops a restored revert mark whose booking lost actual_return_date', async () => {
      const project = makeProject({
        bookings: [makeBooking({ id: 1 })],
      });
      const applySpy = vi
        .spyOn(projectsService, 'applyAcceptance')
        .mockResolvedValue(project);
      seedDraft(10, { acceptance_date: '2026-05-16', reverted_ids: [1] });
      renderPanel(project);

      await openPanel();

      // The revert mark is dropped, not flipped into an acceptance.
      expect(screen.getByTestId('acceptance-reverted-count')).toHaveTextContent(
        'К отмене приёмки: 0',
      );
      expect(screen.getByTestId('acceptance-accepted-count')).toHaveTextContent('К приёмке: 0');
      expect(acceptButton(1)).toHaveAttribute('aria-pressed', 'false');

      fireEvent.click(screen.getByRole('button', { name: 'Подтвердить' }));

      await waitFor(() =>
        expect(toast.info).toHaveBeenCalledWith('Отметьте хотя бы одну позицию'),
      );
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
        .spyOn(projectsService, 'applyAcceptance')
        .mockResolvedValue(project);
      const first = renderPanel(project);
      await openPanel();

      fireEvent.click(revertButton(2));

      expect(storedDraft()).toMatchObject({ accepted_ids: [], reverted_ids: [2] });

      first.unmount();

      renderPanel(project);
      await openPanel();

      expect(screen.getByTestId('acceptance-reverted-count')).toHaveTextContent(
        'К отмене приёмки: 1',
      );
      expect(clearMarkButton(2)).toHaveAttribute('aria-pressed', 'true');

      fireEvent.click(screen.getByRole('button', { name: 'Подтвердить' }));

      await waitFor(() =>
        expect(applySpy).toHaveBeenCalledWith(project.id, {
          acceptance_date: '2026-05-17',
          accepted_booking_ids: [],
          reverted_booking_ids: [2],
        }),
      );
    });

    it('removes the draft when the project becomes inapplicable while the page is open', async () => {
      const project = makeProject({ bookings: [makeBooking({ id: 1 })] });
      const { rerenderWith, onCancel } = renderPanel(project);
      await openPanel();

      fireEvent.click(acceptButton(1));
      expect(storedDraft()).not.toBeNull();

      rerenderWith({ ...project, status: ProjectStatus.CANCELLED });

      await waitFor(() => expect(localStorage.getItem(draftKey(10))).toBeNull());
      expect(screen.queryByTestId('acceptance-list')).not.toBeInTheDocument();
      expect(onCancel).toHaveBeenCalled();
    });

    it('clears a draft whose date cannot be read and keeps the default session', async () => {
      const project = makeProject({ bookings: [makeBooking({ id: 1 })] });
      // Passes the shape check but has no Moscow calendar day (year 0).
      seedDraft(10, { acceptance_date: '0000-01-01', accepted_ids: [1] });
      renderPanel(project);

      await openPanel();

      expect(screen.queryByTestId('acceptance-stale-banner')).not.toBeInTheDocument();
      expect(localStorage.getItem(draftKey(10))).toBeNull();
      expect(screen.getByTestId('acceptance-date-chip')).toHaveTextContent('17.05.2026');
      expect(screen.getByTestId('acceptance-accepted-count')).toHaveTextContent('К приёмке: 0');
    });

    it('treats an empty draft as no draft', async () => {
      const project = makeProject({ bookings: [makeBooking({ id: 1 })] });
      seedDraft(10, {});
      renderPanel(project);

      await openPanel();

      expect(localStorage.getItem(draftKey(10))).toBeNull();
      expect(screen.queryByTestId('acceptance-stale-banner')).not.toBeInTheDocument();
      expect(screen.getByTestId('acceptance-date-chip')).toHaveTextContent('17.05.2026');
    });

    it('removes a corrupted draft and keeps the default session', async () => {
      const project = makeProject({ bookings: [makeBooking({ id: 1 })] });
      localStorage.setItem(draftKey(10), '{not json');
      renderPanel(project);

      await openPanel();

      expect(localStorage.getItem(draftKey(10))).toBeNull();
      expect(screen.getByTestId('acceptance-date-chip')).toHaveTextContent('17.05.2026');
    });

    it('keeps independent drafts for different projects', async () => {
      seedDraft(10, { accepted_ids: [1] });
      const otherProject = makeProject({
        id: 11,
        bookings: [makeBooking({ id: 1 })],
      });
      renderPanel(otherProject);

      await openPanel();

      expect(screen.queryByTestId('acceptance-stale-banner')).not.toBeInTheDocument();
      expect(storedDraft(10)?.accepted_ids).toEqual([1]);
      expect(storedDraft(11)).toBeNull();
      expect(screen.getByTestId('acceptance-date-chip')).toHaveTextContent('17.05.2026');
    });

    it('refreshes updated_at on a real edit but not on a restore', async () => {
      const project = makeProject({
        bookings: [makeBooking({ id: 1 }), makeBooking({ id: 2 })],
      });
      const seeded = seedDraft(10, {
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
      seedDraft(10, { accepted_ids: [1] });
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

      await waitFor(() => expect(localStorage.getItem(draftKey(10))).toBeNull());
      expect(screen.getByTestId('acceptance-list')).toBeInTheDocument();
      expect(screen.getByTestId('acceptance-accepted-count')).toHaveTextContent('К приёмке: 0');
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

      await waitFor(() => expect(localStorage.getItem(draftKey(10))).toBeNull());
      expect(searchInput()).toHaveValue('');
      expect(row(1)).toBeInTheDocument();
      expect(row(2)).toBeInTheDocument();
    });

    it('removes the draft on a successful submit and keeps it when the submit fails', async () => {
      const project = makeProject({ bookings: [makeBooking({ id: 1 })] });
      const applySpy = vi
        .spyOn(projectsService, 'applyAcceptance')
        .mockRejectedValueOnce(new Error('Сервер недоступен'))
        .mockResolvedValueOnce(project);
      const { onDone } = renderPanel(project);
      await openPanel();

      fireEvent.click(acceptButton(1));
      fireEvent.click(screen.getByRole('button', { name: 'Подтвердить' }));

      await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Сервер недоступен'));
      expect(storedDraft()?.accepted_ids).toEqual([1]);

      const submit = screen.getByRole('button', { name: 'Подтвердить' });
      await waitFor(() => expect(submit).toBeEnabled());
      fireEvent.click(submit);

      await waitFor(() => expect(localStorage.getItem(draftKey(10))).toBeNull());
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

      expect(screen.getByTestId('acceptance-accepted-count')).toHaveTextContent('К приёмке: 2');
      expect(toast.warning).toHaveBeenCalledTimes(1);

      first.unmount();

      renderPanel(project);
      await openPanel();
      fireEvent.click(acceptButton(1));

      expect(toast.warning).toHaveBeenCalledTimes(2);
    });
  });
});
