import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { categoriesService } from '@/services/categories';
import CategoriesPage from '../CategoriesPage';

const optics = { id: 7, name: 'Оптика', equipment_count: 2, show_in_print_overview: false };

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><CategoriesPage /></QueryClientProvider>);
  return userEvent.setup();
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  vi.spyOn(categoriesService, 'getAllWithCount').mockResolvedValue([optics]);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('CategoriesPage', () => {
  it('retries a failed load and cancels creation without saving a draft', async () => {
    vi.mocked(categoriesService.getAllWithCount).mockRejectedValueOnce(new Error('offline'));
    const create = vi.spyOn(categoriesService, 'create').mockResolvedValue(optics);
    const user = renderPage();
    await user.click(await screen.findByRole('button', { name: 'Повторить' }));
    await user.click(await screen.findByRole('button', { name: 'Добавить категорию' }));
    await user.type(screen.getByLabelText(/Название/), 'Черновик');
    await user.click(screen.getByRole('button', { name: 'Отмена' }));
    expect(screen.getByText('Выберите категорию')).toBeInTheDocument();
    expect(create).not.toHaveBeenCalled();
  });

  it('keeps the parent and draft after a failed create, then selects the new child', async () => {
    const child = { id: 8, name: 'Зум', parent_id: optics.id };
    const create = vi.spyOn(categoriesService, 'create')
      .mockRejectedValueOnce(new Error('Имя уже занято'))
      .mockResolvedValueOnce(child);
    const user = renderPage();
    await user.click(await screen.findByRole('button', { name: 'Добавить подкатегорию' }));
    const submit = screen.getByRole('button', { name: 'Создать' });
    await user.click(submit);
    expect(await screen.findByRole('alert')).toHaveTextContent('Название обязательно');
    expect(create).not.toHaveBeenCalled();
    const name = screen.getByLabelText(/Название/);
    await user.type(name, 'Зум');
    await user.click(submit);
    expect(await screen.findByText('Имя уже занято')).toBeInTheDocument();
    expect(name).toHaveValue('Зум');
    vi.mocked(categoriesService.getAllWithCount).mockResolvedValue([optics, child]);
    await user.click(submit);
    expect(await screen.findByText('ID: 8')).toBeInTheDocument();
    expect(create).toHaveBeenLastCalledWith({
      name: 'Зум', parent_id: optics.id, description: undefined, show_in_print_overview: true,
    });
    expect(screen.queryByText('Имя уже занято')).not.toBeInTheDocument();
  });

  it('updates the chosen category and only deletes it after confirmation', async () => {
    const update = vi.spyOn(categoriesService, 'update').mockResolvedValue(optics);
    const remove = vi.spyOn(categoriesService, 'delete').mockResolvedValue(undefined);
    const user = renderPage();
    await user.click(await screen.findByRole('button', { name: /Оптика/ }));
    screen.getByLabelText('Описание').focus();
    await user.keyboard('Кино');
    await user.click(screen.getByRole('button', { name: 'Сохранить' }));
    await waitFor(() => expect(update).toHaveBeenCalledWith(optics.id, {
      name: 'Оптика', description: 'Кино', parent_id: null, show_in_print_overview: false,
    }));
    await user.click(screen.getByRole('button', { name: 'Удалить' }));
    const dialog = within(screen.getByRole('alertdialog'));
    expect(dialog.getByText(/В этой категории 2/)).toBeInTheDocument();
    expect(remove).not.toHaveBeenCalled();
    await user.click(dialog.getByRole('button', { name: 'Удалить' }));
    expect(await screen.findByText('Выберите категорию')).toBeInTheDocument();
    expect(remove).toHaveBeenCalledWith(optics.id);
  });

  it('omits the equipment warning for an empty category and allows cancelling deletion', async () => {
    vi.mocked(categoriesService.getAllWithCount).mockResolvedValue([{ ...optics, equipment_count: 0 }]);
    const remove = vi.spyOn(categoriesService, 'delete').mockResolvedValue(undefined);
    const user = renderPage();
    await user.click(await screen.findByRole('button', { name: /Оптика/ }));
    await user.click(screen.getByRole('button', { name: 'Удалить' }));
    const dialog = screen.getByRole('alertdialog');
    expect(dialog).toHaveAccessibleDescription('Вы уверены, что хотите удалить категорию "Оптика"?');
    await user.click(within(dialog).getByRole('button', { name: 'Отмена' }));
    expect(remove).not.toHaveBeenCalled();
    expect(screen.getByText('ID: 7')).toBeInTheDocument();
  });
});
