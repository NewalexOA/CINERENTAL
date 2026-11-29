import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';

import { EquipmentPicker } from '../EquipmentPicker';
import { categoriesService } from '../../../../services/categories';
import { equipmentService } from '../../../../services/equipment';
import { Equipment, EquipmentStatus } from '../../../../types/equipment';

const LONG_BARCODE = '49945556GB2405290182013018536532';

function makeEquipment(overrides: Partial<Equipment> = {}): Equipment {
  return {
    id: 1,
    name: 'Объектив Sony NP-FZ100',
    description: '',
    category_id: 1,
    category_name: 'Аккумуляторы',
    status: EquipmentStatus.AVAILABLE,
    barcode: LONG_BARCODE,
    replacement_cost: 150000,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    ...overrides,
  } as Equipment;
}

function renderPicker() {
  vi.spyOn(categoriesService, 'getAll').mockResolvedValue([]);
  vi.spyOn(equipmentService, 'getPaginated').mockResolvedValue({
    items: [makeEquipment()],
    total: 1,
    pages: 1,
    page: 1,
    size: 20,
  } as never);

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  return render(
    <QueryClientProvider client={queryClient}>
      <EquipmentPicker onAdd={() => {}} />
    </QueryClientProvider>,
  );
}

describe('EquipmentPicker', () => {
  it('keeps a long barcode inside its column instead of stretching the table', async () => {
    renderPicker();

    const code = await screen.findByText(LONG_BARCODE);
    // The column is fixed and the code truncates: the full value stays in the
    // tooltip, the table never grows past the dialog.
    expect(code).toHaveClass('truncate');
    expect(code).toHaveAttribute('title', LONG_BARCODE);
    expect(code.closest('table')).toHaveClass('table-fixed');
  });

  it('truncates a long equipment name with the full value in the title', async () => {
    renderPicker();

    const name = await screen.findByText('Объектив Sony NP-FZ100');
    expect(name).toHaveClass('truncate');
    expect(name).toHaveAttribute('title', 'Объектив Sony NP-FZ100');
  });
});
