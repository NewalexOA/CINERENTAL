import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { toast } from 'sonner';
import ProjectDetailsPage from '../ProjectDetailsPage';
import { clientsService } from '../../../../services/clients';
import { projectsService } from '../../../../services/projects';
import {
  Project,
  ProjectStatus,
  ShipmentStatus,
  ShipmentSummary,
} from '../../../../types/project';
import { ClientStatus } from '../../../../types/client';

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

const COMPLETION_ERROR = 'Нельзя завершить проект: есть незавершённые отгрузки';

function makeShipment(overrides: Partial<ShipmentSummary> = {}): ShipmentSummary {
  return {
    id: 100,
    number: 1,
    name: 'Отгрузка №1',
    contact_client_id: 1,
    contact_client_name: 'Клиент Один',
    start_date: '2026-05-10T09:00:00Z',
    end_date: '2026-05-12T12:00:00Z',
    status: ShipmentStatus.BOOKED,
    ...overrides,
  };
}

function makeProject(overrides: Partial<Project> = {}): Project {
  return {
    id: 10,
    name: 'Проект RENTAL',
    description: '',
    client_id: 1,
    client_name: 'Клиент Один',
    start_date: '2026-05-10T09:00:00Z',
    end_date: '2026-05-17T12:00:00Z',
    status: ProjectStatus.ACTIVE,
    bookings: [],
    shipments: [],
    ...overrides,
  };
}

function renderPage(project: Project = makeProject()) {
  let currentProject = project;
  vi.spyOn(projectsService, 'getById').mockImplementation(async () => currentProject);
  const updateSpy = vi.spyOn(projectsService, 'update').mockImplementation(
    async (_id, data) => {
      currentProject = { ...currentProject, ...data } as Project;
      return currentProject;
    },
  );
  vi.spyOn(clientsService, 'getAll').mockResolvedValue([
    { id: 1, name: 'Клиент Один', status: ClientStatus.ACTIVE },
  ] as never);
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
  return { ...utils, updateSpy };
}

function openStatusSelect() {
  const trigger = screen.getByLabelText('Статус проекта');
  if (!trigger.hasPointerCapture) trigger.hasPointerCapture = () => false;
  if (!trigger.releasePointerCapture) {
    trigger.releasePointerCapture = () => undefined;
  }
  fireEvent.pointerDown(trigger);
  fireEvent.click(trigger);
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

describe('ProjectDetailsPage status select', () => {
  it('shows Хвосты and switches manually between TAILS and ACTIVE', async () => {
    const { updateSpy } = renderPage();
    await screen.findByText('Проект RENTAL');

    openStatusSelect();
    expect(await screen.findByRole('option', { name: 'Хвосты' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('option', { name: 'Хвосты' }));

    await waitFor(() =>
      expect(updateSpy).toHaveBeenCalledWith(10, { status: ProjectStatus.TAILS }),
    );
    expect(toast.success).toHaveBeenCalledWith('Статус обновлен', { duration: 2000 });
    expect(await screen.findByText('Хвосты')).toBeInTheDocument();

    openStatusSelect();
    fireEvent.click(await screen.findByRole('option', { name: 'Активен' }));
    await waitFor(() =>
      expect(updateSpy).toHaveBeenCalledWith(10, { status: ProjectStatus.ACTIVE }),
    );
  });

  it.each([ShipmentStatus.BOOKED, ShipmentStatus.ACTIVE, ShipmentStatus.OVERDUE])(
    'disables COMPLETED and explains it for an unfinished %s shipment',
    async (status) => {
      renderPage(makeProject({ shipments: [makeShipment({ status })] }));
      await screen.findByText('Проект RENTAL');

      openStatusSelect();
      const option = await screen.findByRole('option', { name: /Завершен/ });
      expect(option).toHaveAttribute('aria-disabled', 'true');
      expect(option).toHaveAttribute('title', COMPLETION_ERROR);
      expect(option).toHaveTextContent('есть незавершённые отгрузки');
    },
  );

  it.each([ShipmentStatus.BOOKED, ShipmentStatus.ACTIVE, ShipmentStatus.OVERDUE])(
    'keeps TAILS, ACTIVE and CANCELLED available with an unfinished %s shipment and sends TAILS',
    async (status) => {
      const { updateSpy } = renderPage(
        makeProject({ shipments: [makeShipment({ status })] }),
      );
      await screen.findByText('Проект RENTAL');

      openStatusSelect();
      for (const label of ['Хвосты', 'Активен', 'Отменен']) {
        const option = await screen.findByRole('option', { name: label });
        expect(option).not.toHaveAttribute('aria-disabled', 'true');
      }
      fireEvent.click(screen.getByRole('option', { name: 'Хвосты' }));

      await waitFor(() =>
        expect(updateSpy).toHaveBeenCalledWith(10, {
          status: ProjectStatus.TAILS,
        }),
      );
    },
  );

  it('keeps COMPLETED available when resaving an already completed project with a live shipment', async () => {
    renderPage(
      makeProject({
        status: ProjectStatus.COMPLETED,
        shipments: [makeShipment({ status: ShipmentStatus.ACTIVE })],
      }),
    );
    await screen.findByText('Проект RENTAL');

    openStatusSelect();
    const option = await screen.findByRole('option', { name: 'Завершен' });
    expect(option).not.toHaveAttribute('aria-disabled', 'true');
    expect(option).not.toHaveTextContent('есть незавершённые отгрузки');
    expect(option).not.toHaveAttribute('title');
  });

  it('allows choosing COMPLETED when shipments are completed or cancelled', async () => {
    const { updateSpy } = renderPage(
      makeProject({
        shipments: [
          makeShipment({ id: 1, status: ShipmentStatus.COMPLETED }),
          makeShipment({ id: 2, number: 2, status: ShipmentStatus.CANCELLED }),
        ],
      }),
    );
    await screen.findByText('Проект RENTAL');

    openStatusSelect();
    const option = await screen.findByRole('option', { name: 'Завершен' });
    expect(option).not.toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(option);

    await waitFor(() =>
      expect(updateSpy).toHaveBeenCalledWith(10, {
        status: ProjectStatus.COMPLETED,
      }),
    );
  });

  it('shows the backend error when completion is rejected', async () => {
    const { updateSpy } = renderPage();
    await screen.findByText('Проект RENTAL');
    updateSpy.mockRejectedValueOnce(new Error(COMPLETION_ERROR));

    openStatusSelect();
    fireEvent.click(await screen.findByRole('option', { name: 'Завершен' }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(COMPLETION_ERROR),
    );
    expect(screen.getByLabelText('Статус проекта')).toHaveTextContent('Активен');
  });
});
