import { render, screen, fireEvent, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CategoryTreeView } from '../CategoryTreeView';
import { Category } from '../../../../types/category';

// Tree: roots [1, 4]; node 1 has children [2, 3]
const CATEGORIES: Category[] = [
  { id: 1, name: 'Оптика', parent_id: null },
  { id: 2, name: 'Объективы', parent_id: 1 },
  { id: 3, name: 'Фильтры', parent_id: 1 },
  { id: 4, name: 'Свет', parent_id: null },
];

const STORAGE_KEY = 'categories-expanded-nodes';

function Harness({ selectedId = null }: { selectedId?: number | null }) {
  const [selected, setSelected] = useState<number | null>(selectedId);
  const onAddChild = vi.fn();
  return (
    <CategoryTreeView
      categories={CATEGORIES}
      selectedId={selected}
      onSelect={setSelected}
      onAddChild={onAddChild}
    />
  );
}

function nodeButton(id: number): HTMLElement {
  return document.querySelector(`[data-category-node-id="${id}"]`)!;
}

function treeItem(id: number): HTMLElement {
  return nodeButton(id).closest('[role="treeitem"]')!;
}

function tabStops(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>('[data-category-node-id]')].filter(
    (el) => el.tabIndex === 0,
  );
}

beforeEach(() => {
  localStorage.clear();
});

describe('CategoryTreeView keyboard navigation', () => {
  it('exposes exactly one tab stop for the whole tree (roving tabindex)', () => {
    render(<Harness />);

    // Nothing selected: the first visible node carries the single tab stop
    expect(tabStops()).toHaveLength(1);
    expect(tabStops()[0]).toBe(nodeButton(1));
  });

  it('moves the single tab stop to the selected node', () => {
    render(<Harness selectedId={4} />);

    expect(tabStops()).toHaveLength(1);
    expect(tabStops()[0]).toBe(nodeButton(4));
  });

  it('keeps the expand button out of the tab order', () => {
    render(<Harness selectedId={1} />);

    const expand = screen.getByRole('button', { name: 'Развернуть' });
    expect(expand.tabIndex).toBe(-1);
  });

  it('moves selection and DOM focus down with ArrowDown', () => {
    render(<Harness selectedId={1} />);

    // Visible nodes: [1, 4] (node 1 is collapsed)
    fireEvent.keyDown(nodeButton(1), { key: 'ArrowDown' });

    expect(treeItem(4)).toHaveAttribute('aria-selected', 'true');
    expect(document.activeElement).toBe(nodeButton(4));
  });

  it('does not preventDefault on ArrowDown at the last node (native scroll preserved)', () => {
    render(<Harness selectedId={4} />);

    const notPrevented = fireEvent.keyDown(nodeButton(4), { key: 'ArrowDown' });

    expect(notPrevented).toBe(true);
    expect(treeItem(4)).toHaveAttribute('aria-selected', 'true');
  });

  it('does not preventDefault on ArrowRight for a leaf (native scroll preserved)', () => {
    // Node 2 is a child of node 1: expand the parent via persisted state
    localStorage.setItem(STORAGE_KEY, JSON.stringify([1]));
    render(<Harness selectedId={2} />);

    const notPrevented = fireEvent.keyDown(nodeButton(2), { key: 'ArrowRight' });

    expect(notPrevented).toBe(true);
    expect(treeItem(2)).toHaveAttribute('aria-selected', 'true');
  });

  it('expands a collapsed parent with ArrowRight and collapses it with ArrowLeft', () => {
    render(<Harness selectedId={1} />);

    expect(fireEvent.keyDown(nodeButton(1), { key: 'ArrowRight' })).toBe(false); // prevented: transition happened
    expect(treeItem(1)).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('Объективы')).toBeInTheDocument();

    expect(fireEvent.keyDown(nodeButton(1), { key: 'ArrowLeft' })).toBe(false);
    expect(treeItem(1)).toHaveAttribute('aria-expanded', 'false');
  });

  it('toggles expansion with Enter on keydown', () => {
    render(<Harness selectedId={1} />);

    const treeItem = nodeButton(1).closest('[role="treeitem"]');
    fireEvent.keyDown(nodeButton(1), { key: 'Enter' });

    expect(treeItem).toHaveAttribute('aria-expanded', 'true');
  });

  it('toggles expansion with Space on keyup, not on keydown', () => {
    render(<Harness selectedId={1} />);

    const treeItem = nodeButton(1).closest('[role="treeitem"]');

    fireEvent.keyDown(nodeButton(1), { key: ' ' });
    expect(treeItem).toHaveAttribute('aria-expanded', 'false');

    fireEvent.keyUp(nodeButton(1), { key: ' ' });
    expect(treeItem).toHaveAttribute('aria-expanded', 'true');
  });

  it('selects the first node with ArrowDown when nothing is selected', () => {
    render(<Harness />);

    // The handler lives on the tree container; the event bubbles from a node button
    fireEvent.keyDown(nodeButton(4), { key: 'ArrowDown' });
    expect(treeItem(1)).toHaveAttribute('aria-selected', 'true');
  });

  it('ignores arrow keys pressed with a modifier key held', () => {
    render(<Harness selectedId={1} />);

    const notPrevented = fireEvent.keyDown(nodeButton(1), { key: 'ArrowDown', altKey: true });

    expect(notPrevented).toBe(true);
    expect(treeItem(1)).toHaveAttribute('aria-selected', 'true');
  });

  it('navigates into children after expanding with ArrowRight', () => {
    render(<Harness selectedId={1} />);

    fireEvent.keyDown(nodeButton(1), { key: 'ArrowRight' }); // expand: visible becomes [1, 2, 3, 4]
    fireEvent.keyDown(nodeButton(1), { key: 'ArrowDown' });

    expect(treeItem(2)).toHaveAttribute('aria-selected', 'true');
  });
});

