import { render, screen, fireEvent } from '@testing-library/react';
import { ReactElement } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { CategoryTreeNode } from '../CategoryTreeNode';
import { CategoryTreeNode as Node } from '../../../../utils/category-utils';

function makeNode(id: number, overrides: Partial<Node> = {}): Node {
  return {
    id,
    name: `Категория ${id}`,
    parent_id: null,
    children: [],
    hasChildren: false,
    ...overrides,
  };
}

interface NodeProps {
  node: Node;
  depth: number;
  selectedId: number | null;
  rovingId: number | null;
  expandedIds: Set<number>;
  onSelect: (id: number) => void;
  onToggle: (id: number) => void;
  onAddChild: (parentId: number) => void;
  setSize: number;
  posInSet: number;
}

function nodeElement(props: Partial<NodeProps> = {}): ReactElement {
  return (
    <CategoryTreeNode
      node={makeNode(1)}
      depth={0}
      selectedId={null}
      rovingId={1}
      expandedIds={new Set()}
      onSelect={vi.fn()}
      onToggle={vi.fn()}
      onAddChild={vi.fn()}
      setSize={1}
      posInSet={1}
      {...props}
    />
  );
}

function row(): HTMLElement {
  // The styled row div is the parent of the node's select button
  const button = document.querySelector('[data-category-node-id]')!;
  return button.parentElement as HTMLElement;
}

