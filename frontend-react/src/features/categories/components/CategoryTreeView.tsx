import { useState, useEffect, useMemo, useCallback, memo, useRef, KeyboardEvent } from "react";
import { Search, FolderPlus } from "lucide-react";
import { Input } from "../../../components/ui/input";
import { Button } from "../../../components/ui/button";
import { ScrollArea } from "../../../components/ui/scroll-area";
import { CategoryTreeNode } from "./CategoryTreeNode";
import {
  CategoryTreeNode as CategoryTreeNodeType,
  buildCategoryTree,
} from "../../../utils/category-utils";
import { Category } from "../../../types/category";
import { useDebounce } from "../../../hooks/useDebounce";

interface CategoryTreeViewProps {
  categories: Category[];
  selectedId: number | null;
  onSelect: (id: number) => void;
  onAddChild: (parentId: number | null) => void;
}

const STORAGE_KEY = "categories-expanded-nodes";
const SEARCH_DEBOUNCE_MS = 300;

/**
 * Find node by ID in tree structure (pure function, no component dependencies)
 */
const findNodeInTree = (nodes: CategoryTreeNodeType[], id: number): CategoryTreeNodeType | null => {
  for (const node of nodes) {
    if (node.id === id) return node;
    const found = findNodeInTree(node.children, id);
    if (found) return found;
  }
  return null;
};

/**
 * Resolve the tree row that holds the event target. Returns null for events
 * originating from nested interactive elements (expand, add-child buttons),
 * which keep their native keyboard behavior.
 */
const rowIdFromEvent = (e: KeyboardEvent): number | null => {
  const target = e.target as HTMLElement | null;
  if (!(target instanceof HTMLElement)) return null;
  const raw = target.getAttribute('data-category-node-id');
  if (raw === null) return null;
  return Number(raw);
};

// Shift+Space behaves like Space. System shortcuts keep their native behavior.
function hasShortcutModifier(event: KeyboardEvent): boolean {
  return event.altKey || event.ctrlKey || event.metaKey;
}

function adjacentRow(key: string, rowId: number, visibleIds: number[]): number | undefined {
  switch (key) {
    case 'ArrowDown': return visibleIds[visibleIds.indexOf(rowId) + 1];
    case 'ArrowUp': return visibleIds[visibleIds.indexOf(rowId) - 1];
    case 'Home': return visibleIds[0];
    case 'End': return visibleIds[visibleIds.length - 1];
  }
}

function shouldToggle(key: string, node: CategoryTreeNodeType, expanded: boolean): boolean {
  if (!node.hasChildren) return false;
  return key === 'Enter' || (key === 'ArrowRight' && !expanded) || (key === 'ArrowLeft' && expanded);
}

function navigationTarget(
  key: string,
  node: CategoryTreeNodeType,
  tree: CategoryTreeNodeType[],
  visibleIds: number[],
): number | undefined {
  if (key === 'ArrowRight') return node.children[0]?.id;
  if (key === 'ArrowLeft') {
    // An orphan promoted to the root still carries its missing parent's ID.
    if (node.parent_id == null) return;
    return findNodeInTree(tree, node.parent_id)?.id;
  }
  return adjacentRow(key, node.id, visibleIds);
}

