import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { toast } from 'sonner';
import ProjectDetailsPage from '../ProjectDetailsPage';
import { clientsService } from '../../../../services/clients';
import { projectsService } from '../../../../services/projects';
import { Project, ProjectStatus } from '../../../../types/project';
import { ClientStatus } from '../../../../types/client';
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

const CLIENT_NAMES: Record<number, string> = {
  1: 'Клиент Один',
  2: 'Клиент Два',
};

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

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function renderPage(project: Project = makeProject(), existingClient?: QueryClient) {
  let currentProject = project;
  vi.spyOn(projectsService, 'getById').mockImplementation(async () => currentProject);
  const updateSpy = vi.spyOn(projectsService, 'update').mockImplementation(
    async (_id, data) => {
      currentProject = {
        ...currentProject,
        ...data,
        ...(data.client_id !== undefined
          ? { client_name: CLIENT_NAMES[data.client_id] }
          : {}),
      } as Project;
      return currentProject;
    },
  );
  vi.spyOn(clientsService, 'getAll').mockResolvedValue([
    { id: 1, name: 'Клиент Один', status: ClientStatus.ACTIVE },
    { id: 2, name: 'Клиент Два', status: ClientStatus.ACTIVE },
  ] as never);
  const queryClient =
    existingClient ??
    new QueryClient({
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
  return { ...utils, queryClient, updateSpy };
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

describe('ProjectDetailsPage inline name editing', () => {
  it('saves a changed name on blur only, payload contains only name and caches invalidate', async () => {
    const { updateSpy, queryClient } = renderPage();
    await screen.findByText('Проект RENTAL');
    queryClient.setQueryData(queryKeys.projects.all(), []);
    queryClient.setQueryData(queryKeys.clients.projects(), []);

    fireEvent.click(screen.getByTestId('project-name'));
    const input = screen.getByLabelText('Название проекта');
    fireEvent.change(input, { target: { value: '  Новое имя  ' } });
    expect(updateSpy).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    fireEvent.blur(input);
    await waitFor(() =>
      expect(updateSpy).toHaveBeenCalledWith(10, { name: 'Новое имя' }),
    );
    expect(updateSpy).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('Новое имя')).toBeInTheDocument();
    expect(screen.queryByLabelText('Название проекта')).not.toBeInTheDocument();
    await waitFor(() => {
      expect(queryClient.getQueryState(queryKeys.projects.all())?.isInvalidated).toBe(true);
      expect(queryClient.getQueryState(queryKeys.clients.projects())?.isInvalidated).toBe(
        true,
      );
    });
  });

  it('keeps the project header flat without a tonal panel or accent stripe', async () => {
    const { container } = renderPage();
    await screen.findByText('Проект RENTAL');
    const header = screen.getByTestId('project-name').closest('header');
    expect(header).not.toBeNull();
    expect(header).toHaveClass('@container');
    expect(header?.className).not.toMatch(/bg-muted|border-border|border-l-4/);
    expect(container.querySelector('.border-l-4')).toBeNull();
    expect(container.querySelector('[data-testid="shipment-header-panel"]')).toBeNull();
  });

  it('skips the save for unchanged and empty values and restores the previous name', async () => {
    const { updateSpy } = renderPage();
    await screen.findByText('Проект RENTAL');

    fireEvent.click(screen.getByTestId('project-name'));
    fireEvent.blur(screen.getByLabelText('Название проекта'));
    expect(updateSpy).not.toHaveBeenCalled();
    expect(screen.getByText('Проект RENTAL')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('project-name'));
    const input = screen.getByLabelText('Название проекта');
    fireEvent.change(input, { target: { value: '   ' } });
    fireEvent.blur(input);

    expect(updateSpy).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith('Введите название проекта');
    expect(screen.getByText('Проект RENTAL')).toBeInTheDocument();
    expect(screen.queryByLabelText('Название проекта')).not.toBeInTheDocument();
  });

  it('locks the field while saving and restores the previous name with a toast on error', async () => {
    const { updateSpy } = renderPage();
    await screen.findByText('Проект RENTAL');
    const pending = deferred<Project>();
    updateSpy.mockReturnValueOnce(pending.promise);

    fireEvent.click(screen.getByTestId('project-name'));
    const input = screen.getByLabelText('Название проекта');
    fireEvent.change(input, { target: { value: 'Несохранённое имя' } });
    fireEvent.blur(input);

    await waitFor(() =>
      expect(updateSpy).toHaveBeenCalledWith(10, { name: 'Несохранённое имя' }),
    );
    expect(screen.getByTestId('project-name-saving')).toBeInTheDocument();
    expect(input).toBeDisabled();

    await act(async () => {
      pending.reject(new Error('Сервер отклонил обновление'));
    });

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Сервер отклонил обновление'),
    );
    expect(await screen.findByText('Проект RENTAL')).toBeInTheDocument();
    expect(screen.queryByText('Несохранённое имя')).not.toBeInTheDocument();
  });

  it('cancels editing on Escape without saving', async () => {
    const { updateSpy } = renderPage();
    await screen.findByText('Проект RENTAL');

    fireEvent.click(screen.getByTestId('project-name'));
    const input = screen.getByLabelText('Название проекта');
    fireEvent.change(input, { target: { value: 'Черновик' } });
    fireEvent.keyDown(input, { key: 'Escape' });

    expect(updateSpy).not.toHaveBeenCalled();
    expect(screen.getByText('Проект RENTAL')).toBeInTheDocument();
  });

  it('disables project deletion while a field is being saved', async () => {
    const { updateSpy } = renderPage();
    await screen.findByText('Проект RENTAL');
    const pending = deferred<Project>();
    updateSpy.mockReturnValueOnce(pending.promise);

    fireEvent.click(screen.getByTestId('project-name'));
    const input = screen.getByLabelText('Название проекта');
    fireEvent.change(input, { target: { value: 'Новое имя' } });
    fireEvent.blur(input);
    await waitFor(() => expect(updateSpy).toHaveBeenCalledTimes(1));

    expect(screen.getByLabelText('Удалить проект')).toBeDisabled();
    await act(async () => {
      pending.resolve({ ...makeProject(), name: 'Новое имя' });
    });
    await waitFor(() => expect(screen.getByLabelText('Удалить проект')).toBeEnabled());
  });
});

describe('ProjectDetailsPage inline description editing', () => {
  it('adds a description through click-to-edit and sends only the changed field', async () => {
    const { updateSpy } = renderPage();
    await screen.findByText('Проект RENTAL');

    fireEvent.click(screen.getByTestId('project-description'));
    const textarea = screen.getByLabelText('Описание');
    fireEvent.change(textarea, { target: { value: 'Новое описание' } });
    expect(updateSpy).not.toHaveBeenCalled();
    fireEvent.blur(textarea);

    await waitFor(() =>
      expect(updateSpy).toHaveBeenCalledWith(10, { description: 'Новое описание' }),
    );
    expect(updateSpy).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('Новое описание')).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Описание' })).not.toBeInTheDocument();
  });

  it('restores the previous description when the save fails', async () => {
    const { updateSpy } = renderPage(makeProject({ description: 'Старое описание' }));
    await screen.findByText('Старое описание');
    updateSpy.mockRejectedValueOnce(new Error('Описание не сохранено'));

    fireEvent.click(screen.getByText('Старое описание'));
    const textarea = screen.getByLabelText('Описание');
    fireEvent.change(textarea, { target: { value: 'Новое описание' } });
    fireEvent.blur(textarea);

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Описание не сохранено'),
    );
    expect(await screen.findByText('Старое описание')).toBeInTheDocument();
    expect(screen.queryByText('Новое описание')).not.toBeInTheDocument();
  });

  it('allows clearing an existing description', async () => {
    const { updateSpy } = renderPage(makeProject({ description: 'Описание' }));
    await screen.findByText('Описание');

    fireEvent.click(screen.getByText('Описание'));
    const textarea = screen.getByLabelText('Описание');
    fireEvent.change(textarea, { target: { value: '' } });
    fireEvent.blur(textarea);

    await waitFor(() => expect(updateSpy).toHaveBeenCalledWith(10, { description: '' }));
    expect(await screen.findByText('Добавить описание')).toBeInTheDocument();
  });

  it('renders the description in a full-width card matching the notes card', async () => {
    renderPage(makeProject({ description: 'Текущее описание' }));
    await screen.findByText('Текущее описание');

    const descriptionCard = screen.getByTestId('project-description-card');
    const notesCard = screen.getByTestId('project-notes-card');
    expect(descriptionCard.className).toBe(notesCard.className);
    expect(descriptionCard.className).toContain('bg-card');
    expect(descriptionCard.className).toContain('border');
    expect(descriptionCard.className).toContain('p-3');

    const display = screen.getByTestId('project-description');
    expect(descriptionCard).toContainElement(display);
    expect(display).toHaveClass('w-full');
    expect(display).not.toHaveClass('max-w-3xl');

    fireEvent.click(display);
    const textarea = screen.getByLabelText('Описание');
    expect(descriptionCard).toContainElement(textarea);
    expect(textarea).toHaveClass('w-full');
    expect(textarea).not.toHaveClass('max-w-3xl');
  });
});

