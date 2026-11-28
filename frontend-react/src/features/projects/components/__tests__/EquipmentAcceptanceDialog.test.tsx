import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { toast } from 'sonner';

import { EquipmentAcceptanceDialog } from '../EquipmentAcceptanceDialog';
import { Booking, BookingStatus, PaymentStatus } from '../../../../services/bookings';
import { projectsService } from '../../../../services/projects';
import { Project, ProjectStatus } from '../../../../types/project';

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

function renderDialog(project: Project) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

  const utils = render(
    <QueryClientProvider client={queryClient}>
      <EquipmentAcceptanceDialog project={project} />
    </QueryClientProvider>,
  );

  return { ...utils, queryClient, invalidateSpy };
}

async function openModal() {
  fireEvent.click(screen.getByTestId('acceptance-open'));
  await screen.findByText('Дата приёмки');
  fireEvent.click(screen.getByRole('button', { name: 'Продолжить' }));
  await screen.findByTestId('acceptance-list');
}

const row = (bookingId: number) => screen.getByTestId(`acceptance-row-${bookingId}`);
const acceptButton = (bookingId: number) =>
  within(row(bookingId)).getByRole('button', { name: /^Принять:/ });
const clearMarkButton = (bookingId: number) =>
  within(row(bookingId)).getByRole('button', { name: /^Снять отметку:/ });
const revertButton = (bookingId: number) =>
  within(row(bookingId)).getByRole('button', { name: /^Отменить приёмку:/ });

