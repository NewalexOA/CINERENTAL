import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { toast } from 'sonner';
import ProjectDetailsPage from '../ProjectDetailsPage';
import { projectsService } from '../../../../services/projects';
import { shipmentsService } from '../../../../services/shipments';
import { Project, ProjectStatus, ShipmentStatus } from '../../../../types/project';
import { queryKeys } from '../../../../lib/queryKeys';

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
    name: 'Проект на удаление',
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
      } as never,
    ],
    shipments: [
      {
        id: 101,
        number: 1,
        name: 'Отгрузка №1',
        contact_client_id: 1,
        contact_client_name: 'Клиент',
        start_date: '2026-05-10T09:00:00Z',
        end_date: '2026-05-17T12:00:00Z',
        status: ShipmentStatus.ACTIVE,
      },
      {
        id: 102,
        number: 2,
        name: 'Отгрузка №2',
        contact_client_id: 1,
        contact_client_name: 'Клиент',
        start_date: '2026-05-12T09:00:00Z',
        end_date: '2026-05-15T12:00:00Z',
        status: ShipmentStatus.CANCELLED,
      },
      {
        id: 103,
        number: 3,
        name: 'Отгрузка №3',
        contact_client_id: 1,
        contact_client_name: 'Клиент',
        start_date: '2026-05-12T09:00:00Z',
        end_date: '2026-05-15T12:00:00Z',
        status: ShipmentStatus.COMPLETED,
      },
    ],
    ...overrides,
  };
}

function renderPage(project: Project) {
  vi.spyOn(projectsService, 'getById').mockResolvedValue(project);
  vi.spyOn(shipmentsService, 'getById').mockResolvedValue({
    bookings: [],
  } as never);
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const utils = render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/projects/10']}>
        <Routes>
          <Route path="/projects/:id" element={<ProjectDetailsPage />} />
          <Route path="/projects" element={<div>projects list</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { ...utils, queryClient };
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

describe('ProjectDetailsPage deletion', () => {
  it('shows the number of shipments to be deleted including completed and cancelled ones', async () => {
    renderPage(makeProject());
    await screen.findByText('Проект на удаление');

    fireEvent.click(screen.getByRole('button', { name: 'Удалить проект' }));
    const dialog = await screen.findByRole('dialog');
    const count = within(dialog).getByTestId('delete-project-shipments-count');
    expect(count).toHaveTextContent('3');
    expect(count).toHaveTextContent('завершённые и отменённые');
  });

  it('clarifies the zero-shipment deletion text', async () => {
    const deleteSpy = vi.spyOn(projectsService, 'delete').mockResolvedValue();
    renderPage(makeProject({ shipments: [], bookings: [] }));
    await screen.findByText('Проект на удаление');

    fireEvent.click(screen.getByRole('button', { name: 'Удалить проект' }));
    const dialog = await screen.findByRole('dialog');
    expect(
      within(dialog).getByTestId('delete-project-shipments-count'),
    ).toHaveTextContent('Отгрузок нет');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Отмена' }));
    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
    );
    expect(deleteSpy).not.toHaveBeenCalled();
  });

  it('deletes the project, removes deleted keys, invalidates hidden position histories and navigates', async () => {
    const deleteSpy = vi.spyOn(projectsService, 'delete').mockResolvedValue();
    const { queryClient } = renderPage(makeProject());
    vi.spyOn(shipmentsService, 'getById').mockImplementation(
      async (_projectId: number, shipmentId: number) =>
        ({
          bookings: shipmentId === 103 ? [{ equipment_id: 555 }] : [],
        }) as never,
    );
    const removeSpy = vi.spyOn(queryClient, 'removeQueries');
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
    await screen.findByText('Проект на удаление');

    fireEvent.click(screen.getByRole('button', { name: 'Удалить проект' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByTestId('confirm-delete-project'));

    await waitFor(() => expect(deleteSpy).toHaveBeenCalledWith(10));
    expect(await screen.findByText('projects list')).toBeInTheDocument();
    const removedKeys = removeSpy.mock.calls.map(
      (call) => (call[0] as { queryKey: unknown[] }).queryKey,
    );
    expect(removedKeys).toContainEqual(queryKeys.project.detail(10));
    expect(removedKeys).toContainEqual(queryKeys.shipments.list(10));
    expect(removedKeys).toContainEqual(queryKeys.shipment.detail(10));
    expect(removedKeys).toContainEqual(queryKeys.shipment.bookingsAll(10));
    const invalidatedKeys = invalidateSpy.mock.calls.map(
      (call) => (call[0] as { queryKey: unknown[] }).queryKey,
    );
    expect(invalidatedKeys).toContainEqual(queryKeys.projects.all());
    expect(invalidatedKeys).not.toContainEqual(queryKeys.project.detail(10));
    expect(invalidatedKeys).toContainEqual(queryKeys.bookings.all());
    expect(invalidatedKeys).toContainEqual(queryKeys.clients.projects());
    expect(invalidatedKeys).toContainEqual(queryKeys.equipment.history(100));
    expect(invalidatedKeys).toContainEqual(queryKeys.equipment.detail(100));
    // Position of a completed shipment hidden from project.bookings.
    expect(invalidatedKeys).toContainEqual(queryKeys.equipment.history(555));
    expect(invalidatedKeys).toContainEqual(queryKeys.equipment.detail(555));
  });

  it('does not delete a project when the confirmation is cancelled', async () => {
    const deleteSpy = vi.spyOn(projectsService, 'delete').mockResolvedValue();
    renderPage(makeProject());
    await screen.findByText('Проект на удаление');

    fireEvent.click(screen.getByRole('button', { name: 'Удалить проект' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Отмена' }));
    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
    );
    expect(deleteSpy).not.toHaveBeenCalled();
  });

  it('shows the backend error message and keeps the dialog open on failure', async () => {
    vi.spyOn(projectsService, 'delete').mockRejectedValue(
      new Error('Сервер: проект нельзя удалить'),
    );
    renderPage(makeProject());
    await screen.findByText('Проект на удаление');

    fireEvent.click(screen.getByRole('button', { name: 'Удалить проект' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByTestId('confirm-delete-project'));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Сервер: проект нельзя удалить'),
    );
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    const confirm = within(dialog).getByTestId('confirm-delete-project');
    expect(confirm).toBeEnabled();
    expect(confirm).toHaveTextContent('Удалить');
  });

  it('blocks closing the dialog while deletion is pending', async () => {
    let resolveDelete: () => void = () => {};
    const pending = new Promise<void>((resolve) => {
      resolveDelete = resolve;
    });
    const deleteSpy = vi
      .spyOn(projectsService, 'delete')
      .mockReturnValue(pending);
    renderPage(makeProject());
    await screen.findByText('Проект на удаление');

    fireEvent.click(screen.getByRole('button', { name: 'Удалить проект' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByTestId('confirm-delete-project'));

    await waitFor(() =>
      expect(deleteSpy).toHaveBeenCalledWith(10),
    );
    const confirm = within(dialog).getByTestId('confirm-delete-project');
    expect(confirm).toBeDisabled();
    expect(confirm).toHaveTextContent('Удаление...');
    const cancel = within(dialog).getByRole('button', { name: 'Отмена' });
    expect(cancel).toBeDisabled();
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    fireEvent.click(cancel);
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    resolveDelete();
    expect(await screen.findByText('projects list')).toBeInTheDocument();
  });
});
