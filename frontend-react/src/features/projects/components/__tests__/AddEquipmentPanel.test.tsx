import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { toast } from 'sonner';

import { AddEquipmentPanel } from '../AddEquipmentPanel';
import { categoriesService } from '../../../../services/categories';
import { equipmentService } from '../../../../services/equipment';
import { bookingsService } from '../../../../services/bookings';
import { Equipment, EquipmentStatus } from '../../../../types/equipment';
import { Project, ProjectStatus } from '../../../../types/project';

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

function makeEquipment(id: number, name: string): Equipment {
  return {
    id,
    name,
    description: '',
    category_id: 1,
    category_name: 'Кабели',
    status: EquipmentStatus.AVAILABLE,
    barcode: `0000000000${id}`,
    replacement_cost: 0,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  } as Equipment;
}

function makeProject(): Project {
  return {
    id: 10,
    name: 'Шахты',
    client_id: 1,
    client_name: 'Черных Максим',
    start_date: '2026-02-12T09:00:00Z',
    end_date: '2026-05-31T12:00:00Z',
    status: ProjectStatus.ACTIVE,
    bookings: [],
  };
}

function renderPanel() {
  const onDone = vi.fn();
  vi.spyOn(categoriesService, 'getAll').mockResolvedValue([]);
  vi.spyOn(equipmentService, 'getPaginated').mockResolvedValue({
    items: [makeEquipment(1, 'Камера Sony'), makeEquipment(2, 'Кабель BNC')],
    total: 2,
    pages: 1,
    page: 1,
    size: 20,
  } as never);

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

  render(
    <QueryClientProvider client={queryClient}>
      <AddEquipmentPanel project={makeProject()} onDone={onDone} />
    </QueryClientProvider>,
  );

  return { onDone };
}

beforeAll(() => {
  globalThis.ResizeObserver = ResizeObserverStub as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView = () => {};
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe('AddEquipmentPanel — partial success', () => {
  it('keeps only the failed positions, attaches the reason, and retries just those', async () => {
    const create = vi
      .spyOn(bookingsService, 'create')
      .mockImplementation(async (data) => {
        if (data.equipment_id === 2) throw new Error('Конфликт с проектом «Триггер»');
        return {} as never;
      });

    renderPanel();

    fireEvent.click(await screen.findByRole('button', { name: 'Добавить: Камера Sony' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Добавить: Кабель BNC' }));

    const cart = screen.getByTestId('add-equipment-cart');
    expect(within(cart).getByTestId('cart-item-1')).toBeInTheDocument();
    expect(within(cart).getByTestId('cart-item-2')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('add-to-project'));

    await screen.findByTestId('add-equipment-result-banner');

    // The successful position leaves the cart; the failed one stays with its reason.
    expect(within(cart).queryByTestId('cart-item-1')).not.toBeInTheDocument();
    const failed = within(cart).getByTestId('cart-item-2');
    expect(failed).toHaveTextContent('Конфликт с проектом «Триггер»');
    expect(screen.getByTestId('add-to-project')).toHaveTextContent('Повторить для 1 позиции');
    expect(toast.warning).toHaveBeenCalled();

    // Retrying sends only the remaining position — the added one cannot double.
    fireEvent.click(screen.getByTestId('add-to-project'));
    await waitFor(() =>
      expect(create.mock.calls.filter(([data]) => data.equipment_id === 1)).toHaveLength(1),
    );
    expect(create.mock.calls.filter(([data]) => data.equipment_id === 2)).toHaveLength(2);
  });
});
