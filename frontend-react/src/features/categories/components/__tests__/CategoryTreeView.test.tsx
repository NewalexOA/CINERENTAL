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
    expect(fireEvent.keyDown(nodeButton(1), { key: 'ArrowDown' })).toBe(false);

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
    // preventDefault suppresses the native button activation (no double select)
    expect(fireEvent.keyDown(nodeButton(1), { key: 'Enter' })).toBe(false);

    expect(treeItem).toHaveAttribute('aria-expanded', 'true');
  });

  it('toggles expansion with Space on keyup, not on keydown', () => {
    render(<Harness selectedId={1} />);

    const treeItem = nodeButton(1).closest('[role="treeitem"]');
    nodeButton(1).focus();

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

  it('moves into the first child with ArrowRight on an already-expanded parent', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([1]));
    render(<Harness selectedId={1} />);

    expect(fireEvent.keyDown(nodeButton(1), { key: 'ArrowRight' })).toBe(false);
    expect(treeItem(2)).toHaveAttribute('aria-selected', 'true');
    expect(document.activeElement).toBe(nodeButton(2));
  });

  it('moves selection up with ArrowUp', () => {
    render(<Harness selectedId={4} />);

    expect(fireEvent.keyDown(nodeButton(4), { key: 'ArrowUp' })).toBe(false);
    expect(treeItem(1)).toHaveAttribute('aria-selected', 'true');
    expect(document.activeElement).toBe(nodeButton(1));
  });

  it('does not select anything with End or ArrowUp when nothing is selected', () => {
    render(<Harness />);

    expect(fireEvent.keyDown(nodeButton(1), { key: 'End' })).toBe(true);
    expect(fireEvent.keyDown(nodeButton(1), { key: 'ArrowUp' })).toBe(true);
    expect(document.querySelectorAll('[aria-selected="true"]')).toHaveLength(0);
  });

  it('prevents default when bootstrapping the first selection with ArrowDown', () => {
    render(<Harness />);

    expect(fireEvent.keyDown(nodeButton(4), { key: 'ArrowDown' })).toBe(false);
    expect(treeItem(1)).toHaveAttribute('aria-selected', 'true');
  });

  it('selects the first node with Home when nothing is selected', () => {
    render(<Harness />);

    expect(fireEvent.keyDown(nodeButton(4), { key: 'Home' })).toBe(false);
    expect(treeItem(1)).toHaveAttribute('aria-selected', 'true');
  });

  it('does not preventDefault on ArrowUp at the first node (native scroll preserved)', () => {
    render(<Harness selectedId={1} />);

    expect(fireEvent.keyDown(nodeButton(1), { key: 'ArrowUp' })).toBe(true);
    expect(treeItem(1)).toHaveAttribute('aria-selected', 'true');
  });

  it('prevents default on Space keydown for a parent, but not with a modifier', () => {
    render(<Harness selectedId={1} />);

    expect(fireEvent.keyDown(nodeButton(1), { key: ' ' })).toBe(false);
    expect(fireEvent.keyDown(nodeButton(1), { key: ' ', ctrlKey: true })).toBe(true);
  });

  it('does not prevent default on Space keydown for a leaf', () => {
    render(<Harness selectedId={4} />);

    expect(fireEvent.keyDown(nodeButton(4), { key: ' ' })).toBe(true);
  });

  it('does not toggle expansion with Enter on a leaf', () => {
    render(<Harness selectedId={4} />);

    fireEvent.keyDown(nodeButton(4), { key: 'Enter' });
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]')).toEqual([]);
  });

  it('does not toggle when another key is released after a Space press', () => {
    render(<Harness selectedId={1} />);

    nodeButton(1).focus();
    fireEvent.keyDown(nodeButton(1), { key: ' ' });
    fireEvent.keyUp(nodeButton(1), { key: 'ArrowDown' });

    expect(treeItem(1)).toHaveAttribute('aria-expanded', 'false');
  });

  it('does not toggle when another key is pressed while Space is held', () => {
    render(<Harness selectedId={1} />);

    nodeButton(1).focus();
    fireEvent.keyDown(nodeButton(1), { key: ' ' });
    fireEvent.keyDown(nodeButton(1), { key: 'a' });
    fireEvent.keyUp(nodeButton(1), { key: ' ' });

    expect(treeItem(1)).toHaveAttribute('aria-expanded', 'false');
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]')).toEqual([]);
  });

  it('does not toggle when a modifier is held at Space keyup', () => {
    render(<Harness selectedId={1} />);

    nodeButton(1).focus();
    fireEvent.keyDown(nodeButton(1), { key: ' ' });
    fireEvent.keyUp(nodeButton(1), { key: ' ', altKey: true });

    expect(treeItem(1)).toHaveAttribute('aria-expanded', 'false');
  });

  it('does not toggle expansion with a clean Space press on a leaf', () => {
    render(<Harness selectedId={4} />);

    nodeButton(4).focus();
    fireEvent.keyDown(nodeButton(4), { key: ' ' });
    fireEvent.keyUp(nodeButton(4), { key: ' ' });

    expect(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]')).toEqual([]);
  });

  it('does not toggle on Space keyup without a preceding keydown', () => {
    render(<Harness selectedId={1} />);

    const row = nodeButton(1);
    row.focus();
    const onError = vi.fn();
    window.addEventListener('error', onError);
    try {
      const released = fireEvent.keyUp(row, { key: ' ' });
      expect(onError).not.toHaveBeenCalled();
      expect(released).toBe(false);
    } finally {
      window.removeEventListener('error', onError);
    }

    expect(treeItem(1)).toHaveAttribute('aria-expanded', 'false');
  });

  it('does nothing with ArrowLeft on a collapsed root', () => {
    render(<Harness selectedId={1} />);

    expect(fireEvent.keyDown(nodeButton(1), { key: 'ArrowLeft' })).toBe(true);
    expect(treeItem(1)).toHaveAttribute('aria-expanded', 'false');
    expect(treeItem(1)).toHaveAttribute('aria-selected', 'true');
  });

  it('uses the latest onSelect prop for keyboard navigation', () => {
    const first = vi.fn();
    const second = vi.fn();
    const { rerender } = render(
      <CategoryTreeView categories={CATEGORIES} selectedId={1} onSelect={first} onAddChild={vi.fn()} />,
    );

    rerender(
      <CategoryTreeView categories={CATEGORIES} selectedId={1} onSelect={second} onAddChild={vi.fn()} />,
    );

    fireEvent.keyDown(nodeButton(1), { key: 'ArrowDown' });
    expect(second).toHaveBeenCalledWith(4);
  });

  it('resolves nodes in later sibling subtrees for keyboard actions', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([3]));
    const onSelect = vi.fn();
    const cats: Category[] = [
      { id: 1, name: 'A', parent_id: null },
      { id: 2, name: 'A1', parent_id: 1 },
      { id: 3, name: 'B', parent_id: null },
      { id: 4, name: 'B1', parent_id: 3 },
    ];
    render(<CategoryTreeView categories={cats} selectedId={4} onSelect={onSelect} onAddChild={vi.fn()} />);

    // Node 4 lives under the second root: ArrowLeft must resolve it and move to its parent
    fireEvent.keyDown(nodeButton(4), { key: 'ArrowLeft' });
    expect(onSelect).toHaveBeenCalledWith(3);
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
    // Any expand affordance at all (label depends on auto-expanded state)
    expect(
      leafItem.querySelector('button[aria-label="Развернуть"], button[aria-label="Свернуть"]'),
    ).toBeNull();
  });

  it('treats a whitespace-only search as no search', () => {
    vi.useFakeTimers();
    localStorage.setItem(STORAGE_KEY, JSON.stringify([1]));
    render(<Harness />);

    search('   ');

    expect(screen.getByText('Свет')).toBeInTheDocument();
    // Pre-existing expansion must survive a whitespace query
    expect(treeItem(1)).toHaveAttribute('aria-expanded', 'true');
  });

  it('persists only real category ids when auto-expanding for search', () => {
    vi.useFakeTimers();
    render(<Harness />);

    search('Фильт');

    const stored: number[] = JSON.parse(localStorage.getItem(STORAGE_KEY)!);
    expect(stored.length).toBeGreaterThan(0);
    expect(stored.every((id) => CATEGORIES.some((c) => c.id === id))).toBe(true);
  });

  it('acts on the visible row instead of the filtered-out selection', () => {
    vi.useFakeTimers();
    const onSelect = vi.fn();
    render(
      <CategoryTreeView categories={CATEGORIES} selectedId={1} onSelect={onSelect} onAddChild={vi.fn()} />,
    );

    search('Свет');

    // Only the leaf "Свет" (id 4) is visible and carries the single tab stop
    expect(tabStops()).toHaveLength(1);
    expect(tabStops()[0]).toBe(nodeButton(4));

    // ArrowDown at the last visible row is a boundary: no movement, native scroll preserved.
    // Position must be counted from the focused row, not from the hidden selection.
    expect(fireEvent.keyDown(nodeButton(4), { key: 'ArrowDown' })).toBe(true);
    // Enter and a clean Space press-release on a leaf change nothing
    const expansionBefore = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]');
    fireEvent.keyDown(nodeButton(4), { key: 'Enter' });
    fireEvent.keyDown(nodeButton(4), { key: ' ' });
    fireEvent.keyUp(nodeButton(4), { key: ' ' });

    expect(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]')).toEqual(expansionBefore);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('does not crash or move when ArrowRight is pressed on a search-auto-expanded leaf', () => {
    vi.useFakeTimers();
    render(<Harness selectedId={3} />);

    search('Фильт');

    // Search auto-expands every matched id, including leaves; ArrowRight on an
    // expanded leaf must stay a no-op (no children to navigate into)
    expect(() => fireEvent.keyDown(nodeButton(3), { key: 'ArrowRight' })).not.toThrow();
    expect(treeItem(3)).toHaveAttribute('aria-selected', 'true');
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

  it('gives the first visible row the tab stop when nothing is selected', () => {
    render(<Harness selectedId={null} />);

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

  it('exposes correct aria-posinset and aria-setsize for root nodes', () => {
    render(<Harness />);

    expect(treeItem(1)).toHaveAttribute('aria-posinset', '1');
    expect(treeItem(1)).toHaveAttribute('aria-setsize', '2');
    expect(treeItem(4)).toHaveAttribute('aria-posinset', '2');
    expect(treeItem(4)).toHaveAttribute('aria-setsize', '2');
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

  it('adds a root category from the toolbar button', () => {
    const onAddChild = vi.fn();
    render(
      <CategoryTreeView categories={CATEGORIES} selectedId={null} onSelect={vi.fn()} onAddChild={onAddChild} />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Добавить категорию' }));

    expect(onAddChild).toHaveBeenCalledWith(null);
  });

  it('ignores navigation keys from the add-child button when nothing is selected', () => {
    const onSelect = vi.fn();
    render(
      <CategoryTreeView categories={CATEGORIES} selectedId={null} onSelect={onSelect} onAddChild={vi.fn()} />,
    );

    // ArrowDown on a nested control must not bootstrap a tree selection
    fireEvent.keyDown(addButtonOf(1), { key: 'ArrowDown' });

    expect(onSelect).not.toHaveBeenCalled();
  });
});

describe('CategoryTreeView modifier-safe Space activation', () => {
  it.each([
    ['Ctrl', { ctrlKey: true }],
    ['Alt', { altKey: true }],
    ['Meta', { metaKey: true }],
  ])('%s+Space does not toggle expansion on keyup', (_label, modifiers) => {
    render(<Harness selectedId={1} />);
    nodeButton(1).focus();

    fireEvent.keyDown(nodeButton(1), { key: ' ', ...modifiers });
    fireEvent.keyUp(nodeButton(1), { key: ' ', ...modifiers });

    expect(treeItem(1)).toHaveAttribute('aria-expanded', 'false');
  });

  it('does not toggle when the modifier is released before Space keyup', () => {
    render(<Harness selectedId={1} />);
    nodeButton(1).focus();

    fireEvent.keyDown(nodeButton(1), { key: ' ', ctrlKey: true });
    fireEvent.keyUp(nodeButton(1), { key: 'Control' });
    fireEvent.keyUp(nodeButton(1), { key: ' ' });

    expect(treeItem(1)).toHaveAttribute('aria-expanded', 'false');
  });

  it('toggles once on a clean Space press-release sequence', () => {
    render(<Harness selectedId={1} />);
    nodeButton(1).focus();

    fireEvent.keyDown(nodeButton(1), { key: ' ' });
    fireEvent.keyUp(nodeButton(1), { key: ' ' });
    fireEvent.keyUp(nodeButton(1), { key: ' ' });

    expect(treeItem(1)).toHaveAttribute('aria-expanded', 'true');
  });

  it('does not also select the row when Space toggles expansion', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(
      <CategoryTreeView categories={CATEGORIES} selectedId={1} onSelect={onSelect} onAddChild={vi.fn()} />,
    );

    nodeButton(1).focus();
    await user.keyboard(' ');

    // Space must toggle, not activate the row's native click (double activation)
    expect(onSelect).not.toHaveBeenCalled();
    expect(treeItem(1)).toHaveAttribute('aria-expanded', 'true');
  });

  it('keeps the pending press when Shift is tapped between press and release', () => {
    render(<Harness selectedId={1} />);
    nodeButton(1).focus();

    fireEvent.keyDown(nodeButton(1), { key: ' ' });
    fireEvent.keyDown(nodeButton(1), { key: 'Shift', shiftKey: true });
    fireEvent.keyUp(nodeButton(1), { key: ' ' });

    // Shift is not an interrupting modifier: the press still activates
    expect(treeItem(1)).toHaveAttribute('aria-expanded', 'true');
  });

  it('does not toggle with Space when nothing is selected', () => {
    render(<Harness />);
    nodeButton(1).focus();

    fireEvent.keyDown(nodeButton(1), { key: ' ' });
    fireEvent.keyUp(nodeButton(1), { key: ' ' });

    // Without a selection, Space defers to the row's native click (select)
    expect(treeItem(1)).toHaveAttribute('aria-expanded', 'false');
  });

  it('does not suppress the native Space click when nothing is selected', () => {
    render(<Harness />);

    // The keyup activation is gated on the selection, so suppressing the
    // default on keydown would make Space a dead key on branch rows:
    // the native click (select) is suppressed and nothing toggles.
    expect(fireEvent.keyDown(nodeButton(1), { key: ' ' })).toBe(true);
  });

  it('suppresses the native Space click on keydown when a row is selected', () => {
    render(<Harness selectedId={1} />);

    // With a selection the keyup toggles the branch, so the native click
    // must be suppressed to avoid double activation (toggle + select).
    expect(fireEvent.keyDown(nodeButton(1), { key: ' ' })).toBe(false);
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
  afterEach(() => {
    vi.useRealTimers();
  });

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

    expect(fireEvent.keyDown(nodeButton(5), { key: 'ArrowLeft' })).toBe(false);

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

  it('auto-expands ancestors at every depth when searching', () => {
    vi.useFakeTimers();
    render(<NestedHarness />);

    fireEvent.change(screen.getByLabelText('Поиск категорий'), { target: { value: 'Категория 5' } });
    act(() => {
      vi.advanceTimersByTime(300);
    });

    // The grandchild is only visible if both ancestors were auto-expanded
    expect(screen.getByText('Категория 5')).toBeInTheDocument();
  });

  it('toggles the current selection on Space keyup after the selection changes', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([1]));

    const { rerender } = render(
      <CategoryTreeView categories={NESTED_CATEGORIES} selectedId={1} onSelect={vi.fn()} onAddChild={vi.fn()} />,
    );
    rerender(
      <CategoryTreeView categories={NESTED_CATEGORIES} selectedId={2} onSelect={vi.fn()} onAddChild={vi.fn()} />,
    );

    nodeButton(2).focus();
    fireEvent.keyDown(nodeButton(2), { key: ' ' });
    fireEvent.keyUp(nodeButton(2), { key: ' ' });

    expect(treeItem(2)).toHaveAttribute('aria-expanded', 'true');
    expect(treeItem(1)).toHaveAttribute('aria-expanded', 'true');
  });
});

// Reproduction dataset from the field report: roots [1, 4]; 1 -> 2 -> 3
const REPRO_CATEGORIES: Category[] = [
  { id: 1, name: 'Оптика', parent_id: null },
  { id: 2, name: 'Линзы', parent_id: 1 },
  { id: 3, name: 'Объективы', parent_id: 2 },
  { id: 4, name: 'Свет', parent_id: null },
];

function ReproHarness({ selectedId = null }: { selectedId?: number | null }) {
  const [selected, setSelected] = useState<number | null>(selectedId);
  return (
    <CategoryTreeView
      categories={REPRO_CATEGORIES}
      selectedId={selected}
      onSelect={setSelected}
      onAddChild={vi.fn()}
    />
  );
}

function collapseNode(id: number) {
  fireEvent.click(treeItem(id).querySelector<HTMLElement>('button[aria-label="Свернуть"]')!);
}

describe('CategoryTreeView keyboard acts on the focused row', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  function search(value: string) {
    fireEvent.change(screen.getByLabelText('Поиск категорий'), { target: { value } });
    act(() => {
      vi.advanceTimersByTime(300);
    });
  }

  it('expands the focused row with Enter when the selection is hidden in a collapsed branch', async () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([1, 2]));
    const user = userEvent.setup();
    render(
      <CategoryTreeView categories={REPRO_CATEGORIES} selectedId={2} onSelect={vi.fn()} onAddChild={vi.fn()} />,
    );

    // Collapse "Оптика" with the mouse; "Линзы" stays expanded but hidden
    collapseNode(1);
    expect(treeItem(1)).toHaveAttribute('aria-expanded', 'false');
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)).toEqual([2]);

    // Tab from the toolbar button lands on the first visible row ("Оптика")
    screen.getByRole('button', { name: 'Добавить категорию' }).focus();
    await user.tab();
    expect(nodeButton(1)).toHaveFocus();

    await user.keyboard('{Enter}');

    // The focused row expands; the hidden descendant's expansion state survives
    expect(treeItem(1)).toHaveAttribute('aria-expanded', 'true');
    expect(treeItem(2)).toHaveAttribute('aria-expanded', 'true');
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!).sort()).toEqual([1, 2]);
    expect(screen.getByText('Объективы')).toBeInTheDocument();
  });

  it('expands the focused row with ArrowRight when the selection is hidden', async () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([1, 2]));
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(
      <CategoryTreeView categories={REPRO_CATEGORIES} selectedId={2} onSelect={onSelect} onAddChild={vi.fn()} />,
    );

    collapseNode(1);
    nodeButton(1).focus();
    await user.keyboard('{ArrowRight}');

    expect(treeItem(1)).toHaveAttribute('aria-expanded', 'true');
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!).sort()).toEqual([1, 2]);
    // The selection must not jump to a node that is not rendered
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('expands the focused row with Space when the selection is hidden', async () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([1, 2]));
    const user = userEvent.setup();
    render(
      <CategoryTreeView categories={REPRO_CATEGORIES} selectedId={2} onSelect={vi.fn()} onAddChild={vi.fn()} />,
    );

    collapseNode(1);
    nodeButton(1).focus();
    await user.keyboard(' ');

    expect(treeItem(1)).toHaveAttribute('aria-expanded', 'true');
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!).sort()).toEqual([1, 2]);
  });

  it('counts ArrowDown position from the focused row when the selection is hidden', async () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([1, 2]));
    const user = userEvent.setup();
    render(<ReproHarness selectedId={2} />);

    collapseNode(1);
    // Visible rows: [1, 4]; the focused row is the counting anchor
    nodeButton(1).focus();
    await user.keyboard('{ArrowDown}');

    expect(document.activeElement).toBe(nodeButton(4));
    expect(treeItem(4)).toHaveAttribute('aria-selected', 'true');
    // The hidden descendant's expansion state survives
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)).toContain(2);
  });

  it('navigates from the focused row when the selected id vanished from updated data', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([1, 2]));
    const onSelect = vi.fn();
    const updated: Category[] = [
      { id: 1, name: 'Оптика', parent_id: null },
      { id: 5, name: 'Крепления', parent_id: 1 },
      { id: 4, name: 'Свет', parent_id: null },
    ];
    const { rerender } = render(
      <CategoryTreeView categories={REPRO_CATEGORIES} selectedId={2} onSelect={onSelect} onAddChild={vi.fn()} />,
    );

    rerender(
      <CategoryTreeView categories={updated} selectedId={2} onSelect={onSelect} onAddChild={vi.fn()} />,
    );

    // selectedId=2 is gone from the data but still persisted in expandedIds
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)).toContain(2);

    nodeButton(1).focus();
    fireEvent.keyDown(nodeButton(1), { key: 'ArrowRight' });

    // The focused row is expanded with children: move into the first child
    expect(onSelect).toHaveBeenCalledWith(5);
    expect(document.activeElement).toBe(nodeButton(5));
    expect(onSelect).not.toHaveBeenCalledWith(2);
  });

  it('acts on the focused row while search keeps a different parent with children visible', () => {
    vi.useFakeTimers();
    const onSelect = vi.fn();
    render(
      <CategoryTreeView categories={REPRO_CATEGORIES} selectedId={4} onSelect={onSelect} onAddChild={vi.fn()} />,
    );

    search('Объективы');

    // The match plus its ancestors stay visible and auto-expanded: [1, 2, 3]
    expect(screen.getByText('Объективы')).toBeInTheDocument();
    expect(tabStops()).toHaveLength(1);
    expect(tabStops()[0]).toBe(nodeButton(1));

    nodeButton(1).focus();
    fireEvent.keyDown(nodeButton(1), { key: 'ArrowRight' });

    expect(onSelect).toHaveBeenCalledWith(2);
    expect(document.activeElement).toBe(nodeButton(2));
  });
});

