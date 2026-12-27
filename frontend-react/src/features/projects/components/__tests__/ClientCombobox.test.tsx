import { render, screen } from '@testing-library/react';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { ClientCombobox } from '../ClientCombobox';

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}

beforeAll(() => {
  globalThis.ResizeObserver = ResizeObserverStub as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView = () => {};
});

describe('ClientCombobox', () => {
  it('uses searchPlaceholder for the search input and placeholder for the trigger', () => {
    render(
      <ClientCombobox
        open
        onOpenChange={vi.fn()}
        clients={[{ id: 1, name: 'Иван' }]}
        selectedId={null}
        onSelect={vi.fn()}
        triggerLabel="Клиент"
        placeholder="—"
        searchPlaceholder="Найти клиента"
      />,
    );

    expect(
      screen.getByRole('combobox', { name: 'Клиент' }),
    ).toHaveTextContent('—');
    expect(screen.getByPlaceholderText('Найти клиента')).toBeInTheDocument();
  });
});
