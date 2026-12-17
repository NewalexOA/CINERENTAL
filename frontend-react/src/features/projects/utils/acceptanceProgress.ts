/**
 * What the current session actually marks. The caption under the "N / M"
 * counter must follow the marks, not the project status: an ACTIVE project can
 * have accepted positions queued for revert, and a COMPLETED one can receive.
 */
export type SessionMarkKind = 'accept' | 'revert' | 'mixed' | 'none';

export function sessionMarkKind(accepted: number, reverted: number): SessionMarkKind {
  if (accepted > 0 && reverted > 0) return 'mixed';
  if (accepted > 0) return 'accept';
  if (reverted > 0) return 'revert';
  return 'none';
}

/**
 * Caption under the counter. `defaultRevert` is the session the project status
 * implies (COMPLETED — revert), used only while nothing is marked yet.
 */
export function progressCaption(kind: SessionMarkKind, defaultRevert: boolean): string {
  switch (kind) {
    case 'accept':
      return 'отмечено к приёмке';
    case 'revert':
      return 'отмечено к откату';
    case 'mixed':
      return 'изменений отмечено';
    default:
      return defaultRevert ? 'отмечено к откату' : 'отмечено к приёмке';
  }
}

/**
 * Two segments of the progress bar in percent of the whole list: green for the
 * positions to accept, amber for the ones to revert. They never overlap because
 * a booking id belongs to exactly one set.
 */
export function progressSegments(
  accepted: number,
  reverted: number,
  total: number,
): { accept: number; revert: number } {
  if (total <= 0) return { accept: 0, revert: 0 };
  return {
    accept: (accepted / total) * 100,
    revert: (reverted / total) * 100,
  };
}
