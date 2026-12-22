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

  // Keyboard navigation handler.
  // preventDefault is called ONLY when a focus/state transition actually happens,
  // so native viewport/list scrolling is preserved at the boundaries (WCAG 1.4.10).
  // Every action is anchored to the row that holds DOM focus: the selected node
  // can be hidden (filtered out or inside a collapsed branch) while focus sits
  // on another row, and acting on selectedId would activate an invisible row.
  const handleKeyDown = useCallback((e: KeyboardEvent) => {
    const rowId = rowIdFromEvent(e);
    if (rowId === null) return;

    if (e.key === ' ') {
      // Arm Space activation only on a modifier-free keydown, so Ctrl/Alt/Meta
      // combinations (and modifiers released before keyup) never toggle.
      const clean = !(e.altKey || e.ctrlKey || e.metaKey);
      // Suppress the native click only when the keyup activation will actually
      // toggle: the activation is gated on the selection, so preventing the
      // default with nothing selected would make Space a dead key on branch
      // rows (native click suppressed, no toggle).
      const toggleable = clean && selectedId !== null && Boolean(findNodeInTree(filteredTree, rowId)?.hasChildren);
      if (toggleable) e.preventDefault();
      // A held key repeats: the press keeps the binding of its first keydown,
      // so a repeat cannot re-arm a cancelled press or adopt the row that
      // navigation moved the focus to in the meantime.
      if (e.repeat) return;
      const target = e.target as HTMLElement | null;
      spaceArmedRef.current =
        clean && target instanceof HTMLElement ? { rowId, el: target } : null;
      return;
    }

    // Any other key interrupts a pending Space press. Shift is not an
    // interrupting modifier, so Shift+Space behaves like a plain Space press.
    if (e.key !== 'Shift') spaceArmedRef.current = null;

    if (e.altKey || e.ctrlKey || e.metaKey) return;

    if (selectedId === null) {
      // If nothing selected and there are nodes, select first
      if (visibleNodeIds.length > 0 && (e.key === 'ArrowDown' || e.key === 'Home')) {
        e.preventDefault();
        selectAndFocus(visibleNodeIds[0]);
      }
      return;
    }

    const currentNode = findNodeInTree(filteredTree, rowId);
    if (!currentNode) return;
    const currentIndex = visibleNodeIds.indexOf(rowId);

    switch (e.key) {
      case 'ArrowDown':
        if (currentIndex < visibleNodeIds.length - 1) {
          e.preventDefault();
          selectAndFocus(visibleNodeIds[currentIndex + 1]);
        }
        break;

      case 'ArrowUp':
        if (currentIndex > 0) {
          e.preventDefault();
          selectAndFocus(visibleNodeIds[currentIndex - 1]);
        }
        break;

      case 'ArrowRight':
        if (currentNode.hasChildren && !expandedIds.has(rowId)) {
          e.preventDefault();
          toggleExpanded(rowId);
        } else if (currentNode.hasChildren && expandedIds.has(rowId) && currentNode.children.length > 0) {
          e.preventDefault();
          selectAndFocus(currentNode.children[0].id);
        }
        break;

      case 'ArrowLeft':
        if (currentNode.hasChildren && expandedIds.has(rowId)) {
          e.preventDefault();
          toggleExpanded(rowId);
        } else if (currentNode.parent_id != null && findNodeInTree(filteredTree, currentNode.parent_id)) {
          // buildCategoryTree promotes a node whose parent is missing from the
          // data to a root but keeps the stale parent_id, so the parent must
          // be resolved in the tree before it can be focused or selected.
          e.preventDefault();
          selectAndFocus(currentNode.parent_id);
        }
        break;

      case 'Home': {
        const first = visibleNodeIds[0];
        if (first !== undefined && first !== rowId) {
          e.preventDefault();
          selectAndFocus(first);
        }
        break;
      }

      case 'End': {
        const last = visibleNodeIds[visibleNodeIds.length - 1];
        if (last !== undefined && last !== rowId) {
          e.preventDefault();
          selectAndFocus(last);
        }
        break;
      }

      case 'Enter':
        // Enter toggles on keydown; preventDefault suppresses the native
        // button activation (click) so the node is not also selected
        if (currentNode.hasChildren) {
          e.preventDefault();
          toggleExpanded(rowId);
        }
        break;
    }
  }, [selectedId, visibleNodeIds, filteredTree, expandedIds, selectAndFocus, toggleExpanded]);

  const handleKeyUp = useCallback((e: KeyboardEvent) => {
    if (e.key !== ' ') {
      // Interrupt a pending press on any other key release (Shift excluded)
      if (e.key !== 'Shift') spaceArmedRef.current = null;
      return;
    }
    const armed = spaceArmedRef.current;
    spaceArmedRef.current = null;
    if (armed === null) return;
    // Activate only when the clean press and the release happened on the same row
    const rowId = rowIdFromEvent(e);
    if (rowId === null || rowId !== armed.rowId) return;
    // The press belongs to one DOM node: a re-render that replaced it, or a
    // focus move to another element, retires the press. A keydown always comes
    // from the focused element in a browser, so the body fallback only keeps
    // synthetic events that are dispatched without focusing the row accepted.
    if (!armed.el.isConnected) return;
    if (document.activeElement !== armed.el && document.activeElement !== document.body) return;
    // Mirrors the keydown guard: a modifier held at any point (including one
    // released before keyup) cancels the activation.
    if (e.altKey || e.ctrlKey || e.metaKey || selectedId === null) return;
    const currentNode = findNodeInTree(filteredTree, armed.rowId);
    if (!currentNode) return;
    if (currentNode.hasChildren) {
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
