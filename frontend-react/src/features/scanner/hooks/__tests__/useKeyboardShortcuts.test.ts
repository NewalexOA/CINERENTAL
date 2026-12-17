import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useKeyboardShortcuts } from '../useKeyboardShortcuts';

function makeOptions(overrides: Partial<Parameters<typeof useKeyboardShortcuts>[0]> = {}) {
  return {
    onNewSession: vi.fn(),
    onLoadSession: vi.fn(),
    onSync: vi.fn(),
    onCreateProject: vi.fn(),
    onClearResult: vi.fn(),
    onFocusSearch: vi.fn(() => true),
    ...overrides,
  };
}

function press(init: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent('keydown', {
    bubbles: true,
    cancelable: true,
    ...init,
  });
  document.body.dispatchEvent(event);
  return event;
}

describe('useKeyboardShortcuts', () => {
  it('focuses search on Cmd+F with the Russian keyboard layout', () => {
    const options = makeOptions();

    renderHook(() => useKeyboardShortcuts(options));

    const event = press({ key: 'а', code: 'KeyF', metaKey: true });

    expect(options.onFocusSearch).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(true);
  });

  it('keeps the native browser behaviour when the search action declines', () => {
    const options = makeOptions({ onFocusSearch: vi.fn(() => false) });

    renderHook(() => useKeyboardShortcuts(options));

    const event = press({ key: 'а', code: 'KeyF', metaKey: true });

    expect(options.onFocusSearch).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(false);
  });

  it('matches letter shortcuts by physical key on any layout', () => {
    const options = makeOptions();

    renderHook(() => useKeyboardShortcuts(options));

    const event = press({ key: 'ы', code: 'KeyS', ctrlKey: true });

    expect(options.onSync).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(true);
  });

  it('ignores a bare letter without the modifier', () => {
    const options = makeOptions();

    renderHook(() => useKeyboardShortcuts(options));

    press({ key: 'f', code: 'KeyF' });

    expect(options.onFocusSearch).not.toHaveBeenCalled();
  });
});
