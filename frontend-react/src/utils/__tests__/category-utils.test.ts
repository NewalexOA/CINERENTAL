import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  buildCategoryTree,
  flattenCategories,
  findCategoryInTree,
  getDescendantIds,
  wouldCreateCycle,
  CategoryTreeNode,
} from '../category-utils';
import { Category } from '../../types/category';

function cat(id: number, parentId: number | null, name = `cat-${id}`): Category {
  return { id, name, parent_id: parentId };
}

describe('buildCategoryTree', () => {
  it('builds nested children sorted by id (not insertion order)', () => {
    // ids 5, 2, 3: "- b.id" and "+ b.id" orderings differ, so the sort is pinned
    const tree = buildCategoryTree([cat(5, null), cat(2, 1), cat(3, 1), cat(1, null)]);

    expect(tree.map((n) => n.id)).toEqual([1, 5]);
    expect(tree[0].children.map((n) => n.id)).toEqual([2, 3]);
    expect(tree[0].hasChildren).toBe(true);
    expect(tree[1].hasChildren).toBe(false);
  });

  it('sorts deeper levels recursively', () => {
    const tree = buildCategoryTree([cat(3, 2), cat(1, 2), cat(2, null)]);

    expect(tree[0].children.map((n) => n.id)).toEqual([1, 3]);
  });

  it('treats categories with a missing parent as roots', () => {
    const tree = buildCategoryTree([cat(7, 999)]);

    expect(tree.map((n) => n.id)).toEqual([7]);
  });

  it('returns an empty tree for empty or missing input', () => {
    expect(buildCategoryTree([])).toEqual([]);
    expect(buildCategoryTree(undefined as unknown as Category[])).toEqual([]);
  });
});

describe('flattenCategories', () => {
  it('produces parents before children with correct depth and id order', () => {
    const flat = flattenCategories([cat(5, null), cat(2, 1), cat(3, 1), cat(1, null)]);

    expect(flat.map((c) => c.id)).toEqual([1, 2, 3, 5]);
    expect(flat.map((c) => c.depth)).toEqual([0, 1, 1, 0]);
  });

  it('drops categories whose parent is missing (inconsistent with buildCategoryTree, which treats them as roots)', () => {
    const flat = flattenCategories([cat(7, 999)]);

    expect(flat).toEqual([]);
  });

  it('returns an empty list for empty or missing input', () => {
    expect(flattenCategories([])).toEqual([]);
    expect(flattenCategories(undefined as unknown as Category[])).toEqual([]);
  });
});

describe('getDescendantIds', () => {
  it('collects all descendant ids excluding the category itself', () => {
    const categories = [cat(1, null), cat(2, 1), cat(3, 2), cat(4, null)];
    const tree = buildCategoryTree(categories);

    expect(getDescendantIds(categories, 1, tree).sort()).toEqual([2, 3]);
    expect(getDescendantIds(categories, 2, tree)).toEqual([3]);
    expect(getDescendantIds(categories, 4, tree)).toEqual([]);
  });

  it('returns an empty list for an unknown category', () => {
    const categories = [cat(1, null)];

    expect(getDescendantIds(categories, 42)).toEqual([]);
  });
});

describe('findCategoryInTree', () => {
  it('finds a deeply nested node', () => {
    const tree = buildCategoryTree([cat(1, null), cat(2, 1), cat(3, 2)]);

    expect(findCategoryInTree(tree, 3)?.name).toBe('cat-3');
    expect(findCategoryInTree(tree, 99)).toBeNull();
  });

  it('finds a node inside a later sibling subtree', () => {
    // Regression: an early `return` on the first missed branch must not skip
    // the remaining siblings (searching node 4 must not stop at node 1's subtree).
    const tree = buildCategoryTree([cat(1, null), cat(2, 1), cat(3, null), cat(4, 3)]);

    expect(findCategoryInTree(tree, 4)?.name).toBe('cat-4');
  });

  it('terminates on cyclic data instead of recursing forever', () => {
    // Hand-built tree with a cycle: 1 -> 2 -> 1 (buildCategoryTree cannot
    // produce reachable cycles, so construct one directly)
    const a: CategoryTreeNode = { ...cat(1, null), children: [], hasChildren: true };
    const b: CategoryTreeNode = { ...cat(2, null), children: [a], hasChildren: true };
    a.children.push(b);

    expect(findCategoryInTree([b], 3)).toBeNull();
  });
});

describe('findCategoryInTree cycle logging', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  function cyclicTree(): CategoryTreeNode[] {
    // 2 -> 1 -> 2: buildCategoryTree cannot produce cycles, so hand-build one
    const a: CategoryTreeNode = { ...cat(1, null), children: [], hasChildren: true };
    const b: CategoryTreeNode = { ...cat(2, null), children: [a], hasChildren: true };
    a.children.push(b);
    return [b];
  }

  it('logs the cycle via console.error in development mode', () => {
    vi.stubEnv('NODE_ENV', 'development');
    vi.spyOn(console, 'error').mockImplementation(() => {});

    expect(findCategoryInTree(cyclicTree(), 99)).toBeNull();
    expect(console.error).toHaveBeenCalledWith('Cycle detected in category tree:', 2);
  });

  it('stays silent outside development mode', () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.spyOn(console, 'error').mockImplementation(() => {});

    expect(findCategoryInTree(cyclicTree(), 99)).toBeNull();
    expect(console.error).not.toHaveBeenCalled();
  });
});

describe('wouldCreateCycle', () => {
  it('detects moving a category under itself', () => {
    const categories = [cat(1, null)];

    expect(wouldCreateCycle(categories, 1, 1)).toBe(true);
  });

  it('detects moving a category under its own descendant', () => {
    const categories = [cat(1, null), cat(2, 1), cat(3, 2)];

    expect(wouldCreateCycle(categories, 1, 3)).toBe(true);
    expect(wouldCreateCycle(categories, 2, 3)).toBe(true);
  });

  it('allows moving under an unrelated category or to the root', () => {
    const categories = [cat(1, null), cat(2, null), cat(3, 1)];

    expect(wouldCreateCycle(categories, 1, 2)).toBe(false);
    expect(wouldCreateCycle(categories, 2, 3)).toBe(false);
    expect(wouldCreateCycle(categories, 1, null)).toBe(false);
  });
});