describe('CategoryTreeView expanded state persistence', () => {
  it('restores expanded nodes from localStorage', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([1]));
    render(<Harness />);

    expect(treeItem(1)).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('Объективы')).toBeInTheDocument();
  });

  it('persists expanded state when a node is toggled', () => {
    render(<Harness />);

    fireEvent.click(screen.getByRole('button', { name: 'Развернуть' }));

    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)).toContain(1);
  });
});

describe('CategoryTreeView search', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  function search(value: string) {
    fireEvent.change(screen.getByLabelText('Поиск категорий'), { target: { value } });
    act(() => {
      vi.advanceTimersByTime(300);
    });
  }

  it('filters the tree, keeps matching ancestors, and auto-expands matches', () => {
    vi.useFakeTimers();
    render(<Harness />);

    search('Фильт');

    expect(screen.getByText('Фильтры')).toBeInTheDocument();
    // Ancestor kept as a container for the match
    expect(screen.getByText('Оптика')).toBeInTheDocument();
    // Non-matching siblings and roots are hidden
    expect(screen.queryByText('Свет')).not.toBeInTheDocument();
    expect(screen.queryByText('Объективы')).not.toBeInTheDocument();
  });

  it('shows the empty state when nothing matches', () => {
    vi.useFakeTimers();
    render(<Harness />);

    search('xyz');

    expect(screen.getByText('Категории не найдены')).toBeInTheDocument();
    expect(tabStops()).toHaveLength(0);
  });

  it('matches against descriptions case-insensitively', () => {
    vi.useFakeTimers();
    render(
      <CategoryTreeView
        categories={[
          { id: 1, name: 'Оптика', parent_id: null, description: 'Светонепроницаемые материалы' },
        ]}
        selectedId={null}
        onSelect={vi.fn()}
        onAddChild={vi.fn()}
      />,
    );

    search('светонепроницаемые');

    expect(screen.getByText('Оптика')).toBeInTheDocument();
  });

  it('leaves filtered leaves without an expand affordance', () => {
    vi.useFakeTimers();
    render(<Harness />);

    search('Фильт');

    const leafItem = document
      .querySelector('[data-category-node-id="3"]')!
      .closest('[role="treeitem"]')!;
    expect(leafItem.querySelector('button[aria-label="Развернуть"]')).toBeNull();
  });
});