export const CategoryTreeView = memo(function CategoryTreeView({
  categories,
  selectedId,
  onSelect,
  onAddChild,
}: CategoryTreeViewProps) {
  const [search, setSearch] = useState("");
  const debouncedSearch = useDebounce(search, SEARCH_DEBOUNCE_MS);
  const [expandedIds, setExpandedIds] = useState<Set<number>>(() => {
    try {
      const stored = localStorage.getItem(STORAGE_KEY);
      return stored ? new Set(JSON.parse(stored)) : new Set();
    } catch (e) {
      if (process.env.NODE_ENV === 'development') {
        console.warn('Failed to load expanded nodes from localStorage:', e);
      }
      return new Set();
    }
  });

  // Save expanded state to localStorage
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify([...expandedIds]));
    } catch (e) {
      if (process.env.NODE_ENV === 'development') {
        console.warn('Failed to save expanded nodes to localStorage:', e);
      }
    }
  }, [expandedIds]);

  // Build tree structure
  const tree = useMemo(() => buildCategoryTree(categories), [categories]);

  // Filter tree by search
  const filteredTree = useMemo(() => {
    if (!debouncedSearch.trim()) return tree;

    const searchLower = debouncedSearch.toLowerCase();

    const filterNode = (node: CategoryTreeNodeType): CategoryTreeNodeType | null => {
      const matchesSearch =
        node.name.toLowerCase().includes(searchLower) ||
        node.description?.toLowerCase().includes(searchLower);

      const filteredChildren = node.children
        .map(filterNode)
        .filter((n): n is CategoryTreeNodeType => n !== null);

      if (matchesSearch || filteredChildren.length > 0) {
        return {
          ...node,
          children: filteredChildren,
          hasChildren: filteredChildren.length > 0,
        };
      }

      return null;
    };

    return tree
      .map(filterNode)
      .filter((n): n is CategoryTreeNodeType => n !== null);
  }, [tree, debouncedSearch]);

  // Get all category IDs for expanding on search (skip when not searching)
  const allIds = useMemo(() => {
    if (!debouncedSearch.trim()) return [];

    const ids: number[] = [];
    const collectIds = (nodes: CategoryTreeNodeType[]) => {
      nodes.forEach((node) => {
        ids.push(node.id);
        collectIds(node.children);
      });
    };
    collectIds(filteredTree);
    return ids;
  }, [filteredTree, debouncedSearch]);

  const toggleExpanded = useCallback((id: number) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }, []);

  // Expand all parents when searching
  useEffect(() => {
    if (debouncedSearch.trim()) {
      setExpandedIds(new Set(allIds));
    }
  }, [debouncedSearch, allIds]);

  // Get flat list of visible node IDs for keyboard navigation
  const visibleNodeIds = useMemo(() => {
    const ids: number[] = [];
    const collect = (nodes: CategoryTreeNodeType[]) => {
      nodes.forEach((node) => {
        ids.push(node.id);
        if (expandedIds.has(node.id) && node.children.length > 0) {
          collect(node.children);
        }
      });
    };
    collect(filteredTree);
    return ids;
  }, [filteredTree, expandedIds]);

  const treeRef = useRef<HTMLDivElement>(null);

  // Roving tabindex target: the selected node when it is visible, otherwise
  // the first visible node (the selected one may be filtered out or hidden
  // inside a collapsed branch).
  const rovingId =
    selectedId !== null && visibleNodeIds.includes(selectedId)
      ? selectedId
      : visibleNodeIds[0] ?? null;

  const focusNode = useCallback((id: number) => {
    treeRef.current
      ?.querySelector<HTMLElement>(`[data-category-node-id="${id}"]`)
      ?.focus();
  }, []);

  const selectAndFocus = useCallback((id: number) => {
    onSelect(id);
    focusNode(id);
  }, [onSelect, focusNode]);

  // A pending clean Space press: the row it started on and the exact DOM row
  // that was focused. The release activates it only while that very node is
  // still the focused row; any other key, a modifier, a focus change or a
  // replaced node cancels the press.
  const spaceArmedRef = useRef<{ rowId: number; el: HTMLElement } | null>(null);

  // Losing focus never delivers a keyup to the tree, so the press is dropped
  // as soon as the focus leaves the tree instead of waiting for the release.
  const cancelSpacePress = useCallback(() => {
    spaceArmedRef.current = null;
  }, []);

  const handleSpaceDown = useCallback((e: KeyboardEvent, rowId: number) => {
    const clean = !hasShortcutModifier(e);
    // Keep the native click on leaves and when there is no selection.
    if (clean && selectedId !== null && findNodeInTree(filteredTree, rowId)?.hasChildren) {
      e.preventDefault();
    }
    // A repeat must not re-arm a cancelled press or adopt a different row.
    if (e.repeat) return;
    spaceArmedRef.current =
      clean && e.target instanceof HTMLElement ? { rowId, el: e.target } : null;
  }, [selectedId, filteredTree]);

  // Act on the focused row, since the selection may be filtered or collapsed.
  const navigate = useCallback((e: KeyboardEvent, rowId: number) => {
    const node = findNodeInTree(filteredTree, rowId);
    if (!node) return;
    if (shouldToggle(e.key, node, expandedIds.has(rowId))) {
      e.preventDefault();
      toggleExpanded(rowId);
      return;
    }
    const target = navigationTarget(e.key, node, filteredTree, visibleNodeIds);
    // Preserve native scrolling at the boundaries.
    if (target === undefined || target === rowId) return;
    e.preventDefault();
    selectAndFocus(target);
  }, [filteredTree, expandedIds, visibleNodeIds, selectAndFocus, toggleExpanded]);

  const handleKeyDown = useCallback((e: KeyboardEvent) => {
    const rowId = rowIdFromEvent(e);
    if (rowId === null) return;
    if (e.key === ' ') {
      handleSpaceDown(e, rowId);
      return;
    }
    if (e.key !== 'Shift') cancelSpacePress();
    if (hasShortcutModifier(e)) return;
    if (selectedId !== null) {
      navigate(e, rowId);
      return;
    }
    if (visibleNodeIds.length > 0 && (e.key === 'ArrowDown' || e.key === 'Home')) {
      e.preventDefault();
      selectAndFocus(visibleNodeIds[0]);
    }
  }, [handleSpaceDown, cancelSpacePress, selectedId, navigate, visibleNodeIds, selectAndFocus]);

  const handleKeyUp = useCallback((e: KeyboardEvent) => {
    if (e.key !== ' ') {
      // Interrupt a pending press on any other key release (Shift excluded)
      if (e.key !== 'Shift') spaceArmedRef.current = null;
      return;
    }
    const armed = spaceArmedRef.current;
    spaceArmedRef.current = null;
    const rowId = rowIdFromEvent(e);
    // Nested buttons keep their native keyboard behavior.
    if (rowId === null) return;
    // Cancelled press: suppress the native click, which a release would still
    // deliver to the row button and could overwrite a draft edit.
    if (
      armed === null ||
      rowId !== armed.rowId ||
      document.activeElement !== armed.el ||
      hasShortcutModifier(e)
    ) {
      e.preventDefault();
      return;
    }
    if (selectedId !== null && findNodeInTree(filteredTree, rowId)?.hasChildren) {
      e.preventDefault();
      toggleExpanded(armed.rowId);
    }
  }, [selectedId, filteredTree, toggleExpanded]);

  return (
    <div className="flex flex-col h-full">
      {/* Search and Add Root */}
      <div className="p-3 border-b space-y-2">
        <div className="relative">
          <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input
            type="search"
            name="search"
            placeholder="Поиск категорий..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="pl-8"
            aria-label="Поиск категорий"
            autoFocus
          />
        </div>
        <Button
          variant="outline"
          size="sm"
          className="w-full"
          onClick={() => onAddChild(null)}
        >
          <FolderPlus className="h-4 w-4 mr-2" />
          Добавить категорию
        </Button>
      </div>

      {/* Tree */}
      <ScrollArea className="flex-1">
        <div
          ref={treeRef}
          className="p-2"
          role="tree"
          aria-label="Дерево категорий"
          onKeyDown={handleKeyDown}
          onKeyUp={handleKeyUp}
          onBlur={cancelSpacePress}
        >
          {filteredTree.length === 0 ? (
            <div className="text-center text-muted-foreground py-8">
              {debouncedSearch ? "Категории не найдены" : "Нет категорий"}
            </div>
          ) : (
            filteredTree.map((node, index) => (
              <CategoryTreeNode
                key={node.id}
                node={node}
                depth={0}
                selectedId={selectedId}
                rovingId={rovingId}
                expandedIds={expandedIds}
                onSelect={onSelect}
                onToggle={toggleExpanded}
                onAddChild={onAddChild}
                setSize={filteredTree.length}
                posInSet={index + 1}
              />
            ))
          )}
        </div>
      </ScrollArea>
    </div>
  );
});