beforeAll(() => {
  globalThis.ResizeObserver = ResizeObserverStub as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView = () => {};
});

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('EquipmentAcceptanceDialog', () => {
  it('shows the acceptance button only for ACTIVE and COMPLETED projects', () => {
    for (const status of [ProjectStatus.ACTIVE, ProjectStatus.COMPLETED]) {
      const { unmount } = renderDialog(makeProject({ status }));
      expect(screen.getByTestId('acceptance-open')).toBeInTheDocument();
      unmount();
    }

    for (const status of [ProjectStatus.DRAFT, ProjectStatus.CANCELLED]) {
      const { unmount } = renderDialog(makeProject({ status }));
      expect(screen.queryByTestId('acceptance-open')).not.toBeInTheDocument();
      unmount();
    }
  });

  it('opens the date dialog prefilled with project.end_date and the modal only after it is confirmed', async () => {
    const project = makeProject();
    renderDialog(project);

    fireEvent.click(screen.getByTestId('acceptance-open'));

    await screen.findByText('Дата приёмки');
    expect(screen.queryByTestId('acceptance-list')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Продолжить' }));

    await screen.findByTestId('acceptance-list');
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
    renderDialog(project);
    await openModal();

    expect(row(1)).toBeInTheDocument();
    expect(row(2)).toBeInTheDocument();
    expect(row(3)).toBeInTheDocument();

    expect(acceptButton(1)).toBeInTheDocument();
    expect(revertButton(2)).toBeInTheDocument();
    expect(within(row(3)).queryByRole('button')).not.toBeInTheDocument();

    expect(within(row(2)).getByText('Возвращено, 15.05.2026')).toBeInTheDocument();
    expect(within(row(3)).getByText('Отменено')).toBeInTheDocument();
  });

  it('marks an active row as accepted and submits accepted_booking_ids', async () => {
    const project = makeProject({
      bookings: [makeBooking({ id: 1, equipment_name: 'Камера Sony' })],
    });
    const applySpy = vi
      .spyOn(projectsService, 'applyAcceptance')
      .mockResolvedValue(project);
    const { invalidateSpy } = renderDialog(project);
    await openModal();

    const markButton = acceptButton(1);
    expect(markButton).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(markButton);

    expect(clearMarkButton(1)).toHaveAttribute('aria-pressed', 'true');
    expect(row(1)).toHaveClass('bg-primary/5');
    expect(screen.getByTestId('acceptance-accepted-count')).toHaveTextContent('К приёмке: 1');

    fireEvent.click(screen.getByRole('button', { name: 'Подтвердить' }));

    await waitFor(() =>
      expect(applySpy).toHaveBeenCalledWith(project.id, {
        acceptance_date: '2026-05-17',
        accepted_booking_ids: [1],
        reverted_booking_ids: [],
      }),
    );
    await waitFor(() =>
      expect(screen.queryByTestId('acceptance-list')).not.toBeInTheDocument(),
    );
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
    renderDialog(project);
    await openModal();

    fireEvent.click(revertButton(2));

    expect(clearMarkButton(2)).toBeInTheDocument();
    expect(row(2)).not.toHaveClass('bg-primary/5');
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
    renderDialog(project);
    await openModal();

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
    renderDialog(project);
    await openModal();

    expect(within(row(1)).queryByRole('button')).not.toBeInTheDocument();
    expect(within(row(2)).queryByRole('button')).not.toBeInTheDocument();
    expect(row(1)).toHaveAttribute('title', 'Эту бронь нельзя принять в этом статусе');
    expect(row(2)).toHaveAttribute('title', 'Эту бронь нельзя принять в этом статусе');
  });

  it('keeps the modal open and shows an error toast when the endpoint fails', async () => {
    const project = makeProject({
      bookings: [makeBooking({ id: 1 })],
    });
    vi.spyOn(projectsService, 'applyAcceptance').mockRejectedValue(
      new Error('Бронь 1 недоступна для отката'),
    );
    renderDialog(project);
    await openModal();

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

  it('calls the service again on retry and closes after a successful submit', async () => {
    const project = makeProject({ bookings: [makeBooking({ id: 1 })] });
    const applySpy = vi
      .spyOn(projectsService, 'applyAcceptance')
      .mockRejectedValueOnce(new Error('Сервер недоступен'))
      .mockResolvedValueOnce(project);
    renderDialog(project);
    await openModal();

    fireEvent.click(acceptButton(1));
    fireEvent.click(screen.getByRole('button', { name: 'Подтвердить' }));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Сервер недоступен'));
    const submit = screen.getByRole('button', { name: 'Подтвердить' });
    await waitFor(() => expect(submit).toBeEnabled());

    fireEvent.click(submit);

    await waitFor(() => expect(applySpy).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(screen.queryByTestId('acceptance-list')).not.toBeInTheDocument(),
    );
  });

  it('clears marks and search when the modal is closed and reopened', async () => {
    const project = makeProject({
      bookings: [
        makeBooking({ id: 1, equipment_name: 'Камера Sony' }),
        makeBooking({ id: 2, equipment_name: 'Штатив' }),
      ],
    });
    renderDialog(project);
    await openModal();

    fireEvent.click(acceptButton(1));
    const search = screen.getByLabelText('Поиск позиций');
    fireEvent.change(search, { target: { value: 'Штатив' } });
    expect(screen.queryByTestId('acceptance-row-1')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() =>
      expect(screen.queryByTestId('acceptance-list')).not.toBeInTheDocument(),
    );

    await openModal();

    expect(row(1)).toBeInTheDocument();
    expect(acceptButton(1)).toBeInTheDocument();
    expect(screen.getByLabelText('Поиск позиций')).toHaveValue('');
  });

  it('shows the empty-project message when the project has no bookings', async () => {
    const project = makeProject({ bookings: [] });
    renderDialog(project);
    await openModal();

    expect(screen.getByText('В проекте нет позиций')).toBeInTheDocument();
    expect(screen.queryByText('Позиции не найдены')).not.toBeInTheDocument();
    expect(screen.getByTestId('acceptance-open')).toBeInTheDocument();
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
    renderDialog(project);
    await openModal();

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
    renderDialog(project);
    await openModal();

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
    renderDialog(project);
    await openModal();

    expect(row(1)).toHaveClass('bg-amber-500/10');
    expect(within(row(1)).getByText('×5')).toBeInTheDocument();

    fireEvent.click(acceptButton(1));

    expect(row(1)).toHaveClass('bg-amber-500/10');
    expect(row(1)).toHaveClass('ring-primary');
    expect(row(1)).not.toHaveClass('bg-primary/5');
  });

  it('changes the session date from the header chip without closing the modal', async () => {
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
    renderDialog(project);
    await openModal();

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
});