describe('CategoryTreeView empty tree', () => {
  it('renders the empty state and no tab stops', () => {
    render(
      <CategoryTreeView
        categories={[]}
        selectedId={null}
        onSelect={vi.fn()}
        onAddChild={vi.fn()}
      />,
    );

    expect(screen.getByText('Нет категорий')).toBeInTheDocument();
    expect(tabStops()).toHaveLength(0);
  });
});

describe('CategoryTreeView roving tabindex consistency', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  function search(value: string) {
    fireEvent.change(screen.getByLabelText('Поиск категорий'), { target: { value } });
    act(() => {
      vi.advanceTimersByTime(300);
    });
  }

  it('keeps exactly one tab stop on a visible node when the selected node is filtered out', () => {
    vi.useFakeTimers();
    render(<Harness selectedId={1} />);

    search('Свет');

    expect(screen.queryByText('Оптика')).not.toBeInTheDocument();
    expect(tabStops()).toHaveLength(1);
    expect(tabStops()[0]).toBe(nodeButton(4));
  });

  it('moves the tab stop when a collapsed branch hides the selected node', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([1]));
    render(<Harness selectedId={2} />);

    expect(tabStops()).toHaveLength(1);
    expect(tabStops()[0]).toBe(nodeButton(2));

    fireEvent.click(screen.getByRole('button', { name: 'Свернуть' }));

    expect(tabStops()).toHaveLength(1);
    expect(tabStops()[0]).toBe(nodeButton(1));
  });

  it('restores the selected node as the tab stop when the search is cleared', () => {
    vi.useFakeTimers();
    render(<Harness selectedId={1} />);

    search('Свет');
    expect(tabStops()[0]).toBe(nodeButton(4));

    search('');
    expect(tabStops()).toHaveLength(1);
    expect(tabStops()[0]).toBe(nodeButton(1));
  });

  it('does not change the selection while filtering', () => {
    vi.useFakeTimers();
    const onSelect = vi.fn();
    render(
      <CategoryTreeView
        categories={CATEGORIES}
        selectedId={1}
        onSelect={onSelect}
        onAddChild={vi.fn()}
      />,
    );

    search('Свет');

    expect(onSelect).not.toHaveBeenCalled();
  });

  it('does not steal focus from the search input while typing', () => {
    vi.useFakeTimers();
    render(<Harness selectedId={1} />);

    const input = screen.getByLabelText('Поиск категорий');
    input.focus();
    fireEvent.change(input, { target: { value: 'Свет' } });
    act(() => {
      vi.advanceTimersByTime(300);
    });

    expect(input).toHaveFocus();
  });

  it('has no tab stops when the search matches nothing', () => {
    vi.useFakeTimers();
    render(<Harness selectedId={1} />);

    search('xyz');

    expect(tabStops()).toHaveLength(0);
  });
});

