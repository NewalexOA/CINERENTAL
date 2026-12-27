import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../../../../frontend/static/js/utils/api.js', () => ({
  api: {
    get: vi.fn(async () => []),
    patch: vi.fn(),
    post: vi.fn(),
  },
}));

function chain() {
  const obj: Record<string, unknown> = {};
  obj.daterangepicker = vi.fn(() => obj);
  obj.on = vi.fn(() => obj);
  obj.val = vi.fn(() => '');
  obj.data = vi.fn(() => undefined);
  return obj;
}

function installJQueryStub() {
  const $ = vi.fn(() => chain()) as unknown as {
    (...args: unknown[]): ReturnType<typeof chain>;
    fn: Record<string, unknown>;
  };
  $.fn = {};
  (globalThis as unknown as { $: unknown }).$ = $;
  return $;
}

describe('legacy projects-new scan session loading', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    history.replaceState({}, '', '/projects/new?session_id=s1');
    installJQueryStub();
    document.body.innerHTML = `
      <form id="newProjectForm"></form>
      <div id="equipmentList" class="d-none">
        <table><tbody id="equipmentItems"></tbody></table>
      </div>
      <div id="noEquipmentMessage"></div>
      <span id="equipmentCount"></span>
      <span id="totalItems"></span>
      <div id="sessionName"></div>
      <div id="sessionCreated"></div>
      <div id="sessionItems"></div>
    `;
    localStorage.setItem(
      'equipment_scan_sessions',
      JSON.stringify([
        {
          id: 's1',
          name: 'Сессия сканера',
          items: [{ equipment_id: 1, name: 'Камера' }],
          updatedAt: '2026-05-10T09:00:00Z',
        },
      ]),
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    history.replaceState({}, '', '/projects/new');
    delete (globalThis as unknown as { $?: unknown }).$;
  });

  it('loads a saved scan session and formats its timestamp without a ReferenceError', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.resetModules();

    // @ts-expect-error legacy ES module outside the TypeScript project
    await import('../../../../../../frontend/static/js/projects-new.js');
    document.dispatchEvent(new Event('DOMContentLoaded'));

    await vi.waitFor(() => {
      expect(document.getElementById('sessionName')!.textContent).toBe(
        'Сессия сканера',
      );
      expect(document.getElementById('sessionItems')!.textContent).toBe('1');
    });

    const created = document.getElementById('sessionCreated')!.textContent ?? '';
    expect(created).not.toBe('');
    expect(created).not.toBe('-');
    expect(created).not.toBe('2026-05-10T09:00:00Z');
    expect(created).toMatch(/\d{2}\.\d{2}\.\d{4}/);
    expect(consoleError).not.toHaveBeenCalled();
  });
});
