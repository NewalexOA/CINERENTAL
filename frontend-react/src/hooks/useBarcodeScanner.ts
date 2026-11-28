import { useCallback, useEffect, useRef, useState } from 'react';

interface UseBarcodeScannerOptions {
  onScan: (barcode: string) => void;
  minLength?: number;
  /**
   * Install the listener immediately on mount. Pass `false` to keep the hook
   * idle until `start()` is called (e.g. a global listener that must only run
   * while a modal is open).
   */
  autoStart?: boolean;
}

export interface BarcodeScannerControls {
  /** Whether the window keydown listener is installed. */
  isActive: boolean;
  /** Start listening for scans. Resets any buffered keys. */
  start: () => void;
  /** Stop listening for scans and drop any buffered keys. */
  stop: () => void;
}

/**
 * Global HID barcode listener.
 *
 * A HID scanner types the code as a fast burst of key events terminated by
 * Enter, so the hook buffers printable characters and reports the buffer on
 * Enter when it is at least `minLength` long. Keystrokes aimed at form
 * elements are ignored, which keeps manual typing in an input untouched —
 * a form field that also accepts scans handles its own Enter.
 */
export function useBarcodeScanner({
  onScan,
  minLength = 3,
  autoStart = true,
}: UseBarcodeScannerOptions): BarcodeScannerControls {
  const [isActive, setIsActive] = useState(autoStart);
  const buffer = useRef<string>('');
  const lastKeyTime = useRef<number>(0);
  const onScanRef = useRef(onScan);

  // The listener reads the latest callback from a ref, so a state change in
  // the caller never re-subscribes the window listener in the middle of a scan
  // (which would drop the buffered characters).
  useEffect(() => {
    onScanRef.current = onScan;
  });

  const start = useCallback(() => {
    buffer.current = '';
    lastKeyTime.current = 0;
    setIsActive(true);
  }, []);

  const stop = useCallback(() => {
    buffer.current = '';
    lastKeyTime.current = 0;
    setIsActive(false);
  }, []);

  useEffect(() => {
    if (!isActive) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      const currentTime = Date.now();
      const target = e.target as HTMLElement | null;

      // Ignore input elements to allow manual typing
      if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) {
        return;
      }

      if (e.key === 'Enter') {
        if (buffer.current.length >= minLength) {
          // The Enter belongs to the scan: do not also activate a focused
          // button (a row toggle or «Подтвердить») with the same key press.
          e.preventDefault();
          onScanRef.current(buffer.current);
        }
        buffer.current = '';
        return;
      }

      // Allow printable characters
      if (e.key.length === 1) {
        if (currentTime - lastKeyTime.current > 100) {
          // Reset if gap > 100ms (manual typing assumption)
          buffer.current = '';
        }
        buffer.current += e.key;
        lastKeyTime.current = currentTime;
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isActive, minLength]);

  return { isActive, start, stop };
}
