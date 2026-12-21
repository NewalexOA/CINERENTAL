import { render, screen, fireEvent } from '@testing-library/react';
import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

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
});