describe('CategoryTreeView Space activation is bound to one row', () => {
  it('does not toggle when Space is held while the row changes via ArrowDown', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([1]));
    render(<ReproHarness selectedId={1} />);

    const row1 = nodeButton(1);
    row1.focus();
    // Press and hold Space on "Оптика", move down to "Линзы", release there
    fireEvent.keyDown(row1, { key: ' ' });
    fireEvent.keyDown(row1, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(nodeButton(2));
    fireEvent.keyUp(nodeButton(2), { key: ' ' });

    // Neither the armed row nor the newly focused row may toggle
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)).toEqual([1]);
    expect(treeItem(2)).toHaveAttribute('aria-expanded', 'false');
  });

  it('does not toggle when focus leaves and returns to the armed row before release', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([1]));
    render(<ReproHarness selectedId={1} />);

    fireEvent.keyDown(nodeButton(1), { key: ' ' });
    fireEvent.keyDown(nodeButton(1), { key: 'ArrowDown' });
    fireEvent.keyDown(nodeButton(2), { key: 'ArrowUp' });
    expect(document.activeElement).toBe(nodeButton(1));
    fireEvent.keyUp(nodeButton(1), { key: ' ' });

    // The press was interrupted; the release must not activate anything
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)).toEqual([1]);
  });

  it('does not toggle when focus moves to another row between press and release', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([1]));
    render(<ReproHarness selectedId={1} />);

    fireEvent.keyDown(nodeButton(1), { key: ' ' });
    nodeButton(2).focus();
    fireEvent.keyUp(nodeButton(2), { key: ' ' });

    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)).toEqual([1]);
    expect(treeItem(1)).toHaveAttribute('aria-expanded', 'true');
    expect(treeItem(2)).toHaveAttribute('aria-expanded', 'false');
  });

  it('cancels the pending press when a modifier is pressed mid-sequence', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([1]));
    render(<ReproHarness selectedId={1} />);

    fireEvent.keyDown(nodeButton(1), { key: ' ' });
    fireEvent.keyDown(nodeButton(1), { key: 'Control' });
    fireEvent.keyUp(nodeButton(1), { key: 'Control' });
    fireEvent.keyUp(nodeButton(1), { key: ' ' });

    expect(treeItem(1)).toHaveAttribute('aria-expanded', 'true');
  });

  it('does not toggle when the sequence is interrupted by another key release', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([1]));
    render(<ReproHarness selectedId={1} />);

    fireEvent.keyDown(nodeButton(1), { key: ' ' });
    fireEvent.keyUp(nodeButton(1), { key: 'ArrowDown' });
    fireEvent.keyUp(nodeButton(1), { key: ' ' });

    expect(treeItem(1)).toHaveAttribute('aria-expanded', 'true');
  });

  it('toggles exactly once on repeated keydown while Space is held', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([1]));
    render(<ReproHarness selectedId={1} />);
    nodeButton(1).focus();

    fireEvent.keyDown(nodeButton(1), { key: ' ' });
    fireEvent.keyDown(nodeButton(1), { key: ' ', repeat: true });
    fireEvent.keyDown(nodeButton(1), { key: ' ', repeat: true });
    fireEvent.keyUp(nodeButton(1), { key: ' ' });

    expect(treeItem(1)).toHaveAttribute('aria-expanded', 'false');
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)).toEqual([]);
  });

  it('treats Shift+Space like a plain Space press', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([1]));
    render(<ReproHarness selectedId={1} />);
    nodeButton(1).focus();

    fireEvent.keyDown(nodeButton(1), { key: 'Shift' });
    fireEvent.keyDown(nodeButton(1), { key: ' ' });
    fireEvent.keyUp(nodeButton(1), { key: 'Shift' });
    fireEvent.keyUp(nodeButton(1), { key: ' ' });

    expect(treeItem(1)).toHaveAttribute('aria-expanded', 'false');
  });

  it('does not toggle when the armed row is removed while the press is pending', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([1]));
    const onSelect = vi.fn();
    const { rerender } = render(
      <CategoryTreeView categories={REPRO_CATEGORIES} selectedId={1} onSelect={onSelect} onAddChild={vi.fn()} />,
    );

    nodeButton(2).focus();
    fireEvent.keyDown(nodeButton(2), { key: ' ' });

    // Data update removes "Линзы" while the Space press is pending
    rerender(
      <CategoryTreeView
        categories={[REPRO_CATEGORIES[0], REPRO_CATEGORIES[3]]}
        selectedId={1}
        onSelect={onSelect}
        onAddChild={vi.fn()}
      />,
    );

    // Focus fell back to the body; the release must not activate anything
    fireEvent.keyUp(document.body, { key: ' ' });

    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)).toEqual([1]);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('does not toggle when focus leaves the tree between press and release', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([1]));
    render(<ReproHarness selectedId={1} />);

    fireEvent.keyDown(nodeButton(1), { key: ' ' });
    screen.getByLabelText('Поиск категорий').focus();
    fireEvent.keyUp(screen.getByLabelText('Поиск категорий'), { key: ' ' });

    expect(treeItem(1)).toHaveAttribute('aria-expanded', 'true');
  });

  it('activates the focused row once through a real Tab sequence with Space', async () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([]));
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(
      <CategoryTreeView categories={REPRO_CATEGORIES} selectedId={1} onSelect={onSelect} onAddChild={vi.fn()} />,
    );

    screen.getByRole('button', { name: 'Добавить категорию' }).focus();
    await user.tab();
    expect(nodeButton(1)).toHaveFocus();

    await user.keyboard(' ');

    // One activation only: the row expanded, and the native button click
    // must not re-activate (select) it
    expect(treeItem(1)).toHaveAttribute('aria-expanded', 'true');
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)).toEqual([1]);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('cancels the Space keyup default so the native click cannot re-activate', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([]));
    render(<ReproHarness selectedId={1} />);
    nodeButton(1).focus();

    fireEvent.keyDown(nodeButton(1), { key: ' ' });
    // fireEvent returns false only when preventDefault was called on the
    // cancelable event; that is what suppresses the native Space activation
    expect(fireEvent.keyUp(nodeButton(1), { key: ' ' })).toBe(false);
    expect(treeItem(1)).toHaveAttribute('aria-expanded', 'true');
  });

  it('does not toggle when the row loses its children between press and release', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([1]));
    const { rerender } = render(
      <CategoryTreeView categories={REPRO_CATEGORIES} selectedId={1} onSelect={vi.fn()} onAddChild={vi.fn()} />,
    );

    fireEvent.keyDown(nodeButton(1), { key: ' ' });

    // Data update turns row 1 into a leaf while the press is pending
    rerender(
      <CategoryTreeView
        categories={[REPRO_CATEGORIES[0], REPRO_CATEGORIES[3]]}
        selectedId={1}
        onSelect={vi.fn()}
        onAddChild={vi.fn()}
      />,
    );

    fireEvent.keyUp(nodeButton(1), { key: ' ' });

    // The fresh handler sees a leaf: there is nothing to toggle
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)).toEqual([1]);
  });
});

