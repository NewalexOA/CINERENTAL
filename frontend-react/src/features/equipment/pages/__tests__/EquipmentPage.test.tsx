import { render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import EquipmentPage from '../EquipmentPage';
import { categoriesService } from '../../../../services/categories';
import { equipmentService } from '../../../../services/equipment';
import { Equipment, EquipmentStatus } from '../../../../types/equipment';

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
  },
}));

function makeEquipment(overrides: Partial<Equipment> = {}): Equipment {
  return {
    id: 1,
    name: 'Объектив Sony NP-FZ100',
    description: '',
    category_id: 1,
    category_name: 'Аккумуляторы',
    status: EquipmentStatus.AVAILABLE,
    barcode: 'SN-BARCODE-1',
    serial_number: 'SN-001',
    replacement_cost: 150000,
    ...overrides,
  } as Equipment;
}

function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/equipment']}>
        <EquipmentPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('EquipmentPage', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(categoriesService, 'getAll').mockResolvedValue([]);
    vi.spyOn(equipmentService, 'getPaginated').mockResolvedValue({
      items: [makeEquipment()],
      total: 1,
      pages: 1,
      page: 1,
      size: 20,
    } as never);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('does not show the scanner session action in equipment rows', async () => {
    renderPage();

    const nameCell = await screen.findByText('Объектив Sony NP-FZ100');
    const row = nameCell.closest('tr');
    expect(row).not.toBeNull();

    const rowQueries = within(row as HTMLElement);
    expect(rowQueries.getAllByRole('button')).toHaveLength(2);
    expect(rowQueries.queryByTitle(/сесси/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
