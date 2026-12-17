/**
 * Keyboard shortcuts handler for Scanner page
 * Provides global keyboard shortcuts with proper event handling
 */

import { useEffect, useCallback, useMemo, useRef } from 'react';
import { KeyboardShortcut } from '../types/scanner.types';

interface UseKeyboardShortcutsOptions {
  onNewSession: () => void;
  onLoadSession: () => void;
  onSync: () => void;
  onCreateProject: () => void;
  onClearResult: () => void;
  onFocusSearch: () => void;
  enabled?: boolean;
}

interface UseKeyboardShortcuts {
  shortcuts: KeyboardShortcut[];
}

/**
 * Check if keyboard event target is an input element
 */
function isInputElement(target: EventTarget | null): boolean {
  if (!target || !(target instanceof HTMLElement)) {
    return false;
  }

  const tagName = target.tagName.toLowerCase();
  return (
    tagName === 'input' ||
    tagName === 'textarea' ||
    tagName === 'select' ||
    target.isContentEditable
  );
}

/**
 * Check the physical key for letter shortcuts so they work on any keyboard
 * layout (Cmd+F stays Cmd+F on the Russian layout), falling back to key.
 */
function matchesKey(event: KeyboardEvent, key: string): boolean {
  if (key.length === 1 && /[a-z]/i.test(key)) {
    return (
      event.code === `Key${key.toUpperCase()}` ||
      event.key.toLowerCase() === key.toLowerCase()
    );
  }
  return event.key.toLowerCase() === key.toLowerCase();
}

function isFindShortcut(event: KeyboardEvent): boolean {
  return (event.ctrlKey || event.metaKey) && matchesKey(event, 'f');
}

/**
 * Check if event matches shortcut configuration
 */
function matchesShortcut(
  event: KeyboardEvent,
  shortcut: KeyboardShortcut
): boolean {
  // Check key match (layout-independent for letters)
  if (!matchesKey(event, shortcut.key)) {
    return false;
  }

  // Check modifier keys
  if (shortcut.ctrlKey && !(event.ctrlKey || event.metaKey)) {
    return false;
  }

  if (!shortcut.ctrlKey && (event.ctrlKey || event.metaKey)) {
    return false;
  }

  if (shortcut.shiftKey && !event.shiftKey) {
    return false;
  }

  if (!shortcut.shiftKey && event.shiftKey) {
    return false;
  }

  if (shortcut.altKey && !event.altKey) {
    return false;
  }

  if (!shortcut.altKey && event.altKey) {
    return false;
  }

  return true;
}

/**
 * Hook for managing keyboard shortcuts
 */
export function useKeyboardShortcuts(
  options: UseKeyboardShortcutsOptions
): UseKeyboardShortcuts {
  const { enabled = true } = options;
  const handlersRef = useRef(options);
  handlersRef.current = options;

  // Stable shortcuts: the callbacks read the latest handlers through the ref,
  // so the keydown subscription is not recreated on every render.
  const shortcuts = useMemo<KeyboardShortcut[]>(
    () => [
      {
        key: 'n',
        ctrlKey: true,
        description: 'Создать новую сессию',
        action: () => handlersRef.current.onNewSession(),
      },
      {
        key: 'l',
        ctrlKey: true,
        description: 'Загрузить сессию',
        action: () => handlersRef.current.onLoadSession(),
      },
      {
        key: 's',
        ctrlKey: true,
        description: 'Синхронизировать с сервером',
        action: () => handlersRef.current.onSync(),
      },
      {
        key: 'p',
        ctrlKey: true,
        description: 'Создать проект из сессии',
        action: () => handlersRef.current.onCreateProject(),
      },
      {
        key: 'Escape',
        description: 'Очистить результат / Закрыть панель',
        action: () => handlersRef.current.onClearResult(),
      },
      {
        key: 'f',
        ctrlKey: true,
        description: 'Перейти к поиску',
        action: () => handlersRef.current.onFocusSearch(),
      },
    ],
    []
  );

  /**
   * Handle keyboard events
   */
  const handleKeyDown = useCallback(
    (event: KeyboardEvent) => {
      if (!enabled) {
        return;
      }

      // Don't trigger shortcuts when typing in inputs (except Escape and Ctrl+F)
      if (
        isInputElement(event.target) &&
        event.key !== 'Escape' &&
        !isFindShortcut(event)
      ) {
        return;
      }

      // Find matching shortcut
      const matchedShortcut = shortcuts.find((shortcut) =>
        matchesShortcut(event, shortcut)
      );

      if (matchedShortcut) {
        // The action may decline the shortcut (e.g. no search field on screen)
        // so the browser keeps its native behaviour.
        if (matchedShortcut.action() === false) {
          return;
        }

        // Prevent default browser behavior
        event.preventDefault();
        event.stopPropagation();
      }
    },
    [enabled, shortcuts]
  );

  // Register global keyboard event listener
  useEffect(() => {
    if (!enabled) {
      return;
    }

    document.addEventListener('keydown', handleKeyDown);

    return () => {
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [enabled, handleKeyDown]);

  return {
    shortcuts,
  };
}

/**
 * Format shortcut for display
 * Converts shortcut config to human-readable string
 */
export function formatShortcut(shortcut: KeyboardShortcut): string {
  const parts: string[] = [];

  // Detect macOS
  const isMac =
    typeof navigator !== 'undefined' &&
    /Mac|iPod|iPhone|iPad/.test(navigator.platform);

  if (shortcut.ctrlKey) {
    parts.push(isMac ? '⌘' : 'Ctrl');
  }

  if (shortcut.shiftKey) {
    parts.push(isMac ? '⇧' : 'Shift');
  }

  if (shortcut.altKey) {
    parts.push(isMac ? '⌥' : 'Alt');
  }

  // Format key name
  let keyName = shortcut.key;
  if (keyName === 'Escape') {
    keyName = 'Esc';
  } else if (keyName.length === 1) {
    keyName = keyName.toUpperCase();
  }

  parts.push(keyName);

  return parts.join('+');
}
