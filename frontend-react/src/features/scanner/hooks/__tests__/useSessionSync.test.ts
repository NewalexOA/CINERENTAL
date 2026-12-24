import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import api from '@/lib/axios';
import { SCANNER_CONSTANTS, type ScanSession } from '../../types/scanner.types';
import { useSessionSync } from '../useSessionSync';

vi.mock('@/lib/axios', () => ({ default: { post: vi.fn(), put: vi.fn() } }));

const delay = SCANNER_CONSTANTS.SYNC_DEBOUNCE_MS;
const timestamp = '2026-01-01T10:00:00Z';
const session: ScanSession = {
  id: 'local_1',
  name: 'Павильон',
  createdAt: timestamp,
  updatedAt: timestamp,
  items: [{
    equipment_id: 8, name: 'Кабель', barcode: '123', serial_number: null,
    category_id: null, category_name: 'Кабели', quantity: 3,
  }],
  syncedWithServer: false,
  serverSessionId: null,
  dirty: true,
};

function advance(ms: number) {
  return act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(api.post).mockResolvedValue({ data: { id: 21 } });
  vi.mocked(api.put).mockResolvedValue({ data: { id: 21 } });
});

afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});

describe('useSessionSync', () => {
  it('starts on dirty changes even with the same timestamp and ignores equivalent rerenders', async () => {
    const onSyncSuccess = vi.fn();
    const { result, rerender } = renderHook(
      (current) => useSessionSync({ session: current, onSyncSuccess }),
      { initialProps: { ...session, dirty: false } },
    );
    expect(result.current.syncStatus).toBe('local_only');
    rerender(session);
    await advance(delay - 1);
    expect(api.post).not.toHaveBeenCalled();
    rerender({ ...session });
    await advance(1);
    expect(api.post).toHaveBeenCalledExactlyOnceWith('/scan-sessions/', {
      name: session.name, items: [{ equipment_id: 8, quantity: 3 }],
    });
    expect(onSyncSuccess).toHaveBeenCalledWith(
      { id: 21 },
      'local_1',
      { name: 'Павильон', items: [{ equipment_id: 8, quantity: 3 }] },
    );
  });

  it('restarts the timer when switching sessions with equal timestamps or editing again', async () => {
    const { rerender } = renderHook(
      (current: ScanSession) => useSessionSync({ session: current }),
      { initialProps: session },
    );
    await advance(delay - 1);
    const next = { ...session, id: 'local_2', name: 'Сцена', serverSessionId: 21 };
    rerender(next);
    await advance(delay - 1);
    expect(api.put).not.toHaveBeenCalled();
    rerender({ ...next, updatedAt: '2026-01-01T10:00:02Z', items: [] });
    await advance(delay - 1);
    expect(api.put).not.toHaveBeenCalled();
    await advance(1);
    expect(api.put).toHaveBeenCalledExactlyOnceWith('/scan-sessions/21', { name: 'Сцена', items: [] });
    expect(api.post).not.toHaveBeenCalled();
  });

  it('cancels pending work on deselection, clean state and unmount', async () => {
    const { rerender, unmount, result } = renderHook(
      (current: ScanSession | null) => useSessionSync({ session: current }),
      { initialProps: session as ScanSession | null },
    );
    rerender(null);
    await advance(delay);
    expect(result.current.syncStatus).toBe('local_only');
    rerender(session);
    rerender({ ...session, dirty: false });
    await advance(delay);
    rerender(session);
    unmount();
    await advance(delay);
    expect(api.post).not.toHaveBeenCalled();
  });

  it('requests a sync before leaving only while the session is dirty and mounted', async () => {
    const { rerender, unmount } = renderHook(
      (dirty) => useSessionSync({ session: { ...session, dirty }, enableAutoSync: false }),
      { initialProps: false },
    );
    function leave() {
      return window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
    }
    expect(leave()).toBe(true);
    expect(api.post).not.toHaveBeenCalled();
    rerender(true);
    await act(async () => { expect(leave()).toBe(false); });
    expect(api.post).toHaveBeenCalledTimes(1);
    unmount();
    expect(leave()).toBe(true);
    expect(api.post).toHaveBeenCalledTimes(1);
  });

  it('skips manual sync for an already saved session', async () => {
    const saved = { ...session, syncedWithServer: true, serverSessionId: 21, dirty: false };
    const { result } = renderHook(() => useSessionSync({ session: saved }));
    await act(() => result.current.syncNow());
    expect(result.current.syncStatus).toBe('synced');
    expect(api.put).not.toHaveBeenCalled();
    expect(api.post).not.toHaveBeenCalled();
  });

  it('exposes an error and allows a manual retry with auto-sync disabled', async () => {
    const failure = new Error('offline');
    vi.mocked(api.post).mockRejectedValueOnce(failure);
    const onSyncError = vi.fn();
    const { result } = renderHook(() => useSessionSync({ session, enableAutoSync: false, onSyncError }));
    await advance(delay);
    expect(api.post).not.toHaveBeenCalled();
    await act(() => result.current.syncNow());
    expect(result.current.syncStatus).toBe('error');
    expect(onSyncError).toHaveBeenCalledWith(failure);
    await act(() => result.current.syncNow());
    expect(api.post).toHaveBeenCalledTimes(2);
    expect(result.current.syncError).toBeNull();
    expect(result.current.lastSyncedAt).toBeInstanceOf(Date);
  });
});