describe('ProjectDetailsPage inline notes editing', () => {
  it('saves changed notes on blur and has no save button', async () => {
    const { updateSpy } = renderPage(makeProject({ notes: 'Исходные заметки' }));
    await screen.findByText('Исходные заметки');
    expect(
      screen.queryByRole('button', { name: /Сохранить заметки/ }),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('project-notes'));
    const notes = screen.getByLabelText('Заметки');
    fireEvent.change(notes, { target: { value: 'Новые заметки' } });
    expect(updateSpy).not.toHaveBeenCalled();
    fireEvent.blur(notes);

    await waitFor(() =>
      expect(updateSpy).toHaveBeenCalledWith(10, { notes: 'Новые заметки' }),
    );
    expect(updateSpy).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('Новые заметки')).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Заметки' })).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Сохранить заметки/ }),
    ).not.toBeInTheDocument();
  });

  it('restores the previous notes and reports an error when the save fails', async () => {
    const { updateSpy } = renderPage(makeProject({ notes: 'Старые заметки' }));
    await screen.findByText('Старые заметки');
    updateSpy.mockRejectedValueOnce(new Error('Заметки не сохранены'));

    fireEvent.click(screen.getByTestId('project-notes'));
    const notes = screen.getByLabelText('Заметки');
    fireEvent.change(notes, { target: { value: 'Новые заметки' } });
    fireEvent.blur(notes);

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Ошибка сохранения заметок'),
    );
    expect(await screen.findByText('Старые заметки')).toBeInTheDocument();
    expect(screen.queryByText('Новые заметки')).not.toBeInTheDocument();
  });

  it('allows clearing existing notes and shows the empty state', async () => {
    const { updateSpy } = renderPage(makeProject({ notes: 'Текущие заметки' }));
    await screen.findByText('Текущие заметки');

    fireEvent.click(screen.getByTestId('project-notes'));
    const notes = screen.getByLabelText('Заметки');
    fireEvent.change(notes, { target: { value: '' } });
    fireEvent.blur(notes);

    await waitFor(() => expect(updateSpy).toHaveBeenCalledWith(10, { notes: '' }));
    expect(await screen.findByText('Добавить заметки')).toBeInTheDocument();
  });

  it('keeps an unsaved notes draft when leaving and returning to the page', async () => {
    const first = renderPage(makeProject({ notes: 'Сохранённые заметки' }));
    await screen.findByText('Сохранённые заметки');
    fireEvent.click(screen.getByTestId('project-notes'));
    const notes = screen.getByLabelText('Заметки');
    fireEvent.change(notes, { target: { value: 'Несохранённый черновик' } });
    const queryClient = first.queryClient;
    first.unmount();

    vi.restoreAllMocks();
    renderPage(makeProject({ notes: 'Сохранённые заметки' }), queryClient);
    await screen.findByText('Сохранённые заметки');
    fireEvent.click(screen.getByTestId('project-notes'));
    expect(screen.getByLabelText('Заметки')).toHaveValue('Несохранённый черновик');
  });

  it('drops the notes draft on Escape so reopen and return show the saved value', async () => {
    const first = renderPage(makeProject({ notes: 'Сохранённые заметки' }));
    await screen.findByText('Сохранённые заметки');
    fireEvent.click(screen.getByTestId('project-notes'));
    const notes = screen.getByLabelText('Заметки');
    fireEvent.change(notes, { target: { value: 'Отменённый черновик' } });
    expect(
      first.queryClient.getQueryData(queryKeys.project.noteDraft(10)),
    ).toBe('Отменённый черновик');

    fireEvent.keyDown(notes, { key: 'Escape' });
    expect(await screen.findByText('Сохранённые заметки')).toBeInTheDocument();
    expect(
      first.queryClient.getQueryData(queryKeys.project.noteDraft(10)),
    ).toBeUndefined();

    fireEvent.click(screen.getByTestId('project-notes'));
    expect(screen.getByLabelText('Заметки')).toHaveValue('Сохранённые заметки');
    fireEvent.keyDown(screen.getByLabelText('Заметки'), { key: 'Escape' });

    const queryClient = first.queryClient;
    first.unmount();
    vi.restoreAllMocks();
    renderPage(makeProject({ notes: 'Сохранённые заметки' }), queryClient);
    await screen.findByText('Сохранённые заметки');
    fireEvent.click(screen.getByTestId('project-notes'));
    expect(screen.getByLabelText('Заметки')).toHaveValue('Сохранённые заметки');
  });

  it('clears the notes draft after a successful save and keeps it through projects invalidation', async () => {
    const first = renderPage(makeProject({ notes: 'Старые заметки' }));
    await screen.findByText('Старые заметки');
    fireEvent.click(screen.getByTestId('project-notes'));
    const notes = screen.getByLabelText('Заметки');
    fireEvent.change(notes, { target: { value: 'Новые заметки' } });
    await first.queryClient.invalidateQueries({
      queryKey: queryKeys.projects.all(),
    });
    expect(
      first.queryClient.getQueryState(queryKeys.project.noteDraft(10))?.isInvalidated,
    ).toBe(false);
    expect(
      first.queryClient.getQueryData(queryKeys.project.noteDraft(10)),
    ).toBe('Новые заметки');

    fireEvent.blur(notes);
    await waitFor(() =>
      expect(first.updateSpy).toHaveBeenCalledWith(10, { notes: 'Новые заметки' }),
    );
    await waitFor(() =>
      expect(
        first.queryClient.getQueryData(queryKeys.project.noteDraft(10)),
      ).toBeUndefined(),
    );
    first.unmount();
    vi.restoreAllMocks();
    renderPage(makeProject({ notes: 'Новые заметки' }), first.queryClient);
    await screen.findByText('Новые заметки');
    fireEvent.click(screen.getByTestId('project-notes'));
    expect(screen.getByLabelText('Заметки')).toHaveValue('Новые заметки');
  });
});

