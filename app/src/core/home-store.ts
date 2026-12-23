// Versioned, defensive on-device store for the favourite stops (the key and type names keep their "home" origin so saved data carries over).
// Each favourite is one physical boarding location, keyed by StopLocation.id (a name is never the identity), kept in the order it was added.
import type { Id } from './types';

export const HOME_STORAGE_KEY = 'tpbus.home.v1';
export const HOME_STORE_VERSION = 1 as const;

export interface HomeSavedStop {
  /** Equal to its key in HomeStoreData.stops; the StopLocation.id. */
  id: Id;
  /** Insertion time, used only for a stable fallback order. */
  addedAt: number;
  /** `${routeId}:${direction}` choices, never names. Pinned rows sort first. */
  pinned: string[];
  /** `${routeId}:${direction}` choices hidden from the board but restorable in edit mode. */
  hidden: string[];
}
export interface HomeStoreData {
  version: typeof HOME_STORE_VERSION;
  /** Saved order. IDs not present in `stops` are dropped on load. */
  order: Id[];
  /** Keyed by StopLocation.id, exactly as the source identifies a physical boarding location. */
  stops: Record<Id, HomeSavedStop>;
}
export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** Own-property lookup: ids such as "toString" must never resolve through Object.prototype. */
const stopOf = (data: HomeStoreData, id: Id): HomeSavedStop | undefined => (Object.hasOwn(data.stops, id) ? data.stops[id] : undefined);

export const emptyHomeStore = (): HomeStoreData => ({ version: HOME_STORE_VERSION, order: [], stops: {} });

const safeId = (v: unknown): Id | null => {
  if (typeof v !== 'string') return null;
  const id = v.trim();
  return id && id !== '__proto__' && id !== 'constructor' && id !== 'prototype' ? id : null;
};
const uniqueStrings = (v: unknown): string[] => {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  for (const x of v) {
    if (typeof x !== 'string') continue;
    const s = x.trim();
    if (!s || s === '__proto__' || s === 'constructor' || s === 'prototype') continue;
    if (!out.includes(s)) out.push(s);
  }
  return out;
};

/**
 * Storage migration policy (decide before the first public build; real users will hold saved stops):
 *  - A stored version OLDER than HOME_STORE_VERSION is upgraded one step at a time through MIGRATIONS[v]
 *    (version v → v+1). Bumping HOME_STORE_VERSION without adding the step here is a bug; tests enforce it.
 *  - A version NEWER than this build knows (user downgraded) or an unreadable payload is never trusted and
 *    never destroyed: the session starts empty, and the first write first copies the original text to
 *    `${key}.backup` (kept if a backup already exists) so a newer build or a repair can recover it.
 *  - Saved ids are source location ids, so a feed that drops a location only changes how it displays
 *    ('missing'); the saved choice itself is kept until the user removes it.
 */
export const MIGRATIONS: Record<number, (o: Record<string, unknown>) => Record<string, unknown>> = {};
export type HomeLoadStatus = 'empty' | 'ok' | 'migrated' | 'unrecognized' | 'corrupt';

export function loadHomeStore(raw: string | null | undefined): { data: HomeStoreData; status: HomeLoadStatus } {
  if (!raw) return { data: emptyHomeStore(), status: 'empty' };
  let o: unknown;
  try {
    o = JSON.parse(raw);
  } catch {
    return { data: emptyHomeStore(), status: 'corrupt' };
  }
  if (!o || typeof o !== 'object' || Array.isArray(o)) return { data: emptyHomeStore(), status: 'corrupt' };
  let cur = o as Record<string, unknown>,
    migrated = false;
  while (typeof cur.version === 'number' && cur.version < HOME_STORE_VERSION && MIGRATIONS[cur.version]) {
    const from = cur.version,
      next = MIGRATIONS[from]!(cur);
    if (next.version !== from + 1) return { data: emptyHomeStore(), status: 'unrecognized' };
    cur = next;
    migrated = true;
  }
  if (cur.version !== HOME_STORE_VERSION) return { data: emptyHomeStore(), status: 'unrecognized' };
  return { data: normalizeHomeStore(cur), status: migrated ? 'migrated' : 'ok' };
}

