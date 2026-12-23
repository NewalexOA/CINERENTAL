import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { categoriesService } from '@/services/categories';
import { SubcategoriesDialog } from '../SubcategoriesDialog';

function renderDialog() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const onOpenChange = vi.fn();
  render(
    <QueryClientProvider client={client}>
      <SubcategoriesDialog open onOpenChange={onOpenChange} parentCategory={{ id: 7, name: 'Оптика' }} />
    </QueryClientProvider>,
  );
  return onOpenChange;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('SubcategoriesDialog', () => {
  it('loads the selected parent, sorts by numeric ID and requests close', async () => {
    const getChildren = vi.spyOn(categoriesService, 'getSubcategories').mockResolvedValue([
      { id: 10, name: 'А' }, { id: 8, name: 'Б' },
    ]);
    const user = userEvent.setup();
    const onOpenChange = renderDialog();
    await screen.findByRole('cell', { name: 'Б' });
    expect(getChildren).toHaveBeenCalledExactlyOnceWith(7);
    const rows = screen.getAllByRole('row').slice(1);
    expect(rows.map(row => within(row).getAllByRole('cell')[1].textContent)).toEqual(['Б', 'А']);
    await user.click(screen.getByRole('button', { name: 'Закрыть' }));
    expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(false);
  });

  it('shows the empty row after a successful empty response', async () => {
    vi.spyOn(categoriesService, 'getSubcategories').mockResolvedValue([]);
    renderDialog();
    expect(await screen.findByRole('cell', { name: 'Нет подкатегорий' })).toBeInTheDocument();
  });
});
