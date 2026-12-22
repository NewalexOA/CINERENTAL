import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import NewProjectPage from '../NewProjectPage';
import { ProjectStatus } from '../../../../types/project';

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

vi.mock('../../../equipment/components/EquipmentPicker', () => ({
  EquipmentPicker: () => null,
}));

interface MockCartItem {
  id: number;
  name: string;
  category_name?: string;
  serial_number?: string;
  barcode?: string;
  replacement_cost: number;
  quantity: number;
  start_date?: string | null;
  end_date?: string | null;
}

const cartMock = vi.hoisted(() => ({
  items: [] as MockCartItem[],
  dates: { start: null as string | null, end: null as string | null },
  addItem: vi.fn(),
  removeItem: vi.fn(),
  updateQuantity: vi.fn(),
  updateItemDates: vi.fn(),
  clearCart: vi.fn(),
  setDates: vi.fn(),
}));

vi.mock('../../../../context/CartContext', () => ({
  useCart: () => cartMock,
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
  cartMock.items = [];
  cartMock.dates = { start: null, end: null };
  clientsMock.getAll.mockResolvedValue([
    { id: 1, name: 'Test Client', status: 'ACTIVE' },
  ]);
  projectsMock.create.mockResolvedValue({ id: 42 });
});

afterEach(() => {
  vi.restoreAllMocks();
});

function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/projects/new']}>
        <NewProjectPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

async function fillNameAndClient() {
  fireEvent.change(screen.getByPlaceholderText('Например: Съемка клипа'), {
    target: { value: 'Съёмка ролика' },
  });
  await waitFor(() => expect(clientsMock.getAll).toHaveBeenCalled());
  fireEvent.click(screen.getByRole('combobox'));
  fireEvent.click(await screen.findByText('Test Client'));
}

describe('NewProjectPage — single create request', () => {
  it('saves an empty project without plan dates in one request', async () => {
    renderPage();
    await fillNameAndClient();

    fireEvent.click(screen.getByRole('button', { name: /Создать проект/ }));

    await waitFor(() => expect(projectsMock.create).toHaveBeenCalledTimes(1));
    expect(projectsMock.create).toHaveBeenCalledWith({
      name: 'Съёмка ролика',
      client_id: 1,
      start_date: null,
      end_date: null,
      description: '',
      status: ProjectStatus.DRAFT,
      bookings: [],
    });
    await waitFor(() =>
      expect(routerMock.navigate).toHaveBeenCalledWith('/projects/42'),
    );
    expect(cartMock.clearCart).toHaveBeenCalled();
  });

  it('includes equipment positions in the same create request and navigates to the project', async () => {
    cartMock.items = [
      {
        id: 5,
        name: 'Камера Sony',
        category_name: 'Камеры',
        serial_number: 'SN-1',
        barcode: '00000000001',
        replacement_cost: 1000,
        quantity: 2,
        start_date: '2026-02-12T09:00:00Z',
        end_date: '2026-02-15T12:00:00Z',
      },
    ];
    renderPage();
    await fillNameAndClient();

    fireEvent.click(screen.getByRole('button', { name: /Создать проект/ }));

    await waitFor(() => expect(projectsMock.create).toHaveBeenCalledTimes(1));
    expect(projectsMock.create).toHaveBeenCalledWith({
      name: 'Съёмка ролика',
      client_id: 1,
      start_date: null,
      end_date: null,
      description: '',
      status: ProjectStatus.DRAFT,
      bookings: [
        {
          equipment_id: 5,
          start_date: '2026-02-12T09:00:00Z',
          end_date: '2026-02-15T12:00:00Z',
          quantity: 2,
        },
      ],
    });
    await waitFor(() =>
      expect(routerMock.navigate).toHaveBeenCalledWith('/projects/42'),
    );
  });
});