describe('CategoryTreeNode', () => {
  it('exposes treeitem semantics with level, setsize and posinset', () => {
    render(nodeElement({ depth: 1, setSize: 3, posInSet: 2 }));

    const item = screen.getByRole('treeitem');
    expect(item).toHaveAttribute('aria-level', '2');
    expect(item).toHaveAttribute('aria-setsize', '3');
    expect(item).toHaveAttribute('aria-posinset', '2');
    expect(item).toHaveAttribute('aria-selected', 'false');
  });

  it('omits aria-expanded for leaf nodes and reports it for parents', () => {
    const { rerender } = render(nodeElement());
    expect(screen.getByRole('treeitem')).not.toHaveAttribute('aria-expanded');

    rerender(nodeElement({ node: makeNode(1, { hasChildren: true }) }));
    expect(screen.getByRole('treeitem')).toHaveAttribute('aria-expanded', 'false');
  });

  it('marks the selected row with the accent class and aria-selected', () => {
    const { rerender } = render(nodeElement({ selectedId: 1 }));

    expect(row()).toHaveClass('bg-accent');
    expect(screen.getByRole('treeitem')).toHaveAttribute('aria-selected', 'true');

    rerender(nodeElement({ selectedId: null }));
    expect(row()).not.toHaveClass('bg-accent');
    expect(screen.getByRole('treeitem')).toHaveAttribute('aria-selected', 'false');
  });

  it('indents by depth * 16 + 8 pixels', () => {
    const { rerender } = render(nodeElement({ depth: 0 }));
    expect(row()).toHaveStyle({ paddingLeft: '8px' });

    rerender(nodeElement({ depth: 2 }));
    expect(row()).toHaveStyle({ paddingLeft: '40px' });
  });

  it('shows the expand button only for nodes with children', () => {
    const { rerender } = render(nodeElement());
    expect(screen.queryByRole('button', { name: 'Развернуть' })).not.toBeInTheDocument();

    rerender(nodeElement({ node: makeNode(1, { hasChildren: true }) }));
    expect(screen.getByRole('button', { name: 'Развернуть' })).toBeInTheDocument();
  });

  it('labels the chevron as collapse when the node is expanded', () => {
    render(nodeElement({ node: makeNode(1, { hasChildren: true }), expandedIds: new Set([1]) }));

    expect(screen.getByRole('button', { name: 'Свернуть' })).toBeInTheDocument();
  });

  it('calls onToggle when the expand chevron is clicked', () => {
    const onToggle = vi.fn();
    render(nodeElement({ node: makeNode(1, { hasChildren: true }), onToggle }));

    fireEvent.click(screen.getByRole('button', { name: 'Развернуть' }));

    expect(onToggle).toHaveBeenCalledWith(1);
  });

  it('renders the equipment count badge only for positive counts', () => {
    const { rerender } = render(nodeElement({ node: makeNode(1, { equipment_count: 7 }) }));
    expect(screen.getByText('7')).toBeInTheDocument();

    rerender(nodeElement({ node: makeNode(1, { equipment_count: 0 }) }));
    expect(screen.queryByText('0')).not.toBeInTheDocument();

    rerender(nodeElement({ node: makeNode(1) }));
    expect(screen.queryByText('7')).not.toBeInTheDocument();
  });

  it('renders no badge element at all when the count is absent', () => {
    render(nodeElement({ node: makeNode(1) }));

    const spans = [...row().querySelectorAll('span')];
    expect(spans).toHaveLength(1);
    expect(spans[0]).toHaveTextContent('Категория 1');
  });

  it('adds a subcategory via the + button and keeps it out of the tab order unless selected', () => {
    const onAddChild = vi.fn();
    const { rerender } = render(nodeElement({ onAddChild, selectedId: null }));

    const addButton = screen.getByRole('button', { name: 'Добавить подкатегорию' });
    expect(addButton).toHaveAttribute('tabindex', '-1');

    fireEvent.click(addButton);
    expect(onAddChild).toHaveBeenCalledWith(1);

    rerender(nodeElement({ onAddChild, selectedId: 1 }));
    expect(screen.getByRole('button', { name: 'Добавить подкатегорию' })).toHaveAttribute('tabindex', '0');
  });

  it('carries the roving tabindex on the row button', () => {
    const { rerender } = render(nodeElement({ rovingId: 1 }));
    expect(row().querySelector('button')).toHaveAttribute('tabindex', '0');

    rerender(nodeElement({ rovingId: null }));
    expect(row().querySelector('button')).toHaveAttribute('tabindex', '-1');
  });

  it('selects the node when its row is clicked', () => {
    const onSelect = vi.fn();
    render(nodeElement({ onSelect }));

    const button = row().querySelector('button')!;
    const bubbled = vi.fn();
    document.addEventListener('click', bubbled);
    // A dispatched event is inspected after React's delegated handler ran
    const click = new MouseEvent('click', { bubbles: true, cancelable: true });
    button.dispatchEvent(click);
    document.removeEventListener('click', bubbled);

    expect(onSelect).toHaveBeenCalledWith(1);
    // The click must not reach ancestors and must be fully cancelled
    expect(bubbled).not.toHaveBeenCalled();
    expect(click.defaultPrevented).toBe(true);
  });

  it('renders children with incremented depth and posinset when expanded', () => {
    const parent = makeNode(1, { hasChildren: true });
    parent.children = [makeNode(2), makeNode(3)];

    render(nodeElement({ node: parent, expandedIds: new Set([1]) }));

    expect(screen.getByText('Категория 2')).toBeInTheDocument();
    expect(screen.getByText('Категория 3')).toBeInTheDocument();

    // Locate child treeitems via their node buttons; a parent's textContent
    // also contains child names, so text matching would find the parent first
    const childTwo = document
      .querySelector('[data-category-node-id="2"]')!
      .closest('[role="treeitem"]')!;
    const childThree = document
      .querySelector('[data-category-node-id="3"]')!
      .closest('[role="treeitem"]')!;

    expect(childTwo).toHaveAttribute('aria-level', '2');
    expect(childTwo).toHaveAttribute('aria-posinset', '1');
    expect(childThree).toHaveAttribute('aria-posinset', '2');
  });

  describe('memo comparator re-renders on every meaningful prop change', () => {
    it('updates when the node name changes', () => {
      const { rerender } = render(nodeElement({ node: makeNode(1, { name: 'Старое' }) }));
      expect(screen.getByText('Старое')).toBeInTheDocument();

      rerender(nodeElement({ node: makeNode(1, { name: 'Новое' }) }));
      expect(screen.getByText('Новое')).toBeInTheDocument();
    });

    it('updates when the equipment count changes', () => {
      const { rerender } = render(nodeElement({ node: makeNode(1, { equipment_count: 1 }) }));
      expect(screen.getByText('1')).toBeInTheDocument();

      rerender(nodeElement({ node: makeNode(1, { equipment_count: 9 }) }));
      expect(screen.getByText('9')).toBeInTheDocument();
    });

    it('updates when children count changes', () => {
      const parent = makeNode(1, { hasChildren: true });
      const { rerender } = render(nodeElement({ node: parent, expandedIds: new Set([1]) }));
      expect(screen.queryByText('Категория 2')).not.toBeInTheDocument();

      const grown = makeNode(1, { hasChildren: true });
      grown.children = [makeNode(2), makeNode(3)];
      rerender(nodeElement({ node: grown, expandedIds: new Set([1]) }));
      expect(screen.getByText('Категория 2')).toBeInTheDocument();
      expect(screen.getByText('Категория 3')).toBeInTheDocument();
    });

    it('updates when depth changes', () => {
      const { rerender } = render(nodeElement({ depth: 0 }));
      expect(row()).toHaveStyle({ paddingLeft: '8px' });

      rerender(nodeElement({ depth: 1 }));
      expect(row()).toHaveStyle({ paddingLeft: '24px' });
    });

    it('updates when only setSize changes', () => {
      const { rerender } = render(nodeElement({ setSize: 1, posInSet: 1 }));

      rerender(nodeElement({ setSize: 5, posInSet: 1 }));
      expect(screen.getByRole('treeitem')).toHaveAttribute('aria-setsize', '5');
    });

    it('updates when only posInSet changes', () => {
      const { rerender } = render(nodeElement({ setSize: 1, posInSet: 1 }));

      rerender(nodeElement({ setSize: 1, posInSet: 3 }));
      expect(screen.getByRole('treeitem')).toHaveAttribute('aria-posinset', '3');
    });

    it('updates when the expanded state changes', () => {
      const parent = makeNode(1, { hasChildren: true });
      const { rerender } = render(nodeElement({ node: parent, expandedIds: new Set() }));
      expect(screen.getByRole('treeitem')).toHaveAttribute('aria-expanded', 'false');

      rerender(nodeElement({ node: parent, expandedIds: new Set([1]) }));
      expect(screen.getByRole('treeitem')).toHaveAttribute('aria-expanded', 'true');
    });
  });
});
