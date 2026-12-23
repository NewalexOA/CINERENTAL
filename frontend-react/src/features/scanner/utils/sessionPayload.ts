import type { ScanSession, ScanSessionPayload } from '../types/scanner.types';

/**
 * Compare a local session against the payload that was sent to the server.
 * Checks name, item count, and each pair at the same position by equipment_id and quantity.
 * Ignores local metadata, addedAt, updatedAt, server id, and enriched equipment fields.
 */
export function matchesSessionPayload(session: ScanSession, sent: ScanSessionPayload): boolean {
  if (session.name !== sent.name) {
    return false;
  }

  if (session.items.length !== sent.items.length) {
    return false;
  }

  return session.items.every((item, i) => {
    const sentItem = sent.items[i];
    return item.equipment_id === sentItem.equipment_id && item.quantity === sentItem.quantity;
  });
}
