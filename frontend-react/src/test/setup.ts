import '@testing-library/jest-dom/vitest';

/**
 * In-memory `Storage` for tests.
 *
 * Node >= 22 exposes an experimental global `localStorage` that resolves to
 * `undefined` unless the process runs with `--localstorage-file`, and in the
 * merged jsdom global it shadows the jsdom implementation. Install a working
 * one when that happened, so code that persists UI state sees the real API.
 */
class MemoryStorage {
  #store = new Map<string, string>();

  get length(): number {
    return this.#store.size;
  }

  clear(): void {
    this.#store.clear();
  }

  getItem(key: string): string | null {
    return this.#store.get(key) ?? null;
  }

  key(index: number): string | null {
    return Array.from(this.#store.keys())[index] ?? null;
  }

  removeItem(key: string): void {
    this.#store.delete(key);
  }

  setItem(key: string, value: string): void {
    this.#store.set(key, String(value));
  }
}

/** Read a global that may be a throwing getter on some runtimes. */
function readGlobal(name: string): unknown {
  try {
    return (globalThis as Record<string, unknown>)[name];
  } catch {
    return undefined;
  }
}

if (readGlobal('localStorage') === undefined) {
  // The `Storage` constructor is installed together with `localStorage`: the
  // suites spy on `Storage.prototype.setItem`, so the storage instance must
  // inherit from the global `Storage`.
  Object.defineProperty(globalThis, 'Storage', {
    value: MemoryStorage,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'localStorage', {
    value: new MemoryStorage(),
    configurable: true,
    writable: true,
  });
}

// Installed independently: one unusable global must not decide another.
if (readGlobal('sessionStorage') === undefined) {
  Object.defineProperty(globalThis, 'sessionStorage', {
    value: new MemoryStorage(),
    configurable: true,
    writable: true,
  });
}
