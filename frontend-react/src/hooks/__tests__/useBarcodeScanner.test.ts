import { act, fireEvent, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useBarcodeScanner } from '../useBarcodeScanner';

const press = (key: string, target: EventTarget = document.body) =>
  fireEvent.keyDown(target as HTMLElement, { key });

/** A HID scanner types the code as a fast burst of printable characters. */
const typeCode = (code: string, target: EventTarget = document.body) => {
  for (const char of code) press(char, target);
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('useBarcodeScanner', () => {
  it('stays idle with autoStart: false until start() is called', () => {
    const onScan = vi.fn();
    const { result } = renderHook(() =>
      useBarcodeScanner({ onScan, autoStart: false }),
    );

    expect(result.current.isActive).toBe(false);
    typeCode('ABC-1');
    press('Enter');
    expect(onScan).not.toHaveBeenCalled();

    act(() => result.current.start());

    expect(result.current.isActive).toBe(true);
    typeCode('ABC-1');
    press('Enter');
    expect(onScan).toHaveBeenCalledWith('ABC-1');
  });

  it('detaches the listener on stop() and reattaches it on start()', () => {
    const onScan = vi.fn();
    const { result } = renderHook(() => useBarcodeScanner({ onScan }));

    act(() => result.current.stop());

    typeCode('ABC-1');
    press('Enter');
    expect(onScan).not.toHaveBeenCalled();

    act(() => result.current.start());

    typeCode('ABC-1');
    press('Enter');

    // Exactly one subscription: a leaked listener would report the code twice.
    expect(onScan).toHaveBeenCalledTimes(1);
    expect(onScan).toHaveBeenCalledWith('ABC-1');
  });

  it('ignores keystrokes aimed at form elements', () => {
    const onScan = vi.fn();
    renderHook(() => useBarcodeScanner({ onScan }));

    const input = document.createElement('input');
    document.body.appendChild(input);
    try {
      typeCode('ABC-1', input);
      press('Enter', input);
    } finally {
      input.remove();
    }

    expect(onScan).not.toHaveBeenCalled();
  });

  it('reports the buffer only when it reaches minLength', () => {
    const onScan = vi.fn();
    renderHook(() => useBarcodeScanner({ onScan, minLength: 6 }));

    typeCode('ABC');
    press('Enter');
    expect(onScan).not.toHaveBeenCalled();

    typeCode('ABCDEF');
    press('Enter');
    expect(onScan).toHaveBeenCalledWith('ABCDEF');
  });

  it('prevents the default action of an Enter that completes a scan', () => {
    const onScan = vi.fn();
    renderHook(() => useBarcodeScanner({ onScan }));

    typeCode('ABC-1');
    const scanEnterNotPrevented = press('Enter');
    expect(onScan).toHaveBeenCalledWith('ABC-1');
    expect(scanEnterNotPrevented).toBe(false);

    // An Enter with nothing buffered is not part of a scan.
    expect(press('Enter')).toBe(true);
    expect(onScan).toHaveBeenCalledTimes(1);
  });

  it('uses the latest onScan callback without re-subscribing the listener', () => {
    const first = vi.fn();
    const second = vi.fn();
    const { rerender } = renderHook(
      ({ onScan }) => useBarcodeScanner({ onScan }),
      { initialProps: { onScan: first } },
    );

    rerender({ onScan: second });

    typeCode('ABC-1');
    press('Enter');

    expect(second).toHaveBeenCalledWith('ABC-1');
    expect(first).not.toHaveBeenCalled();
  });

  it('drops the buffer when input pauses longer than the manual typing threshold', () => {
    const onScan = vi.fn();
    const now = vi.spyOn(Date, 'now');
    renderHook(() => useBarcodeScanner({ onScan }));

    now.mockReturnValue(1_000);
    typeCode('AB');

    now.mockReturnValue(2_000);
    typeCode('CDE');
    press('Enter');

    expect(onScan).toHaveBeenCalledWith('CDE');
  });
});