describe('CategoryTreeView localStorage failure handling', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it('falls back to a collapsed tree and warns when reading fails', () => {
    vi.stubEnv('NODE_ENV', 'development');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('storage unavailable');
    });

    render(<Harness />);

    expect(screen.getByText('Оптика')).toBeInTheDocument();
    expect(tabStops()).toHaveLength(1);
    expect(console.warn).toHaveBeenCalledWith(
      'Failed to load expanded nodes from localStorage:',
      expect.any(Error),
    );
  });

  it('keeps toggling and warns when writing fails', () => {
    vi.stubEnv('NODE_ENV', 'development');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('storage unavailable');
    });

    render(<Harness selectedId={1} />);

    fireEvent.click(screen.getByRole('button', { name: 'Развернуть' }));

    expect(treeItem(1)).toHaveAttribute('aria-expanded', 'true');
    expect(console.warn).toHaveBeenCalledWith(
      'Failed to save expanded nodes to localStorage:',
      expect.any(Error),
    );
  });

  it('stays silent when storage fails outside development mode', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('storage unavailable');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('storage unavailable');
    });

    render(<Harness />);

    expect(screen.getByText('Оптика')).toBeInTheDocument();
    expect(console.warn).not.toHaveBeenCalled();
  });
});

// Selected row 1 ("Оптика") with its child 2 ("Линзы") visible; 1 starts expanded.
function JournalHarness({
  categories = REPRO_CATEGORIES,
  selectedId = 1,
  onSelect = () => {},
}: {
  categories?: Category[];
  selectedId?: number | null;
  onSelect?: (id: number) => void;
}) {
  const [selected, setSelected] = useState<number | null>(selectedId);
  return (
    <CategoryTreeView
      categories={categories}
      selectedId={selected}
      onSelect={(id) => {
        onSelect(id);
        setSelected(id);
      }}
      onAddChild={vi.fn()}
    />
  );
}

