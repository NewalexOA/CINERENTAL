import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { toast } from 'sonner';

import NewProjectPage from '../NewProjectPage';
import { ProjectStatus } from '../../../../types/project';
import { queryKeys } from '../../../../lib/queryKeys';

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
  },
}));

const routerMock = vi.hoisted(() => ({ navigate: vi.fn() }));

vi.mock('react-router-dom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router-dom')>();
  return {
    ...actual,
    useNavigate: () => routerMock.navigate,
  };
});

const projectsMock = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock('../../../../services/projects', () => ({
  projectsService: projectsMock,
}));

const clientsMock = vi.hoisted(() => ({ getAll: vi.fn() }));
vi.mock('../../../../services/clients', () => ({
  clientsService: clientsMock,
}));

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}

beforeAll(() => {
  globalThis.ResizeObserver = ResizeObserverStub as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView = () => {};
});

beforeEach(() => {
  vi.clearAllMocks();
  clientsMock.getAll.mockResolvedValue([
    { id: 1, name: 'Test Client', status: 'ACTIVE' },
    { id: 2, name: 'Archived Client', status: 'ARCHIVED' },
  ]);
  projectsMock.create.mockResolvedValue({ id: 42 });
});

afterEach(() => {
  vi.restoreAllMocks();
});

function renderPage(initialState?: unknown) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const entry =
    initialState === undefined
      ? '/projects/new'
      : { pathname: '/projects/new', state: initialState };
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[entry]}>
        <NewProjectPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { queryClient };
}

async function fillNameAndClient() {
  fireEvent.change(screen.getByPlaceholderText('Например: Съемка клипа'), {
    target: { value: 'Съёмка ролика' },
  });
  await waitFor(() => expect(clientsMock.getAll).toHaveBeenCalled());
  fireEvent.click(screen.getByRole('combobox'));
  fireEvent.click(await screen.findByText('Test Client'));
}

