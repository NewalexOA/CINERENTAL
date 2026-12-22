import { fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import ProjectAcceptancePage from '../ProjectAcceptancePage';
import { BookingStatus, PaymentStatus } from '../../../../services/bookings';
import { projectsService } from '../../../../services/projects';
import { Project, ProjectStatus } from '../../../../types/project';

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
  },
}));

// The panel registers a global HID listener; the header test does not scan.
vi.mock('../../../../hooks/useBarcodeScanner', () => ({
  useBarcodeScanner: () => ({
    isActive: true,
    start: vi.fn(),
    stop: vi.fn(),
  }),
}));

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}

const layoutMock = vi.hoisted(() => ({ wide: true }));

function installMatchMedia() {
  window.matchMedia = ((media: string) => ({
    matches: layoutMock.wide,
    media,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

function makeProject(overrides: Partial<Project> = {}): Project {
  return {
    id: 10,
    name: 'Шахты',
    client_id: 1,
    client_name: 'Черных Максим',
    start_date: '2026-05-10T09:00:00Z',
    // Moscow day of this instant is 17.05.2026 in every viewer timezone.
    end_date: '2026-05-17T12:00:00Z',
    status: ProjectStatus.ACTIVE,
    bookings: [
      {
        id: 1,
        project_id: 10,
        shipment_id: 101,
        client_id: 1,
        equipment_id: 100,
        start_date: '2026-05-10T09:00:00Z',
        end_date: '2026-05-20T09:00:00Z',
        actual_return_date: null,
        quantity: 1,
        total_amount: 1000,
        booking_status: BookingStatus.ACTIVE,
        payment_status: PaymentStatus.PENDING,
        created_at: '2026-05-01T09:00:00Z',
        updated_at: '2026-05-01T09:00:00Z',
        equipment_name: 'Камера Sony',
        client_name: 'Черных Максим',
        barcode: 'BC-1',
        category_name: 'Камеры',
      },
    ],
    ...overrides,
  };
}

function renderPage(project: Project) {
  vi.spyOn(projectsService, 'getById').mockResolvedValue(project);

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/projects/10/acceptance']}>
        <Routes>
          <Route path="/projects/:id/acceptance" element={<ProjectAcceptancePage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeAll(() => {
  globalThis.ResizeObserver = ResizeObserverStub as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView = () => {};
  installMatchMedia();
});

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  layoutMock.wide = true;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ProjectAcceptancePage — header', () => {
  it('labels the project, the client and the project period', async () => {
    renderPage(makeProject());

    await screen.findByText('Приёмка оборудования');

    const meta = screen.getByTestId('acceptance-page-meta');
    expect(meta).toHaveTextContent('Проект:');
    expect(meta).toHaveTextContent('Шахты');
    expect(meta).toHaveTextContent('Активен');
    expect(meta).toHaveTextContent('Клиент:');
    expect(meta).toHaveTextContent('Черных Максим');
    expect(meta).toHaveTextContent('Период проекта:');
    expect(meta).toHaveTextContent('17.05.2026');
  });

  it('keeps the session counters in the panel summary, not the header', async () => {
    renderPage(makeProject());

    await screen.findByTestId('acceptance-summary');
    expect(screen.queryByTestId('acceptance-page-progress')).not.toBeInTheDocument();
    expect(screen.getByTestId('acceptance-accepted-count')).toHaveTextContent(/К приёмке\s*0$/);

    fireEvent.click(
      within(screen.getByTestId('acceptance-row-1')).getByRole('button', {
        name: /^Принять:/,
      }),
    );

    expect(screen.getByTestId('acceptance-accepted-count')).toHaveTextContent(/К приёмке\s*1$/);
  });
});
