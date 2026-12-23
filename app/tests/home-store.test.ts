import { describe, it, expect } from 'vitest';
import {
  HomeStore,
  HOME_STORAGE_KEY,
  HOME_STORE_VERSION,
  MIGRATIONS,
  loadHomeStore,
  emptyHomeStore,
  normalizeHomeStore,
  parseHomeStore,
  addFavoriteStop,
  removeFavoriteStop,
  favoriteIds,
  isFavorite,
  homeAlreadyOpen,
  remapFavorites,
  type StorageLike,
} from '../src/core/home-store';

const memory = (): StorageLike & { raw: Map<string, string> } => {
  const raw = new Map<string, string>();
  return {
    raw,
    getItem: k => raw.get(k) ?? null,
    setItem: (k, v) => {
      raw.set(k, v);
    },
  };
};

describe('favourites store', () => {
  it('keeps physical locations by id, in the order added, and reloads them', () => {
    const mem = memory(),
      s = new HomeStore(mem, () => 1234);
    expect(s.favorites()).toEqual([]);
    s.addFavorite('tpe:L1');
    s.addFavorite('tpe:L2');
    s.addFavorite('tpe:L1'); // a repeat is a no-op
    expect(s.favorites()).toEqual(['tpe:L1', 'tpe:L2']);
    expect(JSON.parse(mem.getItem(HOME_STORAGE_KEY)!)).toMatchObject({
      version: 1,
      order: ['tpe:L1', 'tpe:L2'],
      stops: { 'tpe:L1': { id: 'tpe:L1', addedAt: 1234 } },
    });
    expect(new HomeStore(mem).favorites()).toEqual(['tpe:L1', 'tpe:L2']);
  });
  it('opposite sides of one stop are distinct favourites; removing one keeps the other', () => {
    const mem = memory(),
      s = new HomeStore(mem);
    s.addFavorite('tpe:L10');
    s.addFavorite('tpe:L11');
    s.removeFavorite('tpe:L10');
    expect(s.favorites()).toEqual(['tpe:L11']);
    expect(Object.keys(s.snapshot().stops)).toEqual(['tpe:L11']);
    expect(new HomeStore(mem).favorites()).toEqual(['tpe:L11']);
    s.removeFavorite('tpe:nothing');
    expect(s.favorites()).toEqual(['tpe:L11']);
  });
  it('toggleFavorite adds then removes and reports the new state', () => {
    const s = new HomeStore(memory());
    expect(s.toggleFavorite('tpe:L1')).toBe(true);
    expect(s.isFavorite('tpe:L1')).toBe(true);
    expect(s.toggleFavorite('tpe:L1')).toBe(false);
    expect(s.isFavorite('tpe:L1')).toBe(false);
    expect(s.toggleFavorite('__proto__')).toBe(false);
  });
  it('multi-favorites regression: saving A then B from route mode keeps both; toggling B off leaves A', () => {
    const mem = memory(),
      s = new HomeStore(mem);
    expect(s.toggleFavorite('tpe:L-A')).toBe(true); // route-row ☆ on stop A
    expect(s.toggleFavorite('tpe:L-B')).toBe(true); // route-row ☆ on stop B: must append, never replace A
    expect(s.favorites()).toEqual(['tpe:L-A', 'tpe:L-B']);
    expect(s.isFavorite('tpe:L-A')).toBe(true);
    expect(s.isFavorite('tpe:L-B')).toBe(true);
    expect(new HomeStore(mem).favorites()).toEqual(['tpe:L-A', 'tpe:L-B']);
    expect(s.toggleFavorite('tpe:L-B')).toBe(false); // toggle B off from its route row
    expect(s.favorites()).toEqual(['tpe:L-A']); // A remains saved
    expect(s.isFavorite('tpe:L-A')).toBe(true);
    expect(s.isFavorite('tpe:L-B')).toBe(false);
    expect(new HomeStore(mem).favorites()).toEqual(['tpe:L-A']);
  });
  it('an older store (single home stop, or several) loads all its saved ids without rewriting storage', () => {
    const old = JSON.stringify({
      version: 1,
      order: ['tpe:L2', 'tpe:L1'],
      stops: {
        'tpe:L1': { id: 'tpe:L1', addedAt: 1, pinned: ['tpe:R1:0'], hidden: [] },
        'tpe:L2': { id: 'tpe:L2', addedAt: 2, pinned: [], hidden: [] },
      },
    });
    const mem = memoryWith(old),
      s = new HomeStore(mem);
    expect(s.favorites()).toEqual(['tpe:L2', 'tpe:L1']);
    expect(mem.getItem(HOME_STORAGE_KEY)).toBe(old);
    s.addFavorite('tpe:L3');
    expect(JSON.parse(mem.getItem(HOME_STORAGE_KEY)!).order).toEqual(['tpe:L2', 'tpe:L1', 'tpe:L3']);
  });
  it('⌂ on the already-open saved side must not reload it; another side of the same place or another place does', () => {
    expect(homeAlreadyOpen('place:A', 'tpe:L1', 'tpe:L1', 'place:A')).toBe(true);
    expect(homeAlreadyOpen('place:A', 'tpe:L2', 'tpe:L1', 'place:A')).toBe(false); // same place, the other side is selected: switch to the saved side
    expect(homeAlreadyOpen('place:B', 'tpe:L1', 'tpe:L1', 'place:A')).toBe(false);
    expect(homeAlreadyOpen(null, null, 'tpe:L1', 'place:A')).toBe(false); // nothing open
    expect(homeAlreadyOpen('place:A', 'tpe:L1', null, null)).toBe(false); // nothing saved
  });
  it('pure helpers do not mutate their input', () => {
    const a = addFavoriteStop(emptyHomeStore(), 'tpe:L1', 5),
      b = addFavoriteStop(a, 'tpe:L2', 6);
    expect(favoriteIds(a)).toEqual(['tpe:L1']);
    expect(favoriteIds(b)).toEqual(['tpe:L1', 'tpe:L2']);
    expect(addFavoriteStop(b, 'tpe:L2')).toBe(b);
    expect(addFavoriteStop(a, '__proto__')).toBe(a);
    expect(isFavorite(b, 'tpe:L2')).toBe(true);
    expect(isFavorite(a, 'tpe:L2')).toBe(false);
    const c = removeFavoriteStop(b, 'tpe:L1');
    expect(favoriteIds(c)).toEqual(['tpe:L2']);
    expect(favoriteIds(b)).toEqual(['tpe:L1', 'tpe:L2']);
    expect(removeFavoriteStop(emptyHomeStore(), 'tpe:L1')).toEqual(emptyHomeStore());
  });
  it('defensively ignores corrupt JSON, future versions and malformed entries', () => {
    expect(parseHomeStore('{')).toEqual(emptyHomeStore());
    expect(parseHomeStore(JSON.stringify({ version: 2, order: ['tpe:L1'], stops: { 'tpe:L1': { id: 'tpe:L1' } } }))).toEqual(
      emptyHomeStore(),
    );
    const d = normalizeHomeStore({
      version: 1,
      order: ['tpe:L1', 'tpe:L1', 'tpe:missing', 7, 'tpe:L2'],
      stops: {
        'tpe:L1': { addedAt: 'bad', pinned: ['tpe:R1:0', 'tpe:R1:0'], hidden: ['tpe:R1:0', 'tpe:R1:1', 3] },
        'tpe:L2': { addedAt: 4, pinned: null, hidden: 'nope' },
        'tpe:L3': { addedAt: 2 },
        bad: 'not an entry',
      },
    });
    expect(d.order).toEqual(['tpe:L1', 'tpe:L2', 'tpe:L3']);
    expect(d.stops['tpe:L1']).toMatchObject({ addedAt: 0, pinned: [], hidden: ['tpe:R1:0', 'tpe:R1:1'] });
    expect(d.stops['tpe:L2']).toMatchObject({ addedAt: 4, pinned: [], hidden: [] });
    expect(d.stops['tpe:L3']).toMatchObject({ addedAt: 2, pinned: [], hidden: [] });
  });
  it('does not crash or lose the in-session selection when storage throws', () => {
    const bad: StorageLike = {
      getItem() {
        throw new Error('blocked');
      },
      setItem() {
        throw new Error('quota');
      },
    };
    const s = new HomeStore(bad);
    expect(() => s.addFavorite('tpe:L1')).not.toThrow();
    expect(s.favorites()).toEqual(['tpe:L1']);
  });

  it('ids that collide with Object.prototype members cannot crash or poison the store', () => {
    for (const bad of ['toString', 'hasOwnProperty', 'valueOf']) {
      const s = new HomeStore(memoryWith(JSON.stringify({ version: 1, order: [bad], stops: {} })));
      expect(s.favorites()).toEqual([]);
    }
    const s = new HomeStore(memory());
    s.addFavorite('tpe:L1');
    s.addFavorite('constructor');
    s.addFavorite('__proto__');
    expect(s.favorites()).toEqual(['tpe:L1']);
  });
  it('an unrecognised (newer) version is not trusted, but is backed up before the first write', () => {
    const future = JSON.stringify({
      version: 9,
      order: ['tpe:L1'],
      stops: { 'tpe:L1': { id: 'tpe:L1', addedAt: 1, pinned: [], hidden: [] } },
      extra: true,
    });
    const mem = memoryWith(future),
      s = new HomeStore(mem);
    expect(s.loadStatus).toBe('unrecognized');
    expect(s.favorites()).toEqual([]);
    expect(mem.getItem(HOME_STORAGE_KEY)).toBe(future); // reading alone never rewrites it
    s.addFavorite('tpe:L2');
    expect(mem.getItem(`${HOME_STORAGE_KEY}.backup`)).toBe(future);
    expect(JSON.parse(mem.getItem(HOME_STORAGE_KEY)!).version).toBe(HOME_STORE_VERSION);
    s.addFavorite('tpe:L3'); // later writes do not touch the backup
    expect(mem.getItem(`${HOME_STORAGE_KEY}.backup`)).toBe(future);
  });
  it('an existing backup is never replaced, and corrupt JSON is preserved too', () => {
    const mem = memoryWith('{not json');
    mem.raw.set(`${HOME_STORAGE_KEY}.backup`, 'older');
    const s = new HomeStore(mem);
    expect(s.loadStatus).toBe('corrupt');
    s.addFavorite('tpe:L1');
    expect(mem.getItem(`${HOME_STORAGE_KEY}.backup`)).toBe('older');
    const mem2 = memoryWith('{not json');
    new HomeStore(mem2).addFavorite('tpe:L1');
    expect(mem2.getItem(`${HOME_STORAGE_KEY}.backup`)).toBe('{not json');
  });
  it('a healthy or empty store writes no backup', () => {
    const mem = memory(),
      s = new HomeStore(mem);
    expect(s.loadStatus).toBe('empty');
    s.addFavorite('tpe:L1');
    expect(mem.getItem(`${HOME_STORAGE_KEY}.backup`)).toBeNull();
    const again = new HomeStore(mem);
    expect(again.loadStatus).toBe('ok');
    again.addFavorite('tpe:L2');
    expect(mem.getItem(`${HOME_STORAGE_KEY}.backup`)).toBeNull();
  });
  it('older versions upgrade through MIGRATIONS; the current version always has its steps', () => {
    for (let v = 1; v < HOME_STORE_VERSION; v++) expect(MIGRATIONS[v], `missing migration ${v}→${v + 1}`).toBeTypeOf('function');
    MIGRATIONS[0] = o => ({ ...o, version: 1, stops: o.saved });
    try {
      const l = loadHomeStore(
        JSON.stringify({
          version: 0,
          order: ['tpe:L1'],
          saved: { 'tpe:L1': { id: 'tpe:L1', addedAt: 2, pinned: ['tpe:R1:0'], hidden: [] } },
        }),
      );
      expect(l.status).toBe('migrated');
      expect(l.data.stops['tpe:L1']!.pinned).toEqual(['tpe:R1:0']);
    } finally {
      delete MIGRATIONS[0];
    }
  });
  it('reopening with no storage access (private mode, evicted) starts empty and keeps working in-session', () => {
    const broken: StorageLike = {
      getItem() {
        throw new Error('denied');
      },
      setItem() {
        throw new Error('quota');
      },
    };
    const s = new HomeStore(broken);
    s.addFavorite('tpe:L1');
    expect(s.favorites()).toEqual(['tpe:L1']);
  });
});