describe('ProjectDetailsPage inline client selection', () => {
  it('links to the client card and updates the link after a client change', async () => {
    const { updateSpy } = renderPage();
    await screen.findByText('Проект RENTAL');
    expect(screen.getByTestId('project-client-link')).toHaveAttribute(
      'href',
      '/clients/1',
    );

    fireEvent.click(screen.getByLabelText('Клиент'));
    fireEvent.click(await screen.findByRole('option', { name: /Клиент Два/ }));
    await waitFor(() =>
      expect(updateSpy).toHaveBeenCalledWith(10, { client_id: 2 }),
    );
    await waitFor(() =>
      expect(screen.getByTestId('project-client-link')).toHaveAttribute(
        'href',
        '/clients/2',
      ),
    );
  });

  it('selects a different client immediately and skips the request for the current one', async () => {
    const { updateSpy } = renderPage();
    await screen.findByText('Проект RENTAL');

    fireEvent.click(screen.getByLabelText('Клиент'));
    expect(await screen.findByRole('option', { name: /Клиент Один/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('option', { name: /Клиент Один/ }));
    expect(updateSpy).not.toHaveBeenCalled();

    fireEvent.click(screen.getByLabelText('Клиент'));
    fireEvent.click(await screen.findByRole('option', { name: /Клиент Два/ }));

    await waitFor(() =>
      expect(updateSpy).toHaveBeenCalledWith(10, { client_id: 2 }),
    );
    expect(updateSpy).toHaveBeenCalledTimes(1);
    expect(await screen.findByLabelText('Клиент')).toHaveTextContent('Клиент Два');
    expect(screen.queryByRole('option')).not.toBeInTheDocument();
  });

  it('keeps the previous client and reports an error when the client PATCH fails', async () => {
    const { updateSpy } = renderPage();
    await screen.findByText('Проект RENTAL');
    updateSpy.mockRejectedValueOnce(new Error('Клиент не сохранён'));

    fireEvent.click(screen.getByLabelText('Клиент'));
    fireEvent.click(await screen.findByRole('option', { name: /Клиент Два/ }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Клиент не сохранён'),
    );
    expect(screen.getByLabelText('Клиент')).toHaveTextContent('Клиент Один');
  });

  it('shows client loading and loading-error states in the picker', async () => {
    vi.restoreAllMocks();
    const project = makeProject();
    vi.spyOn(projectsService, 'getById').mockResolvedValue(project);
    vi.spyOn(projectsService, 'update').mockResolvedValue(project);
    vi.spyOn(clientsService, 'getAll').mockReturnValue(new Promise(() => {}));
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    const first = render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/projects/10']}>
          <Routes>
            <Route path="/projects/:id" element={<ProjectDetailsPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await screen.findByText('Проект RENTAL');
    fireEvent.click(screen.getByLabelText('Клиент'));
    expect(await screen.findByTestId('clients-loading')).toBeInTheDocument();
    expect(screen.getByLabelText('Клиент')).toHaveTextContent('Клиент Один');
    first.unmount();

    vi.restoreAllMocks();
    vi.spyOn(projectsService, 'getById').mockResolvedValue(project);
    vi.spyOn(projectsService, 'update').mockResolvedValue(project);
    vi.spyOn(clientsService, 'getAll').mockRejectedValue(new Error('clients down'));
    const secondQueryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    render(
      <QueryClientProvider client={secondQueryClient}>
        <MemoryRouter initialEntries={['/projects/10']}>
          <Routes>
            <Route path="/projects/:id" element={<ProjectDetailsPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await screen.findByText('Проект RENTAL');
    fireEvent.click(screen.getByLabelText('Клиент'));
    expect(await screen.findByTestId('clients-error')).toBeInTheDocument();
    expect(screen.getByLabelText('Клиент')).toHaveTextContent('Клиент Один');
  });
});

describe('ProjectDetailsPage inline period editing', () => {
  it('saves a valid period and restores the previous period on error', async () => {
    const { updateSpy } = renderPage();
    await screen.findByTestId('project-plan-period');

    fireEvent.click(screen.getByTestId('project-plan-period'));
    let periodInput = await screen.findByPlaceholderText('Выберите период');
    fireEvent.change(periodInput, {
      target: { value: '01.06.2026 09:00 - 05.06.2026 12:00' },
    });
    fireEvent.blur(periodInput);
    await waitFor(() =>
      expect(updateSpy).toHaveBeenCalledWith(10, {
        start_date: new Date(2026, 5, 1, 9, 0).toISOString(),
        end_date: new Date(2026, 5, 5, 12, 0).toISOString(),
      }),
    );
    await waitFor(() =>
      expect(screen.getByTestId('project-plan-period')).toHaveTextContent('01.06.2026'),
    );

    updateSpy.mockRejectedValueOnce(new Error('Даты не сохранены'));
    fireEvent.click(screen.getByTestId('project-plan-period'));
    periodInput = await screen.findByPlaceholderText('Выберите период');
    fireEvent.change(periodInput, {
      target: { value: '10.07.2026 09:00 - 12.07.2026 12:00' },
    });
    fireEvent.blur(periodInput);

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Даты не сохранены'));
    expect(screen.getByTestId('project-plan-period')).toHaveTextContent('01.06.2026');
  });

  it('rejects an invalid or incomplete period without calling the API', async () => {
    const { updateSpy } = renderPage();
    await screen.findByTestId('project-plan-period');

    fireEvent.click(screen.getByTestId('project-plan-period'));
    let periodInput = await screen.findByPlaceholderText('Выберите период');
    fireEvent.change(periodInput, {
      target: { value: '20.05.2026 10:00 - 20.05.2026 10:00' },
    });
    fireEvent.blur(periodInput);
    expect(updateSpy).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(
      'Дата окончания должна быть позже даты начала',
    );

    periodInput = await screen.findByPlaceholderText('Выберите период');
    fireEvent.change(periodInput, { target: { value: '21.05.2026 10:00' } });
    fireEvent.blur(periodInput);
    expect(updateSpy).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith('Некорректный формат даты');
    expect(screen.getByTestId('project-plan-period')).toHaveTextContent('10.05.2026');
  });

  it('skips the request for an unchanged period and clears the period explicitly', async () => {
    const { updateSpy } = renderPage();
    await screen.findByTestId('project-plan-period');

    fireEvent.click(screen.getByTestId('project-plan-period'));
    const periodInput = await screen.findByPlaceholderText('Выберите период');
    fireEvent.blur(periodInput);
    expect(updateSpy).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Очистить период' }));
    await waitFor(() =>
      expect(updateSpy).toHaveBeenCalledWith(10, { start_date: null, end_date: null }),
    );
    expect(await screen.findByText('Период:')).toBeInTheDocument();
    expect(screen.getByText('—')).toBeInTheDocument();
  });
});