/** Parse anything from storage/JSON. A corrupt, unknown-version or hostile payload becomes an empty store. */
export function normalizeHomeStore(raw: unknown): HomeStoreData {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return emptyHomeStore();
  const o = raw as Record<string, unknown>;
  if (o.version !== HOME_STORE_VERSION) return emptyHomeStore();
  const out = emptyHomeStore();
  const rawStops = o.stops && typeof o.stops === 'object' && !Array.isArray(o.stops) ? (o.stops as Record<string, unknown>) : {};
  for (const [key, value] of Object.entries(rawStops)) {
    const id = safeId(key);
    if (!id || !value || typeof value !== 'object' || Array.isArray(value)) continue;
    const v = value as Record<string, unknown>;
    const addedAt = typeof v.addedAt === 'number' && Number.isFinite(v.addedAt) ? v.addedAt : 0;
    const hidden = uniqueStrings(v.hidden);
    const pinned = uniqueStrings(v.pinned).filter(k => !hidden.includes(k));
    out.stops[id] = { id, addedAt, pinned, hidden };
  }
  const seen = new Set<Id>();
  if (Array.isArray(o.order))
    for (const x of o.order) {
      const id = safeId(x);
      if (id && stopOf(out, id) && !seen.has(id)) {
        out.order.push(id);
        seen.add(id);
      }
    }
  // Objects from an older writer may not have an order; append deterministically rather than losing stops.
  const missing = Object.values(out.stops)
    .filter(s => !seen.has(s.id))
    .sort((a, b) => a.addedAt - b.addedAt || a.id.localeCompare(b.id, 'en', { numeric: true }));
  for (const s of missing) out.order.push(s.id);
  return out;
}
export function parseHomeStore(raw: string | null | undefined): HomeStoreData {
  if (!raw) return emptyHomeStore();
  try {
    return normalizeHomeStore(JSON.parse(raw));
  } catch {
    return emptyHomeStore();
  }
}
export const serializeHomeStore = (data: HomeStoreData): string => JSON.stringify(data);
export function readHomeStore(storage: StorageLike | null, key = HOME_STORAGE_KEY): HomeStoreData {
  if (!storage) return emptyHomeStore();
  try {
    return parseHomeStore(storage.getItem(key));
  } catch {
    return emptyHomeStore();
  }
}

/** Favourite ids in saved order. */
export const favoriteIds = (data: HomeStoreData): Id[] => data.order.slice();
export const isFavorite = (data: HomeStoreData, id: Id): boolean => {
  const c = safeId(id);
  return !!c && stopOf(data, c) !== undefined;
};
/** Append a favourite (no-op when it is already saved or the id is unusable). */
export function addFavoriteStop(data: HomeStoreData, id: Id, now = Date.now()): HomeStoreData {
  const clean = safeId(id);
  if (!clean || stopOf(data, clean)) return data;
  return { ...data, order: [...data.order, clean], stops: { ...data.stops, [clean]: { id: clean, addedAt: now, pinned: [], hidden: [] } } };
}
export function removeFavoriteStop(data: HomeStoreData, id: Id): HomeStoreData {
  const clean = safeId(id);
  if (!clean || !stopOf(data, clean)) return data;
  const stops = { ...data.stops };
  delete stops[clean];
  return { ...data, order: data.order.filter(x => x !== clean), stops };
}
/**
 * Favourites saved under a location id the index no longer lists, moved to the id it was folded into (`StaticIndex.locationAliases`:
 * a New Taipei boarding side that is now shown as the Taipei one of the same kerb), or to the same number under the other city: the two
 * cities number shared stops alike, and the id goes from `tpe:L1000521` to `ntpc:L1000521` when Taipei's feed stops listing the stop.
 * That needs the id's own city in `sources` (the index's cities): one that failed to load has not dropped the stop.
 * The saved place in the order, its time and its
 * pinned/hidden choices are kept; when the target is saved too, the two merge into the target's entry. An id the index still lists is
 * never moved, nor moved to an id the index does not list. A move is not undone if a later index splits the sides again: the favourite
 * stays on the Taipei side, which still exists. Returns `data` itself when nothing changes.
 */
