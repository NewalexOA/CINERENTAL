import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import ProjectDetailsPage from '../ProjectDetailsPage';
import { projectsService } from '../../../../services/projects';
import { Project, ProjectStatus, ShipmentStatus } from '../../../../types/project';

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

function makeProject(overrides: Partial<Project> = {}): Project {
  return {
    id: 10,
    name: 'Проект RENTAL',
    client_id: 1,
    client_name: 'Клиент',
    start_date: '2026-05-10T09:00:00Z',
    end_date: '2026-05-17T12:00:00Z',
    status: ProjectStatus.ACTIVE,
    bookings: [
      {
        id: 700,
        project_id: 10,
        shipment_id: 102,
        client_id: 1,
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
    ],
    shipments: [
      {
        id: 102,
        number: 2,
        name: 'Отгрузка №2',
        contact_client_id: 1,
        contact_client_name: 'Клиент',
        start_date: '2026-05-12T09:00:00Z',
        end_date: '2026-05-15T12:00:00Z',
        status: ShipmentStatus.ACTIVE,
      },
      {
        id: 101,
        number: 1,
        name: 'Отгрузка №1',
        contact_client_id: 1,
        contact_client_name: 'Клиент',
        start_date: '2026-05-10T09:00:00Z',
        end_date: '2026-05-17T12:00:00Z',
        status: ShipmentStatus.BOOKED,
      },
    ],
    ...overrides,
  };
}

function renderPage(project: Project) {
  let currentProject = project;
  vi.spyOn(projectsService, 'getById').mockImplementation(async () => currentProject);
  vi.spyOn(projectsService, 'update').mockImplementation(async (_id, data) => {
    currentProject = { ...currentProject, ...data } as Project;
    return currentProject;
  });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/projects/10']}>
        <Routes>
          <Route path="/projects/:id" element={<ProjectDetailsPage />} />
          <Route path="/projects/:id/shipments/new" element={<div>new shipment route</div>} />
          <Route
            path="/projects/:id/shipments/:shipmentId"
            element={
              <div>
                <div>shipment route</div>
                <Link to="/projects/10">back to project</Link>
              </div>
            }
          />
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

describe('ProjectDetailsPage — shipments card', () => {
  it('shows project details and shipments sorted by number without equipment table', async () => {
    renderPage(makeProject());
    await screen.findByText('Проект RENTAL');
    const cards = screen.getByTestId('project-shipments');
    const rows = within(cards).getAllByTestId(/shipment-row-/);
    expect(rows.map((row) => row.getAttribute('data-testid'))).toEqual([
      'shipment-row-1',
      'shipment-row-2',
    ]);
    expect(screen.getByTestId('shipment-row-1')).toHaveTextContent('Отгрузка №1');
    expect(screen.getByTestId('shipment-row-1')).toHaveTextContent('Клиент');
    expect(screen.getByTestId('shipment-row-1')).toHaveTextContent('10.05.2026 – 17.05.2026');
    expect(screen.getByTestId('shipment-row-1')).toHaveTextContent('Бронь');
    expect(screen.getByTestId('shipment-row-2')).toHaveTextContent('Активен');
    // Equipment table is not rendered on the project card.
    expect(screen.queryByText('Камера Sony')).not.toBeInTheDocument();
    expect(screen.queryByTestId('add-equipment-open')).not.toBeInTheDocument();
    expect(screen.queryByTestId('acceptance-open')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Печать проекта')).not.toBeInTheDocument();
  });

  it('navigates to the shipment page when a shipment row is clicked', async () => {
    renderPage(makeProject());
    const row = await screen.findByTestId('shipment-row-2');
    fireEvent.click(row);
    expect(await screen.findByText('shipment route')).toBeInTheDocument();
  });

  it('navigates to the new shipment form from «Создать отгрузку»', async () => {
    renderPage(makeProject());
    await screen.findByText('Проект RENTAL');
    fireEvent.click(screen.getByTestId('create-shipment-open'));
    expect(await screen.findByText('new shipment route')).toBeInTheDocument();
  });

  it('shows — for null planned dates and an empty shipments list', async () => {
    renderPage(makeProject({ start_date: null, end_date: null, shipments: [] }));
    await screen.findByText('Период:');
    expect(screen.getByText('—')).toBeInTheDocument();
    expect(screen.getByText('Отгрузок пока нет')).toBeInTheDocument();
  });

  it('labels the planned period in the header and has no summary period', async () => {
    renderPage(makeProject());
    const planBlock = await screen.findByTestId('project-plan-period');
    expect(planBlock).toHaveTextContent('Плановый период:');
    expect(planBlock).toHaveTextContent('10.05.2026');
    expect(planBlock).toHaveTextContent('17.05.2026');
    expect(screen.queryByTestId('project-summary-period')).not.toBeInTheDocument();
    expect(screen.queryByText(/Сводный период/)).not.toBeInTheDocument();
  });

  it('does not render the «Редактировать» button or an edit dialog', async () => {
    renderPage(makeProject());
    await screen.findByText('Проект RENTAL');
    expect(screen.queryByRole('button', { name: /Редактировать/ })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Редактировать проект')).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('saves a changed plan period inline and refreshes the displayed dates', async () => {
    renderPage(makeProject());
    fireEvent.click(await screen.findByTestId('project-plan-period'));
    const periodInput = await screen.findByPlaceholderText('Выберите период');
    fireEvent.change(periodInput, {
      target: { value: '01.06.2026 09:00 - 05.06.2026 12:00' },
    });
    fireEvent.blur(periodInput);

    await waitFor(() => expect(projectsService.update).toHaveBeenCalledTimes(1));
    expect(projectsService.update).toHaveBeenCalledWith(10, {
      start_date: new Date(2026, 5, 1, 9, 0).toISOString(),
      end_date: new Date(2026, 5, 5, 12, 0).toISOString(),
    });
    await waitFor(() => {
      expect(screen.getByTestId('project-plan-period')).toHaveTextContent('01.06.2026');
    });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('saves notes on blur before navigating to a shipment and keeps them on return', async () => {
    renderPage(makeProject());
    fireEvent.click(await screen.findByTestId('project-notes'));
    const notes = await screen.findByPlaceholderText('Добавьте заметки к проекту...');
    fireEvent.change(notes, { target: { value: 'Черновик склада' } });
    fireEvent.blur(notes);
    await waitFor(() =>
      expect(projectsService.update).toHaveBeenCalledWith(10, { notes: 'Черновик склада' }),
    );
    expect(await screen.findByText('Черновик склада')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('shipment-row-1'));
    await screen.findByText('shipment route');
    fireEvent.click(screen.getByText('back to project'));
    expect(await screen.findByText('Черновик склада')).toBeInTheDocument();
  });

  it('sends only the changed plan dates without touching shipment or booking fields', async () => {
    renderPage(makeProject());
    fireEvent.click(await screen.findByTestId('project-plan-period'));
    const periodInput = await screen.findByPlaceholderText('Выберите период');
    fireEvent.change(periodInput, {
      target: { value: '01.06.2026 09:00 - 05.06.2026 12:00' },
    });
    fireEvent.blur(periodInput);

    await waitFor(() => expect(projectsService.update).toHaveBeenCalledTimes(1));
    expect(projectsService.update).toHaveBeenCalledWith(10, {
      start_date: new Date(2026, 5, 1, 9, 0).toISOString(),
      end_date: new Date(2026, 5, 5, 12, 0).toISOString(),
    });
  });
});