function memoryWith(raw: string) {
  const m = memory();
  m.raw.set(HOME_STORAGE_KEY, raw);
  return m;
}

describe('favourites follow folded location ids', () => {
  const saved = () => {
    let d = addFavoriteStop(emptyHomeStore(), 'tpe:L1', 1);
    d = addFavoriteStop(d, 'ntpc:L7', 2);
    d = addFavoriteStop(d, 'tpe:L2', 3);
    return d;
  };
  const listedExcept =
    (...gone: string[]) =>
    (id: string) =>
      !gone.includes(id);
  it('moves a favourite whose id was folded to the id it was folded into, in the same place in the order', () => {
    const d = {
      ...saved(),
      stops: { ...saved().stops, 'ntpc:L7': { id: 'ntpc:L7', addedAt: 2, pinned: ['ntpc:R1:0'], hidden: ['ntpc:R2:1'] } },
    };
    const next = remapFavorites(d, { 'ntpc:L7': 'tpe:L9' }, listedExcept('ntpc:L7'));
    expect(next.order).toEqual(['tpe:L1', 'tpe:L9', 'tpe:L2']);
    expect(next.stops['tpe:L9']).toEqual({ id: 'tpe:L9', addedAt: 2, pinned: ['ntpc:R1:0'], hidden: ['ntpc:R2:1'] });
    expect(next.stops['ntpc:L7']).toBeUndefined();
  });
  it('merges into the target when both are saved, keeping the earlier place and both sets of choices', () => {
    let d = saved();
    d = {
      ...d,
      stops: {
        ...d.stops,
        'tpe:L1': { ...d.stops['tpe:L1']!, pinned: ['tpe:R1:0'] },
        'ntpc:L7': { ...d.stops['ntpc:L7']!, pinned: ['ntpc:R1:0'], hidden: ['tpe:R1:0'] },
      },
    };
    const next = remapFavorites(d, { 'ntpc:L7': 'tpe:L1' }, listedExcept('ntpc:L7'));
    expect(next.order).toEqual(['tpe:L1', 'tpe:L2']);
    expect(next.stops['tpe:L1']).toEqual({ id: 'tpe:L1', addedAt: 1, pinned: ['ntpc:R1:0'], hidden: ['tpe:R1:0'] });
  });
  it('follows a shared stop to the other city when only that one lists its number, both ways', () => {
    const d = addFavoriteStop(addFavoriteStop(emptyHomeStore(), 'tpe:L1000521', 1), 'ntpc:L430', 2);
    const next = remapFavorites(d, undefined, id => id === 'ntpc:L1000521' || id === 'tpe:L430', ['tpe', 'ntpc']);
    expect(next.order).toEqual(['ntpc:L1000521', 'tpe:L430']);
    // an id of a third source is never moved, and a stop neither city lists stays as saved
    const other = addFavoriteStop(emptyHomeStore(), 'kl:L5', 1);
    expect(remapFavorites(other, undefined, id => id !== 'kl:L5', ['tpe', 'ntpc', 'kl'])).toBe(other);
    expect(remapFavorites(d, undefined, () => false, ['tpe', 'ntpc'])).toBe(d);
  });
  it('leaves a favourite of a city the index does not have, though the other city lists its number', () => {
    const d = addFavoriteStop(emptyHomeStore(), 'ntpc:L4139', 1);
    expect(remapFavorites(d, undefined, id => id === 'tpe:L4139', ['tpe'])).toBe(d);
    expect(remapFavorites(d, undefined, id => id === 'tpe:L4139')).toBe(d);
  });
  it('leaves an id the index still lists, and returns the same object when nothing moves', () => {
    const d = saved();
    expect(remapFavorites(d, { 'ntpc:L7': 'tpe:L9' }, () => true)).toBe(d);
    expect(remapFavorites(d, undefined, () => false)).toBe(d);
    expect(remapFavorites(d, { 'ntpc:L8': 'tpe:L9' }, () => false)).toBe(d);
    expect(remapFavorites(d, { 'ntpc:L7': 'tpe:L9' }, listedExcept('ntpc:L7', 'tpe:L9'))).toBe(d); // the target is not listed either
  });
  it('persists the move once, through the store', () => {
    const storage = memory();
    const store = new HomeStore(storage, () => 0);
    store.addFavorite('ntpc:L7');
    store.followAliases({ 'ntpc:L7': 'tpe:L9' }, id => id !== 'ntpc:L7');
    expect(store.favorites()).toEqual(['tpe:L9']);
    expect(JSON.parse(storage.raw.get(HOME_STORAGE_KEY)!).order).toEqual(['tpe:L9']);
    expect(new HomeStore(storage).favorites()).toEqual(['tpe:L9']);
  });
});