export function remapFavorites(
  data: HomeStoreData,
  aliases: Record<Id, Id> | undefined,
  listed: (id: Id) => boolean,
  sources: readonly string[] = [],
): HomeStoreData {
  const to = (id: Id): Id | null => {
    const [, city, n] = /^(tpe|ntpc):(.+)$/.exec(id) ?? [];
    const t =
      aliases && Object.hasOwn(aliases, id)
        ? safeId(aliases[id])
        : city && sources.includes(city)
          ? `${city === 'tpe' ? 'ntpc' : 'tpe'}:${n}`
          : null;
    return t && t !== id && !listed(id) && listed(t) ? t : null;
  };
  if (!data.order.some(id => to(id))) return data;
  const stops: Record<Id, HomeSavedStop> = {},
    order: Id[] = [];
  for (const id of data.order) {
    const s = stopOf(data, id)!,
      key = to(id) ?? id,
      prev = Object.hasOwn(stops, key) ? stops[key] : undefined;
    if (!prev) {
      stops[key] = { ...s, id: key };
      order.push(key);
      continue;
    }
    const hidden = [...new Set([...prev.hidden, ...s.hidden])];
    stops[key] = {
      id: key,
      addedAt: Math.min(prev.addedAt, s.addedAt),
      pinned: [...new Set([...prev.pinned, ...s.pinned])].filter(k => !hidden.includes(k)),
      hidden,
    };
  }
  return { ...data, order, stops };
}
/** True when a saved boarding side's own place is the one already on screen, so the favorite action must not reload it (that would reset arrivals and restart polling). */
export const homeAlreadyOpen = (openPlaceId: Id | null, openLocId: Id | null, homeLocId: Id | null, homePlaceId: Id | null): boolean =>
  !!homeLocId && !!homePlaceId && openPlaceId === homePlaceId && openLocId === homeLocId;

/** Thin localStorage wrapper. Storage failures (private mode/quota) never break the app for this session. */
export class HomeStore {
  private state: HomeStoreData;
  /** How the stored payload was understood at construction. Anything other than empty/ok/migrated was not trusted. */
  readonly loadStatus: HomeLoadStatus;
  private rawToPreserve: string | null = null;
  constructor(
    private storage: StorageLike | null,
    private now: () => number = Date.now,
    private key = HOME_STORAGE_KEY,
  ) {
    let raw: string | null = null;
    try {
      raw = storage ? storage.getItem(key) : null;
    } catch {
      /* storage unavailable */
    }
    const loaded = loadHomeStore(raw);
    this.state = loaded.data;
    this.loadStatus = loaded.status;
    if (raw && (loaded.status === 'unrecognized' || loaded.status === 'corrupt')) this.rawToPreserve = raw;
  }
  snapshot(): HomeStoreData {
    return this.state;
  }
  /** Saved favourites, oldest first. */
  favorites(): Id[] {
    return favoriteIds(this.state);
  }
  isFavorite(id: Id): boolean {
    return isFavorite(this.state, id);
  }
  addFavorite(id: Id): void {
    this.commit(addFavoriteStop(this.state, id, this.now()));
  }
  removeFavorite(id: Id): void {
    this.commit(removeFavoriteStop(this.state, id));
  }
  /** Follow folded location ids (`remapFavorites`) once an index is in use; saved only when something moved. */
  followAliases(aliases: Record<Id, Id> | undefined, listed: (id: Id) => boolean, sources?: readonly string[]): void {
    this.commit(remapFavorites(this.state, aliases, listed, sources));
  }
  /** Add when absent, remove when present; returns whether it is a favourite afterwards. */
  toggleFavorite(id: Id): boolean {
    if (this.isFavorite(id)) {
      this.removeFavorite(id);
      return false;
    }
    this.addFavorite(id);
    return this.isFavorite(id);
  }
  private commit(next: HomeStoreData) {
    if (next === this.state) return;
    this.state = next;
    if (!this.storage) return;
    try {
      if (this.rawToPreserve !== null) {
        // Never overwrite what we could not understand without keeping a copy (and never replace an older backup).
        if (this.storage.getItem(`${this.key}.backup`) === null) this.storage.setItem(`${this.key}.backup`, this.rawToPreserve);
        this.rawToPreserve = null;
      }
      this.storage.setItem(this.key, serializeHomeStore(next));
    } catch {
      /* keep the in-session state */
    }
  }
}
