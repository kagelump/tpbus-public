import { describe, it, expect } from 'vitest';
import { previousPageNote } from '../src/ui/dev-lifecycle';

describe('dev log: a page that never unloaded', () => {
  const now = 1_000_000;
  it('says nothing for a first launch or a page that unloaded normally', () => {
    expect(previousPageNote(null, now)).toBeNull();
    expect(previousPageNote({ startedAt: now - 60_000, at: now - 2000, ended: true }, now)).toBeNull();
  });
  it('flags a page replaced at once (the web view process was killed)', () => {
    const note = previousPageNote({ startedAt: now - 22_000, at: now - 3000 }, now)!;
    expect(note).toContain('replaced without unloading');
    expect(note).toContain('it had run 19s');
  });
  it('flags a page that stopped beating long ago (killed in the background)', () => {
    expect(previousPageNote({ startedAt: now - 600_000, at: now - 300_000 }, now)).toContain('stopped beating 300s ago');
  });
  it('ignores a broken record', () => {
    expect(previousPageNote({ startedAt: NaN, at: now } as any, now)).toBeNull();
  });
});
