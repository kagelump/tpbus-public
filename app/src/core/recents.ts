// Recently opened boarding sides and routes for the zero-state sheet's 最近 tab (#328). Newest first, capped, kept on the device only:
// never synced or sent. Ids are source ids (a boarding side's StopLocation.id, a route's id), never names.
import type { Direction, Id } from './types';

export const RECENTS_STORAGE_KEY = 'tpbus.recents.v1';
export const RECENTS_VERSION = 1 as const;
export const RECENTS_MAX = 10;

export type RecentEntry =
  | { kind: 'stop'; id: Id; at: number }
  /** A route is one entry whichever way it was last opened; `direction` is that last way. */
  | { kind: 'route'; id: Id; direction: Direction; at: number };

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

const sameItem = (a: RecentEntry, b: RecentEntry) => a.kind === b.kind && a.id === b.id;
const safeId = (v: unknown): Id | null => {
  if (typeof v !== 'string') return null;
  const id = v.trim();
  return id && id !== '__proto__' && id !== 'constructor' && id !== 'prototype' ? id : null;
};

/** Read anything from storage. A corrupt or unknown payload reads as no history, never as an error. */
export function parseRecents(raw: string | null | undefined, max = RECENTS_MAX): RecentEntry[] {
  if (!raw) return [];
  let o: unknown;
  try {
    o = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!o || typeof o !== 'object' || (o as { version?: unknown }).version !== RECENTS_VERSION) return [];
  const items = (o as { items?: unknown }).items;
  if (!Array.isArray(items)) return [];
  const out: RecentEntry[] = [];
  for (const x of items) {
    if (!x || typeof x !== 'object') continue;
    const r = x as Record<string, unknown>,
      id = safeId(r.id),
      at = typeof r.at === 'number' && Number.isFinite(r.at) ? r.at : 0;
    if (!id) continue;
    const e: RecentEntry | null =
      r.kind === 'stop'
        ? { kind: 'stop', id, at }
        : r.kind === 'route' && (r.direction === 0 || r.direction === 1)
          ? { kind: 'route', id, direction: r.direction, at }
          : null;
    if (e && !out.some(y => sameItem(y, e))) out.push(e);
    if (out.length >= max) break;
  }
  return out;
}

export const serializeRecents = (items: readonly RecentEntry[]): string => JSON.stringify({ version: RECENTS_VERSION, items });

/**
 * `entry` moved (or added) to the front; an older copy of the same stop or route is dropped, and so is any entry `replaces` matches
 * (another side of the same stop, say); at most `max` kept.
 */
export function pushRecent(
  items: readonly RecentEntry[],
  entry: RecentEntry,
  max = RECENTS_MAX,
  replaces?: (e: RecentEntry) => boolean,
): RecentEntry[] {
  return [entry, ...items.filter(x => !sameItem(x, entry) && !replaces?.(x))].slice(0, max);
}

/** The recents list over a storage that may throw (private browsing, quota): a failed write keeps the in-memory list. */
export class RecentsStore {
  private items: RecentEntry[];
  constructor(private storage: StorageLike | null) {
    const read = (): string | null => {
      try {
        return storage?.getItem(RECENTS_STORAGE_KEY) ?? null;
      } catch {
        return null;
      }
    };
    this.items = parseRecents(read());
  }
  list(): readonly RecentEntry[] {
    return this.items;
  }
  add(entry: RecentEntry, replaces?: (e: RecentEntry) => boolean) {
    const next = pushRecent(this.items, entry, RECENTS_MAX, replaces);
    const first = next[0]!,
      was = this.items[0];
    // Re-opening what is already first changes nothing worth a write (a stop view re-renders often).
    if (was && sameItem(was, first) && (first.kind !== 'route' || (was.kind === 'route' && was.direction === first.direction))) return;
    this.items = next;
    this.write();
  }
  clear() {
    this.items = [];
    try {
      if (this.storage?.removeItem) this.storage.removeItem(RECENTS_STORAGE_KEY);
      else this.storage?.setItem(RECENTS_STORAGE_KEY, serializeRecents([]));
    } catch {
      /* the in-memory list is already empty */
    }
  }
  private write() {
    try {
      this.storage?.setItem(RECENTS_STORAGE_KEY, serializeRecents(this.items));
    } catch {
      /* keep the in-memory list */
    }
  }
}