const storedExpanded = () => JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]') as number[];

describe('CategoryTreeView interrupted Space presses cannot activate', () => {
  beforeEach(() => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([1]));
  });

  it('keeps a held Space on its first row when the repeat lands on another row', () => {
    const onSelect = vi.fn();
    render(<JournalHarness selectedId={1} onSelect={onSelect} />);

    nodeButton(1).focus();
    fireEvent.keyDown(nodeButton(1), { key: ' ' });
    fireEvent.keyDown(nodeButton(1), { key: 'ArrowDown' });
    expect(document.activeElement).toBe(nodeButton(2));

    // The OS repeats the still-held Space on the row that now holds focus
    fireEvent.keyDown(nodeButton(2), { key: ' ', repeat: true });
    fireEvent.keyUp(nodeButton(2), { key: ' ' });

    // No branch toggles, focus and selection stay on row 2, one selection only
    expect(storedExpanded()).toEqual([1]);
    expect(treeItem(1)).toHaveAttribute('aria-expanded', 'true');
    expect(treeItem(2)).toHaveAttribute('aria-expanded', 'false');
    expect(document.activeElement).toBe(nodeButton(2));
    expect(onSelect.mock.calls.map(([id]) => id)).toEqual([2]);
  });

  it('does not re-arm a cancelled press on a repeat keydown', () => {
    render(<JournalHarness selectedId={1} />);

    nodeButton(1).focus();
    fireEvent.keyDown(nodeButton(1), { key: ' ' });
    fireEvent.keyDown(nodeButton(1), { key: 'ArrowDown' });
    fireEvent.keyDown(nodeButton(2), { key: 'ArrowUp' });
    expect(document.activeElement).toBe(nodeButton(1));

    fireEvent.keyDown(nodeButton(1), { key: ' ', repeat: true });
    fireEvent.keyUp(nodeButton(1), { key: ' ' });

    expect(storedExpanded()).toEqual([1]);
    expect(treeItem(1)).toHaveAttribute('aria-expanded', 'true');
  });

  it('cancels a held Space when focus moves to the search field and back', () => {
    render(<JournalHarness selectedId={1} />);

    const search = screen.getByLabelText('Поиск категорий');
    nodeButton(1).focus();
    fireEvent.keyDown(nodeButton(1), { key: ' ' });
    search.focus();
    nodeButton(1).focus();
    fireEvent.keyUp(nodeButton(1), { key: ' ' });

    expect(storedExpanded()).toEqual([1]);
    expect(treeItem(1)).toHaveAttribute('aria-expanded', 'true');
  });

  it('cancels a held Space when the pointer moves the focus to another row', () => {
    render(<JournalHarness selectedId={1} />);

    nodeButton(1).focus();
    fireEvent.keyDown(nodeButton(1), { key: ' ' });
    nodeButton(4).focus();
    fireEvent.keyUp(nodeButton(4), { key: ' ' });

    expect(storedExpanded()).toEqual([1]);
    expect(treeItem(1)).toHaveAttribute('aria-expanded', 'true');
  });

  it('cancels a held Space when the armed row is replaced in the DOM', () => {
    const onSelect = vi.fn();
    const { rerender } = render(
      <CategoryTreeView
        categories={REPRO_CATEGORIES}
        selectedId={1}
        onSelect={onSelect}
        onAddChild={vi.fn()}
      />,
    );

    const armedRow = nodeButton(1);
    armedRow.focus();
    fireEvent.keyDown(armedRow, { key: ' ' });

    // The row disappears from the data and comes back with the same id
    rerender(
      <CategoryTreeView
        categories={[REPRO_CATEGORIES[1], REPRO_CATEGORIES[2], REPRO_CATEGORIES[3]]}
        selectedId={1}
        onSelect={onSelect}
        onAddChild={vi.fn()}
      />,
    );
    expect(document.querySelector('[data-category-node-id="1"]')).toBeNull();

    rerender(
      <CategoryTreeView
        categories={REPRO_CATEGORIES}
        selectedId={1}
        onSelect={onSelect}
        onAddChild={vi.fn()}
      />,
    );
    const freshRow = nodeButton(1);
    expect(freshRow).not.toBe(armedRow);
    freshRow.focus();
    fireEvent.keyUp(freshRow, { key: ' ' });

    // The stale press lost its authority over the new node
    expect(storedExpanded()).toEqual([1]);
    expect(treeItem(1)).toHaveAttribute('aria-expanded', 'true');
    expect(onSelect).not.toHaveBeenCalled();
  });

  it.each(['Control', 'Alt', 'Meta'])(
    'cancels a held Space when %s is tapped and released mid-press',
    (modifier) => {
      render(<JournalHarness selectedId={1} />);

      nodeButton(1).focus();
      fireEvent.keyDown(nodeButton(1), { key: ' ' });
      fireEvent.keyDown(nodeButton(1), { key: modifier });
      fireEvent.keyUp(nodeButton(1), { key: modifier });
      fireEvent.keyDown(nodeButton(1), { key: ' ', repeat: true });
      fireEvent.keyUp(nodeButton(1), { key: ' ' });

      expect(storedExpanded()).toEqual([1]);
      expect(treeItem(1)).toHaveAttribute('aria-expanded', 'true');
    },
  );

  it('does not arm Space when the first keydown already carries a modifier', () => {
    render(<JournalHarness selectedId={1} />);

    nodeButton(1).focus();
    fireEvent.keyDown(nodeButton(1), { key: ' ', ctrlKey: true });
    fireEvent.keyUp(nodeButton(1), { key: ' ' });

    expect(storedExpanded()).toEqual([1]);
  });

  it('cancels a held Space when the keyup never reaches the tree', () => {
    render(<JournalHarness selectedId={1} />);

    nodeButton(1).focus();
    fireEvent.keyDown(nodeButton(1), { key: ' ' });
    screen.getByLabelText('Поиск категорий').focus();
    // Focus left the tree: the release is delivered outside of it
    fireEvent.keyUp(document.body, { key: ' ' });

    expect(storedExpanded()).toEqual([1]);
    expect(treeItem(1)).toHaveAttribute('aria-expanded', 'true');
  });

  it('activates a fresh press after a cancelled one', () => {
    render(<JournalHarness selectedId={1} />);

    nodeButton(1).focus();
    fireEvent.keyDown(nodeButton(1), { key: ' ' });
    fireEvent.keyDown(nodeButton(1), { key: 'ArrowDown' });
    fireEvent.keyUp(nodeButton(2), { key: ' ' });
    expect(storedExpanded()).toEqual([1]);

    // An independent press on row 1 works again
    fireEvent.keyDown(nodeButton(2), { key: 'ArrowUp' });
    fireEvent.keyDown(nodeButton(1), { key: ' ' });
    fireEvent.keyUp(nodeButton(1), { key: ' ' });

    expect(storedExpanded()).toEqual([]);
    expect(treeItem(1)).toHaveAttribute('aria-expanded', 'false');
  });

  it('retires a held Space after a Control tap when no row is selected', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([]));
    const onSelect = vi.fn();
    render(<JournalHarness selectedId={null} onSelect={onSelect} />);

    nodeButton(1).focus();
    fireEvent.keyDown(nodeButton(1), { key: ' ' });
    fireEvent.keyDown(nodeButton(1), { key: 'Control' });
    fireEvent.keyUp(nodeButton(1), { key: 'Control' });

    // The release stays cancelled so the native button click cannot fire,
    // but the interrupted press selects nothing and leaves the branch closed
    expect(fireEvent.keyUp(nodeButton(1), { key: ' ' })).toBe(false);
    expect(onSelect).not.toHaveBeenCalled();
    expect(storedExpanded()).toEqual([]);
    expect(treeItem(1)).toHaveAttribute('aria-expanded', 'false');
  });

  it('cancels the stale repeated Space release that followed a cross-row press', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([]));
    const onSelect = vi.fn();
    render(<JournalHarness selectedId={1} onSelect={onSelect} />);

    nodeButton(1).focus();
    fireEvent.keyDown(nodeButton(1), { key: ' ' });
    fireEvent.keyDown(nodeButton(1), { key: 'ArrowDown' });
    fireEvent.keyUp(nodeButton(1), { key: 'ArrowDown' });
    expect(document.activeElement).toBe(nodeButton(4));

    // The still-held Space repeats on the leaf row that navigation focused
    fireEvent.keyDown(nodeButton(4), { key: ' ', repeat: true });
    const released = fireEvent.keyUp(nodeButton(4), { key: ' ' });

    // ArrowDown already selected the leaf. Releasing Space must not click it again.
    expect(released).toBe(false);
    expect(onSelect.mock.calls).toEqual([[4]]);
    expect(document.activeElement).toBe(nodeButton(4));
    expect(storedExpanded()).toEqual([]);
  });
});

