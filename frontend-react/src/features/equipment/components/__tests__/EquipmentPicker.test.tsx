import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { EquipmentPicker } from '../EquipmentPicker';
import { categoriesService } from '../../../../services/categories';
import { equipmentService } from '../../../../services/equipment';
import { Equipment, EquipmentStatus } from '../../../../types/equipment';

const LONG_BARCODE = '49945556GB24052901820130185360532';

function makeEquipment(overrides: Partial<Equipment> = {}): Equipment {
  return {
    id: 1,
    name: 'Объектив Sony NP-FZ100',
    description: '',
    category_id: 1,
    category_name: 'Аккумуляторы',
    status: EquipmentStatus.AVAILABLE,
    barcode: LONG_BARCODE,
    serial_number: 'SN-001',
    replacement_cost: 150000,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    ...overrides,
  } as Equipment;
}

function installMatchMedia(matches: boolean) {
  window.matchMedia = ((media: string) => ({
    matches,
    media,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

function renderPicker(inCartIds?: ReadonlySet<number>) {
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
      <EquipmentPicker onAdd={() => {}} inCartIds={inCartIds} />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  vi.restoreAllMocks();
  // jsdom has no matchMedia; dropping the stub restores the hook's wide default.
  delete (window as { matchMedia?: unknown }).matchMedia;
});

describe('EquipmentPicker', () => {
  it('has no price column: name, S/N, barcode and the add action', async () => {
    renderPicker();

    await screen.findByText(LONG_BARCODE);

    expect(screen.queryByRole('columnheader', { name: 'Цена' })).not.toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Название' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'S/N' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Штрих-код' })).toBeInTheDocument();
    expect(screen.getByText('SN-001')).toBeInTheDocument();
    expect(screen.queryByText('150000 ₽')).not.toBeInTheDocument();
  });

  it('shows a 33-character barcode in full on a wide catalogue', async () => {
    renderPicker();

    const code = await screen.findByText(LONG_BARCODE);
    // Wide layout wraps instead of truncating: Sony barcodes differ in the
    // middle, so an ellipsis would make two units indistinguishable.
    expect(code).not.toHaveClass('truncate');
    expect(code).toHaveClass('break-all');
    expect(code.closest('table')).toHaveClass('table-fixed');
  });

  it('truncates the barcode on a narrow catalogue and keeps the full value in the title', async () => {
    installMatchMedia(false);
    renderPicker();

    const code = await screen.findByText(LONG_BARCODE);
    expect(code).toHaveClass('truncate');
    expect(code).toHaveAttribute('title', LONG_BARCODE);
  });

  it('truncates a long equipment name with the full value in the title', async () => {
    renderPicker();

    const name = await screen.findByText('Объектив Sony NP-FZ100');
    expect(name).toHaveClass('truncate');
    expect(name).toHaveAttribute('title', 'Объектив Sony NP-FZ100');
  });

  it('marks equipment already in the cart with a check instead of the add button', async () => {
    renderPicker(new Set([1]));

    const check = await screen.findByRole('button', { name: 'Уже в корзине' });
    expect(check).toBeDisabled();
    expect(screen.queryByRole('button', { name: /^Добавить в корзину:/ })).not.toBeInTheDocument();
  });

  it('keeps the add button clear of the overlay scrollbar', async () => {
    renderPicker();

    const region = screen.getByRole('region', { name: 'Каталог оборудования' });
    expect(region).toHaveClass('[scrollbar-gutter:stable]');
    expect(region).toHaveClass('pr-2');

    const add = await screen.findByRole('button', {
      name: 'Добавить в корзину: Объектив Sony NP-FZ100',
    });
    expect(add.closest('td')).toHaveClass('pr-3');
  });
});
