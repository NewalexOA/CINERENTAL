import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Category } from '@/types/category';
import { CategoryFormDialog } from '../CategoryFormDialog';

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('CategoryFormDialog', () => {
  it('blocks an empty name and submits the new subcategory with parent and print flag', async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(
      <CategoryFormDialog
        open
        onOpenChange={vi.fn()}
        parentId={7}
        onSubmit={onSubmit}
      />,
    );

    const submit = screen.getByRole('button', { name: 'Добавить' });
    await user.click(submit);
    expect(await screen.findByText('Название обязательно')).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();

    await user.type(screen.getByLabelText(/Название/), 'Зум');
    await user.click(submit);

    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledExactlyOnceWith({
        name: 'Зум',
        parent_id: 7,
        description: '',
        show_in_print_overview: true,
      }),
    );
  });

  it('prefills an existing category and keeps its parent, description and print flag', async () => {
    const category: Category = {
      id: 5,
      name: 'Свет',
      parent_id: 2,
      description: 'Оборудование',
      show_in_print_overview: false,
    };
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(
      <CategoryFormDialog
        open
        onOpenChange={vi.fn()}
        category={category}
        onSubmit={onSubmit}
      />,
    );

    expect(screen.getByLabelText(/Название/)).toHaveValue('Свет');
    expect(screen.getByRole('checkbox')).not.toBeChecked();

    const name = screen.getByLabelText(/Название/);
    await user.clear(name);
    await user.type(name, 'Зум');
    await user.click(screen.getByRole('button', { name: 'Сохранить' }));

    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledExactlyOnceWith({
        name: 'Зум',
        parent_id: category.parent_id,
        description: category.description,
        show_in_print_overview: false,
      }),
    );
  });
});
