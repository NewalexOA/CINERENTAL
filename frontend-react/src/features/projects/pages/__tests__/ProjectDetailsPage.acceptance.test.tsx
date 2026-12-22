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
        status: ShipmentStatus.DRAFT,
      },
    ],
    ...overrides,
  };
}

function renderPage(project: Project) {
  vi.spyOn(projectsService, 'getById').mockResolvedValue(project);
  vi.spyOn(projectsService, 'update').mockResolvedValue({
    ...project,
    start_date: '2026-06-01T09:00:00Z',
    end_date: '2026-06-05T12:00:00Z',
  } as never);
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
    expect(screen.getByTestId('shipment-row-1')).toHaveTextContent('Черновик');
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

  it('labels the summary and planned periods in the header', async () => {
    const first = renderPage(
      makeProject({
        summary_start_date: '2026-05-12T09:00:00Z',
        summary_end_date: '2026-05-15T12:00:00Z',
      }),
    );
    const summaryBlock = await screen.findByTestId('project-summary-period');
    expect(summaryBlock).toHaveTextContent('Сводный период:');
    expect(summaryBlock).toHaveTextContent('12.05.2026');
    expect(summaryBlock).toHaveTextContent('15.05.2026');
    const planBlock = screen.getByTestId('project-plan-period');
    expect(planBlock).toHaveTextContent('Плановый период:');
    expect(planBlock).toHaveTextContent('10.05.2026');
    expect(planBlock).toHaveTextContent('17.05.2026');
    first.unmount();

    renderPage(
      makeProject({
        summary_start_date: null,
        summary_end_date: null,
      }),
    );
    const fallbackBlock = await screen.findByTestId('project-plan-period');
    expect(fallbackBlock).toHaveTextContent('Плановый период:');
    expect(fallbackBlock).toHaveTextContent('10.05.2026');
    expect(fallbackBlock).toHaveTextContent('17.05.2026');
    expect(screen.queryByTestId('project-summary-period')).not.toBeInTheDocument();
  });

  it('keeps the summary header when only planned dates are edited', async () => {
    const original = makeProject({
      summary_start_date: '2026-05-12T09:00:00Z',
      summary_end_date: '2026-05-15T12:00:00Z',
    });
    renderPage(original);
    await screen.findByTestId('project-summary-period');
    fireEvent.click(screen.getByLabelText('Редактировать проект'));
    const dialog = await screen.findByRole('dialog');
    const periodInput = within(dialog).getByPlaceholderText('Выберите период');
    fireEvent.change(periodInput, {
      target: { value: '01.06.2026 09:00 - 05.06.2026 12:00' },
    });
    fireEvent.blur(periodInput);
    vi.mocked(projectsService.getById).mockResolvedValue({
      ...original,
      start_date: new Date(2026, 5, 1, 9, 0).toISOString(),
      end_date: new Date(2026, 5, 5, 12, 0).toISOString(),
    } as never);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Сохранить' }));

    await waitFor(() => expect(projectsService.update).toHaveBeenCalledTimes(1));
    const summaryBlock = screen.getByTestId('project-summary-period');
    expect(summaryBlock).toHaveTextContent('Сводный период:');
    expect(summaryBlock).toHaveTextContent('12.05.2026');
    expect(summaryBlock).toHaveTextContent('15.05.2026');
    await waitFor(() => {
      expect(screen.getByTestId('project-plan-period')).toHaveTextContent('01.06.2026');
    });
  });

  it('keeps unsaved notes after navigating to a shipment and back', async () => {
    renderPage(makeProject());
    const notes = await screen.findByPlaceholderText('Добавьте заметки к проекту...');
    fireEvent.change(notes, { target: { value: 'Черновик склада' } });
    fireEvent.click(screen.getByTestId('shipment-row-1'));
    await screen.findByText('shipment route');
    fireEvent.click(screen.getByText('back to project'));
    const restored = await screen.findByPlaceholderText('Добавьте заметки к проекту...');
    await waitFor(() => expect(restored).toHaveValue('Черновик склада'));
  });

  it('edits plan dates without touching shipment or booking dates', async () => {
    renderPage(makeProject());
    await screen.findByText('Проект RENTAL');
    fireEvent.click(screen.getByLabelText('Редактировать проект'));
    const dialog = await screen.findByRole('dialog');
    const periodInput = within(dialog).getByPlaceholderText('Выберите период');
    fireEvent.change(periodInput, {
      target: { value: '01.06.2026 09:00 - 05.06.2026 12:00' },
    });
    fireEvent.blur(periodInput);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Сохранить' }));
    await waitFor(() => expect(projectsService.update).toHaveBeenCalledTimes(1));
    expect(projectsService.update).toHaveBeenCalledWith(
      10,
      expect.objectContaining({
        start_date: new Date(2026, 5, 1, 9, 0).toISOString(),
        end_date: new Date(2026, 5, 5, 12, 0).toISOString(),
      }),
    );
  });
});