describe('CategoryTreeView ArrowLeft never targets a missing parent', () => {
  // Row 2 keeps parent_id 1 although node 1 is gone from the data, so
  // buildCategoryTree promotes it to a root while the stale id remains
  const ORPHANS: Category[] = [
    { id: 2, name: 'Линзы', parent_id: 1 },
    { id: 3, name: 'Объективы', parent_id: 2 },
    { id: 4, name: 'Свет', parent_id: null },
  ];

  beforeEach(() => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([1]));
  });

  it('stays on the row when ArrowLeft has no parent in the data', () => {
    const onSelect = vi.fn();
    render(
      <CategoryTreeView categories={ORPHANS} selectedId={2} onSelect={onSelect} onAddChild={vi.fn()} />,
    );

    nodeButton(2).focus();
    const notCancelled = fireEvent.keyDown(nodeButton(2), { key: 'ArrowLeft' });

    // Nothing happened, so the event is left to the application
    expect(notCancelled).toBe(true);
    expect(onSelect).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(nodeButton(2));
    expect(storedExpanded()).toEqual([1]);
  });

  it('stays on the row when a leaf points at a parent that is gone', () => {
    const onSelect = vi.fn();
    const categories = [...ORPHANS, { id: 5, name: 'Одиночные', parent_id: 42 }];
    render(
      <CategoryTreeView categories={categories} selectedId={5} onSelect={onSelect} onAddChild={vi.fn()} />,
    );

    nodeButton(5).focus();
    const notCancelled = fireEvent.keyDown(nodeButton(5), { key: 'ArrowLeft' });

    expect(notCancelled).toBe(true);
    expect(onSelect).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(nodeButton(5));
  });

  it('never selects an id missing from the data with any arrow key', () => {
    const onSelect = vi.fn();
    render(
      <CategoryTreeView categories={ORPHANS} selectedId={2} onSelect={onSelect} onAddChild={vi.fn()} />,
    );

    const present = new Set(ORPHANS.map((c) => c.id));
    for (const key of ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End']) {
      nodeButton(2).focus();
      fireEvent.keyDown(nodeButton(2), { key });
    }

    expect(onSelect.mock.calls.map(([id]) => id).filter((id) => !present.has(id))).toEqual([]);
    expect(onSelect.mock.calls.map(([id]) => id)).not.toContain(undefined);
  });

  it('still collapses an open branch and still moves to an existing parent', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([1, 2]));
    const onSelect = vi.fn();
    render(
      <CategoryTreeView categories={REPRO_CATEGORIES} selectedId={3} onSelect={onSelect} onAddChild={vi.fn()} />,
    );

    // Row 3 is a leaf: ArrowLeft moves to its existing parent 2
    nodeButton(3).focus();
    fireEvent.keyDown(nodeButton(3), { key: 'ArrowLeft' });
    expect(onSelect).toHaveBeenLastCalledWith(2);
    expect(document.activeElement).toBe(nodeButton(2));

    // Row 2 is expanded: ArrowLeft collapses it instead of moving
    fireEvent.keyDown(nodeButton(2), { key: 'ArrowLeft' });
    expect(treeItem(2)).toHaveAttribute('aria-expanded', 'false');
    expect(storedExpanded()).toEqual([1]);

    // Now collapsed: ArrowLeft moves to the existing parent 1
    fireEvent.keyDown(nodeButton(2), { key: 'ArrowLeft' });
    expect(onSelect).toHaveBeenLastCalledWith(1);
    expect(document.activeElement).toBe(nodeButton(1));
  });

  it('expands the row reached by Tab after collapsing it with the chevron', async () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([1, 2]));
    const user = userEvent.setup();
    render(
      <CategoryTreeView categories={REPRO_CATEGORIES} selectedId={2} onSelect={vi.fn()} onAddChild={vi.fn()} />,
    );

    fireEvent.click(treeItem(1).querySelector<HTMLElement>('button[aria-label="Свернуть"]')!);
    expect(treeItem(1)).toHaveAttribute('aria-expanded', 'false');
    // Row 2 is hidden inside the collapsed branch and loses its tab stop
    expect(document.querySelector('[data-category-node-id="2"]')).toBeNull();

    screen.getByRole('button', { name: 'Добавить категорию' }).focus();
    await user.tab();
    expect(nodeButton(1)).toHaveFocus();

    await user.keyboard('{Enter}');
    expect(treeItem(1)).toHaveAttribute('aria-expanded', 'true');
    expect(storedExpanded().sort((a, b) => a - b)).toEqual([1, 2]);
  });
});

