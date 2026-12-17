import { fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import ProjectDetailsPage from '../ProjectDetailsPage';
import { Project, ProjectStatus } from '../../../../types/project';

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
  },
}));

const projectsMock = vi.hoisted(() => ({ getById: vi.fn() }));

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
});
