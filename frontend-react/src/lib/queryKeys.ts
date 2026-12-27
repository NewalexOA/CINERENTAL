/**
 * Single TanStack Query key factory (AD-16).
 *
 * Every query key, invalidation, removal and cache access in the frontend
 * must be built here; string literals outside this module are forbidden.
 * `all` keys are prefixes of every family key so invalidating them clears
 * the whole namespace (detail, history, lists and related caches).
 */

type ListFilters = Record<string, unknown> | readonly unknown[] | string | number;

export const queryKeys = {
  app: {
    health: () => ['app-health'] as const,
  },

  categories: {
    all: () => ['categories'] as const,
    subcategories: (parentCategoryId?: number) =>
      ['categories', 'subcategories', parentCategoryId] as const,
  },

  clients: {
    all: () => ['clients'] as const,
    active: () => ['clients', 'active'] as const,
    detail: (clientId: number) => ['clients', 'detail', clientId] as const,
    projects: (clientId?: number) =>
      clientId === undefined
        ? (['clients', 'projects'] as const)
        : (['clients', 'projects', clientId] as const),
    search: (query: string) => ['clients', 'search', query] as const,
  },

  projects: {
    all: () => ['projects'] as const,
    list: (filters?: ListFilters) =>
      filters === undefined
        ? (['projects', 'list'] as const)
        : (['projects', 'list', filters] as const),
  },

  project: {
    detail: (projectId: number) =>
      ['projects', 'detail', projectId] as const,
    // A local draft store, not a server query: keep it outside the
    // `projects` invalidation prefix so project cache refreshes never touch it.
    noteDraft: (projectId: number) =>
      ['note-draft', 'project', projectId] as const,
  },

  shipments: {
    all: () => ['shipments'] as const,
    list: (projectId: number) =>
      ['shipments', 'list', projectId] as const,
  },

  shipment: {
    all: () => ['shipments'] as const,
    detail: (projectId: number, shipmentId?: number) =>
      shipmentId === undefined
        ? (['shipments', 'detail', projectId] as const)
        : (['shipments', 'detail', projectId, shipmentId] as const),
    bookings: (projectId: number, shipmentId: number, filters?: ListFilters) =>
      filters === undefined
        ? (['shipments', 'bookings', projectId, shipmentId] as const)
        : (['shipments', 'bookings', projectId, shipmentId, filters] as const),
    bookingsAll: (projectId?: number) =>
      projectId === undefined
        ? (['shipments', 'bookings'] as const)
        : (['shipments', 'bookings', projectId] as const),
  },

  bookings: {
    all: () => ['bookings'] as const,
    list: (filters?: ListFilters) =>
      filters === undefined
        ? (['bookings', 'list'] as const)
        : (['bookings', 'list', filters] as const),
  },

  equipment: {
    all: () => ['equipment'] as const,
    list: (filters?: ListFilters) =>
      filters === undefined
        ? (['equipment', 'list'] as const)
        : (['equipment', 'list', filters] as const),
    detail: (equipmentId: number | null | undefined) =>
      ['equipment', equipmentId] as const,
    history: (equipmentId: number | null | undefined) =>
      ['equipment', equipmentId, 'history'] as const,
    timeline: (equipmentId: number | null | undefined) =>
      ['equipment', equipmentId, 'timeline'] as const,
    barcode: (barcode: string) => ['equipment', 'barcode', barcode] as const,
  },

  scanSessions: {
    all: () => ['scan-sessions'] as const,
    list: (userId?: number) =>
      userId === undefined
        ? (['scan-sessions', 'list'] as const)
        : (['scan-sessions', 'list', { userId }] as const),
    detail: (sessionId: number) =>
      ['scan-sessions', 'detail', sessionId] as const,
  },
} as const;