describe('CategoryTreeView navigation walks the visible rows', () => {
  it('moves ArrowDown past a collapsed parent to the next visible row', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([1]));
    const onSelect = vi.fn();
    render(
      <CategoryTreeView categories={REPRO_CATEGORIES} selectedId={1} onSelect={onSelect} onAddChild={vi.fn()} />,
    );

    // Row 1 is expanded: ArrowDown enters its children
    expect(treeItem(1)).toHaveAttribute('aria-expanded', 'true');
    nodeButton(1).focus();
    fireEvent.keyDown(nodeButton(1), { key: 'ArrowDown' });
    expect(onSelect).toHaveBeenLastCalledWith(2);
    expect(document.activeElement).toBe(nodeButton(2));
  });

  it('skips the hidden children of a collapsed parent on ArrowDown', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([]));
    const onSelect = vi.fn();
    render(
      <CategoryTreeView categories={REPRO_CATEGORIES} selectedId={1} onSelect={onSelect} onAddChild={vi.fn()} />,
    );

    // Visible rows are [1, 4] while 1 is collapsed
    expect(treeItem(1)).toHaveAttribute('aria-expanded', 'false');
    expect(document.querySelector('[data-category-node-id="2"]')).toBeNull();

    nodeButton(1).focus();
    fireEvent.keyDown(nodeButton(1), { key: 'ArrowDown' });
    expect(onSelect).toHaveBeenLastCalledWith(4);
    expect(document.activeElement).toBe(nodeButton(4));
  });

  it('walks the whole visible list and stops at both ends', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([1, 2]));
    const onSelect = vi.fn();
    render(
      <CategoryTreeView categories={REPRO_CATEGORIES} selectedId={1} onSelect={onSelect} onAddChild={vi.fn()} />,
    );

    // Visible rows are [1, 2, 3, 4]
    nodeButton(1).focus();
    fireEvent.keyDown(nodeButton(1), { key: 'ArrowDown' });
    expect(document.activeElement).toBe(nodeButton(2));
    fireEvent.keyDown(nodeButton(2), { key: 'ArrowDown' });
    expect(document.activeElement).toBe(nodeButton(3));
    fireEvent.keyDown(nodeButton(3), { key: 'ArrowDown' });
    expect(document.activeElement).toBe(nodeButton(4));
    // Last row: no further row exists, so nothing is prevented and nothing moves
    expect(onSelect).toHaveBeenLastCalledWith(4);
    fireEvent.keyDown(nodeButton(4), { key: 'ArrowDown' });
    expect(document.activeElement).toBe(nodeButton(4));

    fireEvent.keyDown(nodeButton(4), { key: 'ArrowUp' });
    expect(document.activeElement).toBe(nodeButton(3));
    fireEvent.keyDown(nodeButton(3), { key: 'ArrowUp' });
    expect(document.activeElement).toBe(nodeButton(2));
    fireEvent.keyDown(nodeButton(2), { key: 'ArrowUp' });
    expect(document.activeElement).toBe(nodeButton(1));
    fireEvent.keyDown(nodeButton(1), { key: 'ArrowUp' });
    expect(document.activeElement).toBe(nodeButton(1));
  });

  it('moves to the first and last visible row with Home and End', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([]));
    const onSelect = vi.fn();
    render(
      <CategoryTreeView categories={REPRO_CATEGORIES} selectedId={1} onSelect={onSelect} onAddChild={vi.fn()} />,
    );

    nodeButton(1).focus();
    fireEvent.keyDown(nodeButton(1), { key: 'End' });
    expect(document.activeElement).toBe(nodeButton(4));
    expect(onSelect).toHaveBeenLastCalledWith(4);

    fireEvent.keyDown(nodeButton(4), { key: 'Home' });
    expect(document.activeElement).toBe(nodeButton(1));
    expect(onSelect).toHaveBeenLastCalledWith(1);
  });

  it('repeats a key without re-selecting the row already in place', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([]));
    const onSelect = vi.fn();
    render(
      <CategoryTreeView categories={REPRO_CATEGORIES} selectedId={1} onSelect={onSelect} onAddChild={vi.fn()} />,
    );

    nodeButton(1).focus();
    fireEvent.keyDown(nodeButton(1), { key: 'Home' });
    // Row 1 already holds the first position, so Home is a no-op that keeps focus
    expect(document.activeElement).toBe(nodeButton(1));
    expect(onSelect).not.toHaveBeenCalled();

    fireEvent.keyDown(nodeButton(1), { key: 'End' });
    expect(onSelect).toHaveBeenLastCalledWith(4);
  });
});

