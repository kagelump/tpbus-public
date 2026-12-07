import { describe, expect, it } from 'vitest';
import {
  RECENTS_MAX,
  RECENTS_STORAGE_KEY,
  RecentsStore,
  parseRecents,
  pushRecent,
  serializeRecents,
  type RecentEntry,
} from '../src/core/recents';

const stop = (id: string, at = 1): RecentEntry => ({ kind: 'stop', id, at });
const route = (id: string, direction: 0 | 1 = 0, at = 1): RecentEntry => ({ kind: 'route', id, direction, at });
const memory = () => {
  const m = new Map<string, string>();
  let writes = 0;
  return {
    m,
    get writes() {
      return writes;
    },
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => {
      writes++;
      m.set(k, v);
    },
    removeItem: (k: string) => void m.delete(k),
  };
};

describe('recents (#328)', () => {
  it('reads corrupt, foreign and hostile payloads as no history', () => {
    expect(parseRecents(null)).toEqual([]);
    expect(parseRecents('{')).toEqual([]);
    expect(parseRecents(JSON.stringify({ version: 2, items: [stop('a')] }))).toEqual([]);
    expect(parseRecents(JSON.stringify({ version: 1, items: 'x' }))).toEqual([]);
    const raw = JSON.stringify({
      version: 1,
      items: [
        stop('tpe:L1'),
        { kind: 'stop', id: '__proto__', at: 1 },
        { kind: 'route', id: 'r', direction: 2, at: 1 },
        stop('tpe:L1'),
        route('tpe:R1', 1),
      ],
    });
    expect(parseRecents(raw)).toEqual([stop('tpe:L1'), route('tpe:R1', 1)]);
  });

  it('caps what it reads', () => {
    const many = Array.from({ length: 30 }, (_, i) => stop(`tpe:L${i}`));
    expect(parseRecents(serializeRecents(many))).toHaveLength(RECENTS_MAX);
  });

  it('moves a re-opened stop or route to the front, keeping one entry per route', () => {
    let items = [stop('a'), route('r', 0), stop('b')];
    items = pushRecent(items, stop('b', 5));
    expect(items.map(x => x.id)).toEqual(['b', 'a', 'r']);
    items = pushRecent(items, route('r', 1, 6));
    expect(items).toEqual([route('r', 1, 6), stop('b', 5), stop('a')]);
  });

  it('drops what `replaces` matches (another side of the same stop)', () => {
    const items = pushRecent(
      [stop('side-a'), stop('other')],
      stop('side-b'),
      RECENTS_MAX,
      e => e.kind === 'stop' && e.id.startsWith('side-'),
    );
    expect(items.map(x => x.id)).toEqual(['side-b', 'other']);
  });

  it('keeps the newest ten', () => {
    let items: RecentEntry[] = [];
    for (let i = 0; i < 14; i++) items = pushRecent(items, stop(`s${i}`));
    expect(items).toHaveLength(10);
    expect(items[0]!.id).toBe('s13');
    expect(items.at(-1)!.id).toBe('s4');
  });

  it('stores on the device, skips a no-op write, and clears', () => {
    const s = memory();
    const r = new RecentsStore(s);
    r.add(stop('a'));
    r.add(stop('a', 2)); // already first: nothing worth a write
    expect(s.writes).toBe(1);
    r.add(route('r'));
    expect(new RecentsStore(s).list().map(x => x.id)).toEqual(['r', 'a']);
    r.clear();
    expect(r.list()).toEqual([]);
    expect(s.m.has(RECENTS_STORAGE_KEY)).toBe(false);
  });

  it('keeps working in memory when storage throws', () => {
    const broken = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('quota');
      },
    };
    const r = new RecentsStore(broken);
    r.add(stop('a'));
    expect(r.list().map(x => x.id)).toEqual(['a']);
    expect(() => r.clear()).not.toThrow();
  });
});
