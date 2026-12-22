import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import ProjectDetailsPage from '../ProjectDetailsPage';
import { bookingsService } from '../../../../services/bookings';
import { Project, ProjectStatus, ShipmentStatus } from '../../../../types/project';

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
  },
}));

const projectsMock = vi.hoisted(() => ({ getById: vi.fn(), update: vi.fn() }));

vi.mock('../../../../services/projects', () => ({
  projectsService: projectsMock,
}));

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}

function makeProject(status: ProjectStatus): Project {
  return {
    id: 10,
    name: `Проект ${status}`,
    client_id: 1,
    client_name: 'Клиент',
    start_date: '2026-05-10T09:00:00Z',
    end_date: '2026-05-17T12:00:00Z',
    status,
    bookings: [],
    shipments: [
      {
        id: 101,
        number: 1,
        name: 'Отгрузка №1',
        contact_client_id: 1,
        contact_client_name: 'Клиент',
        start_date: '2026-05-10T09:00:00Z',
        end_date: '2026-05-17T12:00:00Z',
        status: ShipmentStatus.DRAFT,
      },
    ],
  };
}

function renderPage(project: Project) {
  projectsMock.getById.mockResolvedValue(project);

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/projects/10']}>
        <Routes>
          <Route path="/projects/:id" element={<ProjectDetailsPage />} />
          <Route path="/projects/:id/acceptance" element={<div>acceptance route</div>} />
          <Route path="/projects/:id/add-equipment" element={<Link to="/projects/10">add equipment route</Link>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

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

describe('ProjectDetailsPage — acceptance entry', () => {
  it('navigates to the acceptance route from the «Принять» button', async () => {
    renderPage(makeProject(ProjectStatus.ACTIVE));

    const button = await screen.findByTestId('acceptance-open');
    expect(button).toHaveTextContent('Принять');

    fireEvent.click(button);

    expect(await screen.findByText('acceptance route')).toBeInTheDocument();
  });

  it('hides the «Принять» button for projects that cannot be accepted', async () => {
    renderPage(makeProject(ProjectStatus.DRAFT));

    await screen.findByText('Проект DRAFT');
    expect(screen.queryByTestId('acceptance-open')).not.toBeInTheDocument();
  });
});

describe('ProjectDetailsPage — add equipment entry', () => {
  it('navigates to the add-equipment route from the «+ Добавить» button', async () => {
    renderPage(makeProject(ProjectStatus.ACTIVE));

    const button = await screen.findByTestId('add-equipment-open');
    expect(button).toHaveTextContent('Добавить');

    const notes = screen.getByPlaceholderText('Добавьте заметки к проекту...');
    fireEvent.change(notes, { target: { value: 'Черновик склада' } });
    fireEvent.click(button);

    fireEvent.click(await screen.findByText('add equipment route'));
    expect(await screen.findByPlaceholderText('Добавьте заметки к проекту...')).toHaveValue('Черновик склада');
  });

  it('shows — for null planned dates and disables add without a shipment', async () => {
    renderPage({
      ...makeProject(ProjectStatus.ACTIVE),
      start_date: null,
      end_date: null,
      shipments: [],
    });

    await screen.findByText('Период:');
    expect(screen.getByText('—')).toBeInTheDocument();
    const add = screen.getByTestId('add-equipment-open');
    expect(add).toBeDisabled();
    expect(screen.getByText('Создайте отгрузку')).toBeInTheDocument();
    expect(screen.getByText('Отгрузок пока нет')).toBeInTheDocument();
  });

  it('lists the project shipment with its contact and period', async () => {
    renderPage(makeProject(ProjectStatus.ACTIVE));

    expect(await screen.findByTestId('shipment-row-1')).toHaveTextContent('Отгрузка №1');
    expect(screen.getByTestId('shipment-row-1')).toHaveTextContent('Клиент');
    expect(screen.getByTestId('shipment-row-1')).toHaveTextContent('10.05.2026 – 17.05.2026');
    expect(screen.getByTestId('add-equipment-open')).toBeEnabled();
  });

  it('edits plan dates without cascading to booking dates', async () => {
    const project = makeProject(ProjectStatus.ACTIVE);
    project.bookings = [
      {
        id: 700,
        project_id: project.id,
        shipment_id: 101,
        client_id: project.client_id,
        equipment_id: 100,
        start_date: '2026-05-10T09:00:00Z',
        end_date: '2026-05-17T12:00:00Z',
        actual_return_date: null,
        quantity: 1,
        total_amount: 0,
        booking_status: 'ACTIVE',
        payment_status: 'PENDING',
        created_at: '2026-05-01T09:00:00Z',
        updated_at: '2026-05-01T09:00:00Z',
        equipment_name: 'Камера Sony',
        client_name: 'Клиент',
        barcode: 'BC-1',
        category_name: 'Камеры',
      } as never,
    ];
    projectsMock.update.mockResolvedValue({
      ...project,
      start_date: '2026-06-01T09:00:00Z',
      end_date: '2026-06-05T12:00:00Z',
    });
    const bookingUpdate = vi.spyOn(bookingsService, 'update');
    renderPage(project);

    await screen.findByText('Проект ACTIVE');
    fireEvent.click(screen.getByLabelText('Редактировать проект'));

    const dialog = await screen.findByRole('dialog');
    const periodInput = within(dialog).getByPlaceholderText('Выберите период');
    fireEvent.change(periodInput, {
      target: { value: '01.06.2026 09:00 - 05.06.2026 12:00' },
    });
    fireEvent.blur(periodInput);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Сохранить' }));

    await waitFor(() => expect(projectsMock.update).toHaveBeenCalledTimes(1));
    expect(projectsMock.update).toHaveBeenCalledWith(
      10,
      expect.objectContaining({
        start_date: new Date(2026, 5, 1, 9, 0).toISOString(),
        end_date: new Date(2026, 5, 5, 12, 0).toISOString(),
      }),
    );
    expect(bookingUpdate).not.toHaveBeenCalled();
  });

  it('renders null plan dates with a shipment without throwing', async () => {
    renderPage({
      ...makeProject(ProjectStatus.ACTIVE),
      start_date: null,
      end_date: null,
    });

    await screen.findByText('Проект ACTIVE');
    expect(screen.getByText('—')).toBeInTheDocument();
    expect(screen.getByTestId('shipment-row-1')).toHaveTextContent('10.05.2026 – 17.05.2026');
  });
});