describe('NewProjectPage — simplified project creation', () => {
  it('renders only project fields without equipment cart or picker', async () => {
    renderPage();
    await waitFor(() => expect(clientsMock.getAll).toHaveBeenCalled());

    expect(screen.getByText('Название проекта *')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Выберите период')).toBeInTheDocument();
    expect(screen.getByLabelText('Описание')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Создать проект/ })).toBeInTheDocument();

    expect(screen.queryByText(/Корзина/)).not.toBeInTheDocument();
    expect(screen.queryByText('Добавить оборудование')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Применить даты ко всем/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('offers only active clients for the main client field', async () => {
    renderPage();
    await waitFor(() => expect(clientsMock.getAll).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('combobox'));

    expect(await screen.findByText('Test Client')).toBeInTheDocument();
    expect(screen.queryByText('Archived Client')).not.toBeInTheDocument();
  });

  it('creates a project without plan dates, equipment or bookings and navigates to the project', async () => {
    const { queryClient } = renderPage();
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
    queryClient.setQueryData(queryKeys.projects.all(), []);
    queryClient.setQueryData(queryKeys.clients.projects(), []);

    await fillNameAndClient();
    fireEvent.click(screen.getByRole('button', { name: /Создать проект/ }));

    await waitFor(() => expect(projectsMock.create).toHaveBeenCalledTimes(1));
    const payload = projectsMock.create.mock.calls[0][0];
    expect(payload).toEqual({
      name: 'Съёмка ролика',
      client_id: 1,
      start_date: null,
      end_date: null,
      description: '',
      status: ProjectStatus.DRAFT,
    });
    expect(payload).not.toHaveProperty('bookings');

    await waitFor(() =>
      expect(routerMock.navigate).toHaveBeenCalledWith('/projects/42'),
    );
    expect(toast.success).toHaveBeenCalledWith('Проект успешно создан');
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: queryKeys.projects.all() });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: queryKeys.clients.projects() });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: queryKeys.project.detail(42) });

    await waitFor(() => {
      expect(queryClient.getQueryState(queryKeys.projects.all())?.isInvalidated).toBe(true);
      expect(queryClient.getQueryState(queryKeys.clients.projects())?.isInvalidated).toBe(true);
    });
  });

  it('sends the project period and description in the create request', async () => {
    renderPage();
    await fillNameAndClient();

    fireEvent.change(screen.getByLabelText('Описание'), {
      target: { value: 'Съёмка клипа на два дня' },
    });
    const periodInput = screen.getByPlaceholderText('Выберите период');
    fireEvent.change(periodInput, {
      target: { value: '10.05.2026 09:00 - 12.05.2026 12:00' },
    });
    fireEvent.blur(periodInput);

    fireEvent.click(screen.getByRole('button', { name: /Создать проект/ }));

    await waitFor(() => expect(projectsMock.create).toHaveBeenCalledTimes(1));
    const payload = projectsMock.create.mock.calls[0][0];
    expect(payload).toEqual({
      name: 'Съёмка ролика',
      client_id: 1,
      start_date: new Date(2026, 4, 10, 9, 0, 0).toISOString(),
      end_date: new Date(2026, 4, 12, 12, 0, 0).toISOString(),
      description: 'Съёмка клипа на два дня',
      status: ProjectStatus.DRAFT,
    });
    expect(payload).not.toHaveProperty('bookings');
  });

  it('rejects a project period whose start is not before its end', async () => {
    renderPage();
    await fillNameAndClient();

    const periodInput = screen.getByPlaceholderText('Выберите период');
    fireEvent.change(periodInput, {
      target: { value: '10.05.2026 09:00 - 10.05.2026 09:00' },
    });
    fireEvent.blur(periodInput);

    fireEvent.click(screen.getByRole('button', { name: /Создать проект/ }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'Дата начала периода должна быть раньше даты окончания',
      ),
    );
    expect(projectsMock.create).not.toHaveBeenCalled();
  });

  it('clears the project period when the period input is emptied', async () => {
    renderPage();
    await fillNameAndClient();

    const periodInput = screen.getByPlaceholderText('Выберите период');
    fireEvent.change(periodInput, {
      target: { value: '10.05.2026 09:00 - 12.05.2026 12:00' },
    });
    fireEvent.blur(periodInput);
    fireEvent.change(periodInput, { target: { value: '' } });
    fireEvent.blur(periodInput);

    fireEvent.click(screen.getByRole('button', { name: /Создать проект/ }));

    await waitFor(() => expect(projectsMock.create).toHaveBeenCalledTimes(1));
    expect(projectsMock.create.mock.calls[0][0]).toEqual({
      name: 'Съёмка ролика',
      client_id: 1,
      start_date: null,
      end_date: null,
      description: '',
      status: ProjectStatus.DRAFT,
    });
  });

  it('pre-fills the project name from the scanner session name when provided', async () => {
    renderPage({ sessionName: '  Смена в павильоне  ' });
    expect(screen.getByPlaceholderText('Например: Съемка клипа')).toHaveValue(
      'Смена в павильоне',
    );
  });

  it('keeps the existing validation error when name or client is empty', async () => {
    renderPage();
    await waitFor(() => expect(clientsMock.getAll).toHaveBeenCalled());

    fireEvent.click(screen.getByRole('button', { name: /Создать проект/ }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Заполните название и основного клиента'),
    );
    expect(projectsMock.create).not.toHaveBeenCalled();
    expect(routerMock.navigate).not.toHaveBeenCalled();
  });

  it('does not submit a partial project period', async () => {
    renderPage();
    await fillNameAndClient();

    const periodInput = screen.getByPlaceholderText('Выберите период');
    fireEvent.change(periodInput, { target: { value: '10.05.2026 09:00' } });
    fireEvent.blur(periodInput);

    fireEvent.click(screen.getByRole('button', { name: /Создать проект/ }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'Укажите обе даты периода проекта или оставьте поле пустым',
      ),
    );
    expect(projectsMock.create).not.toHaveBeenCalled();
  });

  it('disables the submit button and ignores repeated submits while creation is pending', async () => {
    projectsMock.create.mockReturnValueOnce(new Promise(() => {}));
    renderPage();
    await fillNameAndClient();

    fireEvent.click(screen.getByRole('button', { name: /Создать проект/ }));

    await waitFor(() => expect(projectsMock.create).toHaveBeenCalledTimes(1));
    const submitButton = screen.getByRole('button', { name: /Создать проект/ });
    expect(submitButton).toBeDisabled();

    const form = submitButton.closest('form') as HTMLFormElement;
    fireEvent.submit(form);
    expect(projectsMock.create).toHaveBeenCalledTimes(1);
  });

  it('keeps the form values and shows an error when project creation fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    projectsMock.create.mockRejectedValueOnce(new Error('boom'));
    renderPage();
    await fillNameAndClient();

    fireEvent.change(screen.getByLabelText('Описание'), {
      target: { value: 'Описание проекта' },
    });
    const periodInput = screen.getByPlaceholderText('Выберите период') as HTMLInputElement;
    fireEvent.change(periodInput, {
      target: { value: '10.05.2026 09:00 - 12.05.2026 12:00' },
    });
    fireEvent.blur(periodInput);

    fireEvent.click(screen.getByRole('button', { name: /Создать проект/ }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Ошибка при создании проекта'),
    );
    expect(routerMock.navigate).not.toHaveBeenCalled();
    expect(screen.getByPlaceholderText('Например: Съемка клипа')).toHaveValue('Съёмка ролика');
    expect(screen.getByRole('combobox')).toHaveTextContent('Test Client');
    expect(screen.getByLabelText('Описание')).toHaveValue('Описание проекта');
    expect(periodInput.value).toContain('10.05.2026 09:00');
    expect(periodInput.value).toContain('12.05.2026 12:00');
  });
});
