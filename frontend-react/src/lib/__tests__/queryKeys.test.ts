import { describe, expect, it } from 'vitest';

import { queryKeys } from '../queryKeys';

function isPrefix(prefix: readonly unknown[], key: readonly unknown[]): boolean {
  return prefix.every((part, index) => part === key[index]);
}

describe('queryKeys', () => {
  it('builds the AD-16 key families and all-prefixes', () => {
    expect(queryKeys.projects.all()).toEqual(['projects']);
    expect(queryKeys.projects.list()).toEqual(['projects', 'list']);
    expect(queryKeys.projects.list({ page: 1 })).toEqual([
      'projects',
      'list',
      { page: 1 },
    ]);

    expect(queryKeys.project.detail(10)).toEqual(['projects', 'detail', 10]);
    expect(queryKeys.project.noteDraft(10)).toEqual([
      'note-draft',
      'project',
      10,
    ]);

    expect(queryKeys.shipments.all()).toEqual(['shipments']);
    expect(queryKeys.shipments.list(10)).toEqual(['shipments', 'list', 10]);

    expect(queryKeys.shipment.detail(10, 101)).toEqual([
      'shipments',
      'detail',
      10,
      101,
    ]);
    expect(queryKeys.shipment.detail(10)).toEqual([
      'shipments',
      'detail',
      10,
    ]);
    expect(queryKeys.shipment.bookings(10, 101)).toEqual([
      'shipments',
      'bookings',
      10,
      101,
    ]);
    expect(queryKeys.shipment.bookings(10, 101, { page: 2 })).toEqual([
      'shipments',
      'bookings',
      10,
      101,
      { page: 2 },
    ]);
    expect(queryKeys.shipment.bookingsAll()).toEqual(['shipments', 'bookings']);
    expect(queryKeys.shipment.bookingsAll(10)).toEqual([
      'shipments',
      'bookings',
      10,
    ]);

    expect(queryKeys.bookings.all()).toEqual(['bookings']);
    expect(queryKeys.bookings.list()).toEqual(['bookings', 'list']);
    expect(queryKeys.bookings.list({ page: 1 })).toEqual([
      'bookings',
      'list',
      { page: 1 },
    ]);
  });

  it('keeps every family key under its all-prefix', () => {
    expect(
      isPrefix(queryKeys.projects.all(), queryKeys.projects.list({ page: 1 })),
    ).toBe(true);
    expect(
      isPrefix(queryKeys.projects.all(), queryKeys.project.detail(10)),
    ).toBe(true);
    expect(
      isPrefix(queryKeys.projects.all(), queryKeys.project.noteDraft(10)),
    ).toBe(false);
    expect(isPrefix(['note-draft'], queryKeys.project.noteDraft(10))).toBe(true);

    expect(
      isPrefix(queryKeys.shipments.all(), queryKeys.shipments.list(10)),
    ).toBe(true);
    expect(
      isPrefix(queryKeys.shipments.all(), queryKeys.shipment.detail(10, 101)),
    ).toBe(true);
    expect(
      isPrefix(
        queryKeys.shipments.all(),
        queryKeys.shipment.bookings(10, 101, { page: 2 }),
      ),
    ).toBe(true);
    expect(
      isPrefix(queryKeys.shipments.all(), queryKeys.shipment.bookingsAll(10)),
    ).toBe(true);

    expect(
      isPrefix(queryKeys.bookings.all(), queryKeys.bookings.list({ page: 1 })),
    ).toBe(true);

    expect(
      isPrefix(queryKeys.categories.all(), queryKeys.categories.subcategories(3)),
    ).toBe(true);
    expect(
      isPrefix(queryKeys.clients.all(), queryKeys.clients.active()),
    ).toBe(true);
    expect(
      isPrefix(queryKeys.clients.all(), queryKeys.clients.detail(4)),
    ).toBe(true);
    expect(
      isPrefix(queryKeys.clients.all(), queryKeys.clients.projects(4)),
    ).toBe(true);
    expect(
      isPrefix(queryKeys.clients.all(), queryKeys.clients.search('ann')),
    ).toBe(true);
  });

  it('keeps equipment history distinct from detail and aligned with the detail prefix', () => {
    const detail = queryKeys.equipment.detail(5);
    const history = queryKeys.equipment.history(5);
    const timeline = queryKeys.equipment.timeline(5);

    expect(detail).toEqual(['equipment', 5]);
    expect(history).toEqual(['equipment', 5, 'history']);
    expect(timeline).toEqual(['equipment', 5, 'timeline']);
    expect(isPrefix(detail, history)).toBe(true);
    expect(isPrefix(detail, timeline)).toBe(true);
    expect(isPrefix(queryKeys.equipment.all(), detail)).toBe(true);
    expect(isPrefix(queryKeys.equipment.all(), history)).toBe(true);
    expect(isPrefix(queryKeys.equipment.all(), queryKeys.equipment.barcode('BC-1'))).toBe(true);
    expect(queryKeys.equipment.history(5)).not.toEqual(queryKeys.equipment.history(6));
    expect(queryKeys.equipment.list({ page: 1 })).toEqual([
      'equipment',
      'list',
      { page: 1 },
    ]);
    expect(queryKeys.equipment.barcode('BC-1')).toEqual([
      'equipment',
      'barcode',
      'BC-1',
    ]);
    expect(queryKeys.equipment.detail(null)).toEqual(['equipment', null]);
    expect(queryKeys.equipment.detail(undefined)).toEqual([
      'equipment',
      undefined,
    ]);
  });

  it('builds client, category, scanner and health keys', () => {
    expect(queryKeys.app.health()).toEqual(['app-health']);
    expect(queryKeys.categories.all()).toEqual(['categories']);
    expect(queryKeys.categories.subcategories(3)).toEqual([
      'categories',
      'subcategories',
      3,
    ]);
    expect(queryKeys.clients.all()).toEqual(['clients']);
    expect(queryKeys.clients.active()).toEqual(['clients', 'active']);
    expect(queryKeys.clients.detail(4)).toEqual(['clients', 'detail', 4]);
    expect(queryKeys.clients.projects(4)).toEqual(['clients', 'projects', 4]);
    expect(queryKeys.clients.projects()).toEqual(['clients', 'projects']);
    expect(queryKeys.clients.search('ann')).toEqual(['clients', 'search', 'ann']);
    expect(queryKeys.scanSessions.all()).toEqual(['scan-sessions']);
    expect(
      isPrefix(queryKeys.scanSessions.all(), queryKeys.scanSessions.list()),
    ).toBe(true);
    expect(queryKeys.scanSessions.list()).toEqual(['scan-sessions', 'list']);
    expect(queryKeys.scanSessions.list(2)).toEqual([
      'scan-sessions',
      'list',
      { userId: 2 },
    ]);
    expect(queryKeys.scanSessions.detail(8)).toEqual([
      'scan-sessions',
      'detail',
      8,
    ]);
    expect(
      isPrefix(
        queryKeys.scanSessions.all(),
        queryKeys.scanSessions.detail(8),
      ),
    ).toBe(true);
  });
});
