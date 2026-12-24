import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from './App';

vi.mock('./components/layout/MainLayout', async () => {
  const { Outlet } = await import('react-router-dom');
  return {
    MainLayout: () => (
      <div data-testid="layout-outlet">
        <Outlet />
      </div>
    ),
  };
});

vi.mock('./components/ui/sonner', () => ({
  Toaster: () => null,
}));

vi.mock('./features/projects/pages/NewShipmentPage', () => ({
  default: () => <div>new shipment page</div>,
}));

vi.mock('./features/projects/pages/ShipmentPage', () => ({
  default: () => <div>shipment page</div>,
}));

vi.mock('./features/projects/pages/ProjectAddEquipmentPage', () => ({
  default: () => <div>add equipment page</div>,
}));

vi.mock('./features/projects/pages/ProjectAcceptancePage', () => ({
  default: () => <div>acceptance page</div>,
}));

afterEach(() => {
  cleanup();
  window.history.pushState({}, '', '/');
});

function renderAt(path: string) {
  window.history.pushState({}, '', path);
  return render(<App />);
}

describe('App shipment routes', () => {
  it.each([
    ['/projects/10/shipments/new', 'new shipment page'],
    ['/projects/10/shipments/55', 'shipment page'],
    ['/projects/10/shipments/55/add-equipment', 'add equipment page'],
    ['/projects/10/shipments/55/acceptance', 'acceptance page'],
    ['/projects/10/add-equipment', 'add equipment page'],
    ['/projects/10/acceptance', 'acceptance page'],
  ])('routes %s to %s', (path, expected) => {
    renderAt(path);
    expect(screen.getByText(expected)).toBeInTheDocument();
    expect(screen.getByTestId('layout-outlet')).toBeInTheDocument();
  });
});

describe('App scanner route', () => {
  it.each(['/scanner', '/scanner/'])(
    'does not match %s with any route and does not redirect',
    (path) => {
      const { container } = renderAt(path);

      expect(container).toBeEmptyDOMElement();
      expect(window.location.pathname).toBe(path);
    },
  );
});
