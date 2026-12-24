import type { AxiosResponse } from 'axios';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import api from '@/lib/axios';
import { SCANNER_CONSTANTS, type SessionItem } from '../../types/scanner.types';
import { useScanSession } from '../useScanSession';
import { useSessionSync } from '../useSessionSync';

vi.mock('@/lib/axios', () => ({ default: { post: vi.fn(), put: vi.fn() } }));

const delay = SCANNER_CONSTANTS.SYNC_DEBOUNCE_MS;

const item8: SessionItem = {
  equipment_id: 8,
  name: 'Кабель',
  barcode: '123',
  serial_number: null,
  category_id: null,
  category_name: 'Кабели',
  quantity: 1,
};

const item9: SessionItem = { ...item8, equipment_id: 9, barcode: '456' };

interface SyncResponse {
  data: { id: number };
}

/** Manually released API response so every reply arrives only on the test's command. */
interface Gate {
  promise: Promise<SyncResponse>;
  release: (id: number) => void;
}

function createGate(): Gate {
  let release!: (id: number) => void;
  const promise = new Promise<SyncResponse>((resolve) => {
    release = (id) => resolve({ data: { id } });
  });
  return { promise, release };
}

let postGate: Gate;
let putGate: Gate;

/** Mirrors ScannerPage: the real store and the real sync hook, without mocks. */
function renderScanner(options?: { enableAutoSync?: boolean }) {
  const enableAutoSync = options?.enableAutoSync ?? true;
  return renderHook(() => {
    const store = useScanSession();
    const sync = useSessionSync({
      session: store.activeSession,
      enableAutoSync,
      onSyncSuccess: (serverSession, localId, sentPayload) => {
        store.markSynced(localId, serverSession.id, sentPayload);
      },
    });
    return { store, sync };
  });
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

async function releaseResponse(gate: Gate, id: number) {
  await act(async () => {
    gate.release(id);
    await gate.promise;
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  postGate = createGate();
  putGate = createGate();
  vi.mocked(api.post).mockImplementation(() => postGate.promise as Promise<AxiosResponse>);
  vi.mocked(api.put).mockImplementation(() => putGate.promise as Promise<AxiosResponse>);
});

afterEach(() => {
  localStorage.clear();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.resetAllMocks();
});

describe('useSessionSync (session switching races)', () => {
  it('keeps the POST response bound to A after switching to B', async () => {
    const { result } = renderScanner();

    let idA = '';
    act(() => {
      idA = result.current.store.createSession('A', [item8]).id;
    });

    await advance(delay);
    expect(api.post).toHaveBeenCalledExactlyOnceWith('/scan-sessions/', {
      name: 'A',
      items: [{ equipment_id: 8, quantity: 1 }],
    });

    let idB = '';
    act(() => {
      idB = result.current.store.createSession('B', [item9], 202).id;
    });
    expect(result.current.store.getActiveSession()?.id).toBe(idB);

    await releaseResponse(postGate, 101);

    const storedSessions = result.current.store.getSessions();
    const storedA = storedSessions.find((s) => s.id === idA);
    const storedB = storedSessions.find((s) => s.id === idB);

    expect.soft(storedA?.serverSessionId).toBe(101);
    expect.soft(storedA?.dirty).toBe(false);
    expect.soft(storedB?.serverSessionId).toBe(202);
    expect(result.current.store.getActiveSession()?.id).toBe(idB);

    act(() => {
      result.current.store.updateQuantity(9, 2);
    });

    await advance(delay);
    expect.soft(api.put).toHaveBeenCalledTimes(1);
    expect.soft(api.put).toHaveBeenCalledWith('/scan-sessions/202', {
      name: 'B',
      items: [{ equipment_id: 9, quantity: 2 }],
    });

    await releaseResponse(putGate, 202);
  });

  it('keeps a newer rename dirty until the PUT succeeds', async () => {
    const { result } = renderScanner();

    act(() => {
      result.current.store.createSession('A', [item8]);
    });

    await advance(delay);
    expect(api.post).toHaveBeenCalledExactlyOnceWith('/scan-sessions/', {
      name: 'A',
      items: [{ equipment_id: 8, quantity: 1 }],
    });

    await advance(1);
    act(() => {
      result.current.store.renameSession('A2');
    });

    await releaseResponse(postGate, 101);

    expect(result.current.store.getActiveSession()?.name).toBe('A2');
    expect.soft(result.current.store.getActiveSession()?.serverSessionId).toBe(101);
    expect.soft(result.current.store.getActiveSession()?.dirty).toBe(true);

    await advance(delay);
    expect.soft(api.put).toHaveBeenCalledTimes(1);
    expect.soft(api.put).toHaveBeenCalledWith('/scan-sessions/101', {
      name: 'A2',
      items: [{ equipment_id: 8, quantity: 1 }],
    });
    expect.soft(result.current.store.getActiveSession()?.dirty).toBe(true);

    await releaseResponse(putGate, 101);
    expect(result.current.store.getActiveSession()?.dirty).toBe(false);
    expect(api.post).toHaveBeenCalledTimes(1);
  });

  it('resends an edit made while a slow POST is still in flight', async () => {
    const { result } = renderScanner();

    let idA = '';
    act(() => {
      idA = result.current.store.createSession('A', [item8]).id;
    });

    await advance(delay);
    expect(api.post).toHaveBeenCalledExactlyOnceWith('/scan-sessions/', {
      name: 'A',
      items: [{ equipment_id: 8, quantity: 1 }],
    });

    act(() => {
      result.current.store.updateQuantity(8, 2);
    });
    act(() => {
      result.current.store.updateQuantity(8, 3);
    });

    await advance(delay);
    expect(api.post).toHaveBeenCalledTimes(1);
    expect(api.put).not.toHaveBeenCalled();

    await releaseResponse(postGate, 101);

    const storedA = result.current.store.getSessions().find((s) => s.id === idA);
    expect(storedA?.serverSessionId).toBe(101);
    expect(storedA?.items.find((item) => item.equipment_id === 8)?.quantity).toBe(3);
    expect(storedA?.dirty).toBe(true);

    await advance(delay);
    expect(api.put).toHaveBeenCalledExactlyOnceWith('/scan-sessions/101', {
      name: 'A',
      items: [{ equipment_id: 8, quantity: 3 }],
    });

    await releaseResponse(putGate, 101);

    const syncedA = result.current.store.getSessions().find((s) => s.id === idA);
    expect(syncedA?.dirty).toBe(false);

    await advance(3 * delay);
    expect(api.post).toHaveBeenCalledTimes(1);
    expect(api.put).toHaveBeenCalledTimes(1);
  });

  it('keeps an edit made during a slow PUT dirty when updatedAt is unchanged', async () => {
    const firstPutGate = createGate();
    vi.mocked(api.put).mockImplementationOnce(() => firstPutGate.promise as Promise<AxiosResponse>);

    const { result } = renderScanner();

    act(() => {
      result.current.store.createSession('A', [item8], 101);
    });
    act(() => {
      result.current.store.updateQuantity(8, 2);
    });

    const updatedAtBefore = result.current.store.getActiveSession()?.updatedAt;

    let syncPromise: Promise<void> | undefined;
    act(() => {
      syncPromise = result.current.sync.syncNow();
    });
    expect(api.put).toHaveBeenCalledExactlyOnceWith('/scan-sessions/101', {
      name: 'A',
      items: [{ equipment_id: 8, quantity: 2 }],
    });

    act(() => {
      result.current.store.updateQuantity(8, 3);
    });
    expect(result.current.store.getActiveSession()?.updatedAt).toBe(updatedAtBefore);

    await advance(delay);
    expect(api.put).toHaveBeenCalledTimes(1);

    await act(async () => {
      firstPutGate.release(101);
      await syncPromise;
    });
    expect(result.current.store.getActiveSession()?.dirty).toBe(true);

    await advance(delay);
    expect(api.put).toHaveBeenCalledTimes(2);
    expect(api.put).toHaveBeenNthCalledWith(2, '/scan-sessions/101', {
      name: 'A',
      items: [{ equipment_id: 8, quantity: 3 }],
    });
    expect(result.current.store.getActiveSession()?.dirty).toBe(true);

    await releaseResponse(putGate, 101);
    expect(result.current.store.getActiveSession()?.dirty).toBe(false);

    await advance(3 * delay);
    expect(api.put).toHaveBeenCalledTimes(2);
    expect(api.post).not.toHaveBeenCalled();
  });

  it('syncs the newly active session after the previous POST finishes', async () => {
    const { result } = renderScanner();

    act(() => {
      result.current.store.createSession('A', [item8]);
    });

    await advance(delay);
    expect(api.post).toHaveBeenCalledExactlyOnceWith('/scan-sessions/', {
      name: 'A',
      items: [{ equipment_id: 8, quantity: 1 }],
    });

    let idB = '';
    act(() => {
      idB = result.current.store.createSession('B', [item9], 202).id;
    });
    act(() => {
      result.current.store.updateQuantity(9, 2);
    });

    await advance(delay);
    expect(api.put).not.toHaveBeenCalled();

    await releaseResponse(postGate, 101);

    await advance(delay);
    expect(api.put).toHaveBeenCalledExactlyOnceWith('/scan-sessions/202', {
      name: 'B',
      items: [{ equipment_id: 9, quantity: 2 }],
    });

    await releaseResponse(putGate, 202);

    const storedSessions = result.current.store.getSessions();
    const storedA = storedSessions.find((s) => s.name === 'A');
    const storedB = storedSessions.find((s) => s.id === idB);

    expect.soft(storedA?.serverSessionId).toBe(101);
    expect.soft(storedB?.serverSessionId).toBe(202);
    expect.soft(storedB?.dirty).toBe(false);
    expect(result.current.store.getActiveSession()?.id).toBe(idB);
  });

  it('syncs the newly active session after the previous POST fails', async () => {
    let rejectPost!: (error: Error) => void;
    const failingPost = new Promise<SyncResponse>((_resolve, reject) => {
      rejectPost = reject;
    });
    vi.mocked(api.post).mockImplementationOnce(() => failingPost as Promise<AxiosResponse>);

    const { result } = renderScanner();

    act(() => {
      result.current.store.createSession('A', [item8]);
    });

    await advance(delay);
    expect(api.post).toHaveBeenCalledExactlyOnceWith('/scan-sessions/', {
      name: 'A',
      items: [{ equipment_id: 8, quantity: 1 }],
    });

    let idB = '';
    act(() => {
      idB = result.current.store.createSession('B', [item9], 202).id;
    });
    act(() => {
      result.current.store.updateQuantity(9, 2);
    });

    await advance(delay);
    expect(api.put).not.toHaveBeenCalled();

    await act(async () => {
      rejectPost(new Error('offline'));
      await failingPost.catch(() => undefined);
    });

    expect(result.current.store.getActiveSession()?.id).toBe(idB);
    expect(result.current.store.getActiveSession()?.serverSessionId).toBe(202);
    expect(result.current.store.getActiveSession()?.dirty).toBe(true);

    expect.soft(result.current.sync.syncError).toBeNull();
    expect.soft(result.current.sync.syncStatus).toBe('dirty');

    await advance(delay);
    expect(api.put).toHaveBeenCalledExactlyOnceWith('/scan-sessions/202', {
      name: 'B',
      items: [{ equipment_id: 9, quantity: 2 }],
    });

    await releaseResponse(putGate, 202);

    const storedSessions = result.current.store.getSessions();
    const storedA = storedSessions.find((s) => s.name === 'A');
    const storedB = storedSessions.find((s) => s.id === idB);

    expect.soft(storedB?.dirty).toBe(false);
    expect.soft(storedA?.dirty).toBe(true);
    expect.soft(storedA?.serverSessionId).toBe(null);

    await advance(3 * delay);
    expect(api.post).toHaveBeenCalledTimes(1);
    expect(api.put).toHaveBeenCalledTimes(1);
  });

  it('drops the sync callback when the session is deleted during a slow POST', async () => {
    const { result } = renderScanner();

    let idA = '';
    act(() => {
      idA = result.current.store.createSession('A', [item8]).id;
    });

    await advance(delay);
    expect(api.post).toHaveBeenCalledExactlyOnceWith('/scan-sessions/', {
      name: 'A',
      items: [{ equipment_id: 8, quantity: 1 }],
    });

    let idB = '';
    act(() => {
      idB = result.current.store.createSession('B', [item9], 202).id;
    });
    act(() => {
      result.current.store.deleteSession(idA);
    });

    await releaseResponse(postGate, 101);

    await advance(3 * delay);

    expect(result.current.store.getSessions().find((s) => s.id === idA)).toBeUndefined();
    const storedB = result.current.store.getSessions().find((s) => s.id === idB);
    expect(storedB?.serverSessionId).toBe(202);
    expect(storedB?.dirty).toBe(false);
    expect(storedB?.items).toEqual([expect.objectContaining({ equipment_id: 9, quantity: 1 })]);
    expect(api.post).toHaveBeenCalledTimes(1);
    expect(api.put).not.toHaveBeenCalled();
  });

  it('does not auto-sync manual edits when enableAutoSync is false', async () => {
    const { result } = renderScanner({ enableAutoSync: false });

    let idA = '';
    act(() => {
      idA = result.current.store.createSession('A', [item8]).id;
    });

    let syncPromise: Promise<void> | undefined;
    act(() => {
      syncPromise = result.current.sync.syncNow();
    });
    expect(api.post).toHaveBeenCalledExactlyOnceWith('/scan-sessions/', {
      name: 'A',
      items: [{ equipment_id: 8, quantity: 1 }],
    });

    act(() => {
      result.current.store.updateQuantity(8, 2);
    });

    await act(async () => {
      postGate.release(101);
      await syncPromise;
    });

    await advance(3 * delay);

    const storedA = result.current.store.getSessions().find((s) => s.id === idA);
    expect(storedA?.serverSessionId).toBe(101);
    expect(storedA?.dirty).toBe(true);
    expect(api.put).not.toHaveBeenCalled();
  });

  it('surfaces a failed POST and does not retry automatically', async () => {
    vi.mocked(api.post).mockRejectedValueOnce(new Error('offline'));
    const { result } = renderScanner();

    act(() => {
      result.current.store.createSession('A', [item8]);
    });

    await advance(delay);
    expect(api.post).toHaveBeenCalledTimes(1);
    expect(result.current.sync.syncError).toBeInstanceOf(Error);
    expect(result.current.store.getActiveSession()?.dirty).toBe(true);

    await advance(3 * delay);
    expect(api.post).toHaveBeenCalledTimes(1);
    expect(api.put).not.toHaveBeenCalled();
  });
});