function SelectedHarness({ selectedId }: { selectedId: number | null }) {
  return (
    <CategoryTreeView
      categories={REPRO_CATEGORIES}
      selectedId={selectedId}
      onSelect={vi.fn()}
      onAddChild={vi.fn()}
    />
  );
}

describe('CategoryTreeView Space release is bound to the focused row', () => {
  beforeEach(() => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([1]));
  });

  it('ignores a Space release delivered from another row while the armed row keeps focus', () => {
    render(<JournalHarness selectedId={1} />);

    nodeButton(1).focus();
    fireEvent.keyDown(nodeButton(1), { key: ' ' });
    fireEvent.keyUp(nodeButton(2), { key: ' ' });

    expect(treeItem(1)).toHaveAttribute('aria-expanded', 'true');
    expect(treeItem(2)).toHaveAttribute('aria-expanded', 'false');
    expect(storedExpanded().sort((a, b) => a - b)).toEqual([1]);
  });

  it('ignores a Space release that arrives after the armed row lost focus', () => {
    render(<JournalHarness selectedId={1} />);

    nodeButton(1).focus();
    fireEvent.keyDown(nodeButton(1), { key: ' ' });
    screen.getByLabelText('Поиск категорий').focus();
    fireEvent.keyUp(nodeButton(1), { key: ' ' });

    expect(treeItem(1)).toHaveAttribute('aria-expanded', 'true');
    expect(storedExpanded()).toEqual([1]);
  });

  it('keeps a clean press on a leaf from touching the expansion store', () => {
    render(<JournalHarness selectedId={1} />);

    nodeButton(4).focus();
    fireEvent.keyDown(nodeButton(4), { key: ' ' });
    fireEvent.keyUp(nodeButton(4), { key: ' ' });

    expect(treeItem(4)).not.toHaveAttribute('aria-expanded');
    expect(storedExpanded()).toEqual([1]);
  });

  it('drops the press when a key held before Space is released after it', () => {
    render(<JournalHarness selectedId={1} />);

    nodeButton(1).focus();
    // ArrowUp on the first visible row does nothing, so focus stays on row 1
    fireEvent.keyDown(nodeButton(1), { key: 'ArrowUp' });
    fireEvent.keyDown(nodeButton(1), { key: ' ' });
    fireEvent.keyUp(nodeButton(1), { key: 'ArrowUp' });
    fireEvent.keyUp(nodeButton(1), { key: ' ' });

    expect(treeItem(1)).toHaveAttribute('aria-expanded', 'true');
    expect(storedExpanded()).toEqual([1]);
  });

  it('stops activating once the parent cleared the selection', () => {
    const { rerender } = render(<SelectedHarness selectedId={1} />);

    nodeButton(1).focus();
    rerender(<SelectedHarness selectedId={null} />);
    nodeButton(1).focus();
    fireEvent.keyDown(nodeButton(1), { key: ' ' });
    fireEvent.keyUp(nodeButton(1), { key: ' ' });

    expect(treeItem(1)).toHaveAttribute('aria-expanded', 'true');
    expect(storedExpanded()).toEqual([1]);
  });

  it('cannot be released from another row once the armed press is spent', () => {
    render(<JournalHarness selectedId={1} />);

    // Row 1 releases its own press and collapses
    nodeButton(1).focus();
    fireEvent.keyDown(nodeButton(1), { key: ' ' });
    fireEvent.keyUp(nodeButton(1), { key: ' ' });
    expect(storedExpanded()).toEqual([]);

    // A fresh press arms row 4 (a leaf) but only row 4 may release it
    nodeButton(4).focus();
    fireEvent.keyDown(nodeButton(4), { key: ' ' });
    fireEvent.keyUp(nodeButton(1), { key: ' ' });
    fireEvent.keyDown(nodeButton(1), { key: ' ' });
    fireEvent.keyUp(nodeButton(1), { key: ' ' });

    expect(treeItem(4)).not.toHaveAttribute('aria-expanded');
    expect(storedExpanded()).toEqual([]);
  });
});

describe('CategoryTreeView ignores navigation keys with nothing to navigate', () => {
  it('does not select, focus or persist anything for an empty tree', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([1]));
    const onSelect = vi.fn();
    render(<CategoryTreeView categories={[]} selectedId={null} onSelect={onSelect} onAddChild={vi.fn()} />);

    expect(screen.getByText('Нет категорий')).toBeInTheDocument();

    const tree = screen.getByRole('tree');
    for (const key of ['ArrowDown', 'ArrowUp', 'Home', 'End', 'ArrowRight', 'ArrowLeft', ' ']) {
      fireEvent.keyDown(tree, { key });
      fireEvent.keyUp(tree, { key });
    }

    expect(onSelect).not.toHaveBeenCalled();
    expect(storedExpanded()).toEqual([1]);
  });
});
