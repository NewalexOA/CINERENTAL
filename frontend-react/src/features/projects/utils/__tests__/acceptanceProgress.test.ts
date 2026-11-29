import { describe, expect, it } from 'vitest';

import {
  progressCaption,
  progressSegments,
  sessionMarkKind,
} from '../acceptanceProgress';

describe('acceptanceProgress', () => {
  it('names the kind from the marks, not from the project status', () => {
    expect(sessionMarkKind(0, 0)).toBe('none');
    expect(sessionMarkKind(2, 0)).toBe('accept');
    expect(sessionMarkKind(0, 1)).toBe('revert');
    expect(sessionMarkKind(1, 1)).toBe('mixed');
  });

  it('captions every kind and falls back to the project default when nothing is marked', () => {
    expect(progressCaption('accept', true)).toBe('отмечено к приёмке');
    expect(progressCaption('revert', false)).toBe('отмечено к откату');
    expect(progressCaption('mixed', false)).toBe('изменений отмечено');
    expect(progressCaption('none', false)).toBe('отмечено к приёмке');
    expect(progressCaption('none', true)).toBe('отмечено к откату');
  });

  it('splits the bar by set, so the two segments never sum past the list', () => {
    expect(progressSegments(0, 0, 10)).toEqual({ accept: 0, revert: 0 });
    expect(progressSegments(5, 2, 10)).toEqual({ accept: 50, revert: 20 });
    expect(progressSegments(1, 0, 0)).toEqual({ accept: 0, revert: 0 });
  });
});