describe('CategoryTreeView add-child button keyboard activation', () => {
  function addButtonOf(id: number): HTMLElement {
    return treeItem(id).querySelector<HTMLElement>('button[aria-label="Добавить подкатегорию"]')!;
  }

  it('activates onAddChild with Enter without toggling the tree', async () => {
    const user = userEvent.setup();
    const onAddChild = vi.fn();
    render(
      <CategoryTreeView
        categories={CATEGORIES}
        selectedId={1}
        onSelect={vi.fn()}
        onAddChild={onAddChild}
      />,
    );

    nodeButton(1).focus();
    await user.tab();
    const addButton = addButtonOf(1);
    expect(addButton).toHaveFocus();

    await user.keyboard('{Enter}');

    expect(onAddChild).toHaveBeenCalledTimes(1);
    expect(onAddChild).toHaveBeenCalledWith(1);
    expect(treeItem(1)).toHaveAttribute('aria-expanded', 'false');
  });

  it('activates onAddChild with Space without toggling the tree', async () => {
    const user = userEvent.setup();
    const onAddChild = vi.fn();
    render(
      <CategoryTreeView
        categories={CATEGORIES}
        selectedId={1}
        onSelect={vi.fn()}
        onAddChild={onAddChild}
      />,
    );

    nodeButton(1).focus();
    await user.tab();
    const addButton = addButtonOf(1);
    expect(addButton).toHaveFocus();

    await user.keyboard(' ');

    expect(onAddChild).toHaveBeenCalledTimes(1);
    expect(onAddChild).toHaveBeenCalledWith(1);
    expect(treeItem(1)).toHaveAttribute('aria-expanded', 'false');
  });

  it('stays visible when focused via keyboard', () => {
    render(<Harness selectedId={1} />);

    const addButton = addButtonOf(1);
    expect(addButton.className).toContain('focus-visible:opacity-100');
  });

  it('reaches the add-child button of the selected row via a real Tab sequence', async () => {
    const user = userEvent.setup();
    render(<Harness selectedId={1} />);

    // Tab order inside the tree: selected row button, then its add-child button
    nodeButton(1).focus();
    await user.tab();
    expect(addButtonOf(1)).toHaveFocus();
  });
});

describe('CategoryTreeView modifier-safe Space activation', () => {
  it.each([
    ['Ctrl', { ctrlKey: true }],
    ['Alt', { altKey: true }],
    ['Meta', { metaKey: true }],
  ])('%s+Space does not toggle expansion on keyup', (_label, modifiers) => {
    render(<Harness selectedId={1} />);

    fireEvent.keyDown(nodeButton(1), { key: ' ', ...modifiers });
    fireEvent.keyUp(nodeButton(1), { key: ' ', ...modifiers });

    expect(treeItem(1)).toHaveAttribute('aria-expanded', 'false');
  });

  it('does not toggle when the modifier is released before Space keyup', () => {
    render(<Harness selectedId={1} />);

    fireEvent.keyDown(nodeButton(1), { key: ' ', ctrlKey: true });
    fireEvent.keyUp(nodeButton(1), { key: 'Control' });
    fireEvent.keyUp(nodeButton(1), { key: ' ' });

    expect(treeItem(1)).toHaveAttribute('aria-expanded', 'false');
  });

  it('toggles once on a clean Space press-release sequence', () => {
    render(<Harness selectedId={1} />);

    fireEvent.keyDown(nodeButton(1), { key: ' ' });
    fireEvent.keyUp(nodeButton(1), { key: ' ' });
    fireEvent.keyUp(nodeButton(1), { key: ' ' });

    expect(treeItem(1)).toHaveAttribute('aria-expanded', 'true');
  });
});

describe('CategoryTreeView Home/End boundaries', () => {
  it('does not preventDefault on Home when the first node is already selected', () => {
    render(<Harness selectedId={1} />);

    expect(fireEvent.keyDown(nodeButton(1), { key: 'Home' })).toBe(true);
  });

  it('does not preventDefault on End when the last node is already selected', () => {
    render(<Harness selectedId={4} />);

    expect(fireEvent.keyDown(nodeButton(4), { key: 'End' })).toBe(true);
  });

  it('still moves to the first node with Home from elsewhere', () => {
    render(<Harness selectedId={4} />);

    expect(fireEvent.keyDown(nodeButton(4), { key: 'Home' })).toBe(false);
    expect(treeItem(1)).toHaveAttribute('aria-selected', 'true');
    expect(document.activeElement).toBe(nodeButton(1));
  });

  it('still moves to the last node with End from elsewhere', () => {
    render(<Harness selectedId={1} />);

    expect(fireEvent.keyDown(nodeButton(1), { key: 'End' })).toBe(false);
    expect(treeItem(4)).toHaveAttribute('aria-selected', 'true');
    expect(document.activeElement).toBe(nodeButton(4));
  });
});

const NESTED_CATEGORIES: Category[] = [
  { id: 1, name: 'Категория 1', parent_id: null },
  { id: 2, name: 'Категория 2', parent_id: 1 },
  { id: 5, name: 'Категория 5', parent_id: 2 },
];

function NestedHarness({ selectedId = null }: { selectedId?: number | null }) {
  const [selected, setSelected] = useState<number | null>(selectedId);
  return (
    <CategoryTreeView
      categories={NESTED_CATEGORIES}
      selectedId={selected}
      onSelect={setSelected}
      onAddChild={vi.fn()}
    />
  );
}

describe('CategoryTreeView nested expansion (3 levels)', () => {
  it('expands a nested node with ArrowRight: DOM, aria-expanded and localStorage stay consistent', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([1]));
    render(<NestedHarness selectedId={2} />);

    fireEvent.keyDown(nodeButton(2), { key: 'ArrowRight' });

    expect(treeItem(2)).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('Категория 5')).toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)).toEqual([1, 2]);
  });

  it('collapses a nested node with ArrowLeft and hides its children', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([1, 2]));
    render(<NestedHarness selectedId={2} />);

    expect(screen.getByText('Категория 5')).toBeInTheDocument();

    fireEvent.keyDown(nodeButton(2), { key: 'ArrowLeft' });

    expect(treeItem(2)).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('Категория 5')).not.toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)).toEqual([1]);
  });

  it('expands and collapses a nested node with mouse clicks', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([1]));
    render(<NestedHarness selectedId={2} />);

    const expandButton = treeItem(2).querySelector<HTMLElement>('button[aria-label="Развернуть"]')!;
    fireEvent.click(expandButton);
    expect(treeItem(2)).toHaveAttribute('aria-expanded', 'true');

    const collapseButton = treeItem(2).querySelector<HTMLElement>('button[aria-label="Свернуть"]')!;
    fireEvent.click(collapseButton);
    expect(treeItem(2)).toHaveAttribute('aria-expanded', 'false');
  });

  it('moves selection from a nested child to its parent with ArrowLeft', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([1, 2]));
    render(<NestedHarness selectedId={5} />);

    expect(screen.getByText('Категория 5')).toBeInTheDocument();

    fireEvent.keyDown(nodeButton(5), { key: 'ArrowLeft' });

    expect(treeItem(2)).toHaveAttribute('aria-selected', 'true');
    expect(document.activeElement).toBe(nodeButton(2));
  });

  it('shows a renamed descendant without re-counting children', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([1]));

    const { rerender } = render(
      <CategoryTreeView
        categories={NESTED_CATEGORIES}
        selectedId={null}
        onSelect={vi.fn()}
        onAddChild={vi.fn()}
      />,
    );

    expect(screen.getByText('Категория 2')).toBeInTheDocument();

    const renamed = NESTED_CATEGORIES.map((c) =>
      c.id === 2 ? { ...c, name: 'Переименованная' } : c,
    );
    rerender(
      <CategoryTreeView
        categories={renamed}
        selectedId={null}
        onSelect={vi.fn()}
        onAddChild={vi.fn()}
      />,
    );

    expect(screen.getByText('Переименованная')).toBeInTheDocument();
    expect(screen.queryByText('Категория 2')).not.toBeInTheDocument();
  });

  it('restores nested expansion state after a remount', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([1, 2]));

    const first = render(<NestedHarness selectedId={5} />);
    expect(screen.getByText('Категория 5')).toBeInTheDocument();
    first.unmount();

    render(<NestedHarness selectedId={5} />);
    expect(screen.getByText('Категория 5')).toBeInTheDocument();
    expect(treeItem(2)).toHaveAttribute('aria-expanded', 'true');
  });
});
