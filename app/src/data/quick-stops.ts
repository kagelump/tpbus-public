// A small copy of the stops as last loaded, kept on the main thread: enough for the map to draw stop dots and labels at launch, before
// the full stop data arrives from the worker (which first has to start, read its own cache and send everything across).
// It is replaced by the full data as soon as that arrives; tapping a stop waits for it (bootstrap.ts afterData).
// QuickStopsKeeper decides when it is written: a few seconds after the data arrives, or at once if the app is hidden first.
import type { Place } from '../core/types';
import { work } from '../measurement/work';

const DB = 'tpbus-quick',
  STORE = 'kv',
  KEY = 'stops.v1',
  SIG_KEY = 'stops.sig';
/** [place id, name, English name, lat, lon, label weight, [[location id, lat, lon], …]] */
export type QuickRow = [string, string, string, number, number, number, [string, number, number][]];
export interface QuickStops {
  places: Place[];
  weight: Map<string, number>;
  /** Content hash of the copy (quickSignature); null for a copy written before signatures. */
  sig?: string | null;
}

const round = (n: number) => Math.round(n * 1e6) / 1e6;

export function toQuickRows(places: readonly Place[], weightOf: (p: Place) => number): QuickRow[] {
  return places.map(p => [
    p.id,
    p.name,
    p.nameEn ?? '',
    round(p.lat),
    round(p.lon),
    weightOf(p),
    p.locations.map(l => [l.id, round(l.lat), round(l.lon)] as [string, number, number]),
  ]);
}

/**
 * Content hash of a copy's rows (FNV-1a over their JSON, with the length). Any change the map would draw (a stop added, moved or renamed,
 * a label weight) changes it; the same stops rebuilt or re-fetched do not, so they are not rewritten.
 */
export function quickSignature(rows: QuickRow[]): string {
  const json = JSON.stringify(rows);
  let h = 0x811c9dc5;
  for (let i = 0; i < json.length; i++) h = Math.imul(h ^ json.charCodeAt(i), 0x01000193);
  return `${(h >>> 0).toString(16)}:${json.length}`;
}

/** Places with only what the map draws (ids, positions, names); location names and addresses are left empty. */
export function fromQuickRows(rows: unknown): QuickStops | null {
  if (!Array.isArray(rows) || !rows.length) return null;
  const places: Place[] = [],
    weight = new Map<string, number>();
  for (const r of rows) {
    if (!Array.isArray(r) || r.length !== 7 || typeof r[0] !== 'string' || !Array.isArray(r[6])) return null;
    const [id, name, nameEn, lat, lon, w, locs] = r as QuickRow;
    places.push({
      id,
      name,
      ...(nameEn ? { nameEn } : {}),
      lat,
      lon,
      locations: locs.map(([lid, la, lo]) => ({ id: lid, name, address: '', lat: la, lon: lo, bearing: '' })),
    });
    weight.set(id, w);
  }
  return { places, weight };
}

function open(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}

/** The kept copy, or null (none yet, unreadable, or no IndexedDB). Never rejects. */
export async function loadQuickStops(): Promise<QuickStops | null> {
  try {
    if (typeof indexedDB === 'undefined') return null;
    const db = await open();
    const [rows, sig] = await new Promise<[unknown, unknown]>((res, rej) => {
      const tx = db.transaction(STORE, 'readonly'),
        s = tx.objectStore(STORE),
        q = s.get(KEY),
        g = s.get(SIG_KEY);
      tx.oncomplete = () => res(work('quick_stops', () => [q.result, g.result])); // reading a result deserializes it
      tx.onerror = () => rej(tx.error);
    });
    db.close();
    const quick = work('quick_stops', () => fromQuickRows(rows));
    return quick && { ...quick, sig: typeof sig === 'string' ? sig : null };
  } catch {
    return null;
  }
}

/** Writes the copy and its signature together. Resolves false when nothing was kept; never rejects. */
export async function saveQuickStops(rows: QuickRow[], sig: string | null = null): Promise<boolean> {
  try {
    if (typeof indexedDB === 'undefined' || !rows.length) return false;
    const db = await open();
    await new Promise<void>((res, rej) => {
      const tx = db.transaction(STORE, 'readwrite'),
        s = tx.objectStore(STORE);
      work('quick_stops', () => s.put(rows, KEY)); // serializes the rows
      if (sig === null) s.delete(SIG_KEY);
      else s.put(sig, SIG_KEY);
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
    });
    db.close();
    return true;
  } catch {
    return false; // not kept: the next launch draws stops when the full data arrives
  }
}

type Write = (rows: QuickRow[], sig: string) => Promise<boolean>;
interface Timers {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}
const realTimers: Timers = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: h => clearTimeout(h as ReturnType<typeof setTimeout>),
};

/**
 * Keeps the copy current without writing it on the launch path. New stop data is written `delayMs` after it arrives, or at once on
 * `flush()` (the app is hidden or closing: timers stop running in the background, so a quick close used to leave no copy). Rows whose
 * content hash matches the kept copy are not written again. The rows and hash are built at write time, off the launch path.
 */
export class QuickStopsKeeper {
  /** Signature of the copy on disk: undefined while the launch read is pending, null when there is none or it is unsigned. */
  private stored: string | null | undefined = undefined;
  private pending: { places: readonly Place[]; weightOf: (p: Place) => number } | null = null;
  private timer: unknown = null;

  constructor(
    private readonly write: Write = saveQuickStops,
    private readonly delayMs = 4000,
    private readonly timers: Timers = realTimers,
  ) {}

  /** The launch read finished: `sig` is the kept copy's signature (null when there is no copy or it is unsigned). */
  found(sig: string | null): void {
    if (this.stored === undefined) this.stored = sig;
  }

  /** New stop data. Written after the delay (or on flush) unless the kept copy already holds the same rows. */
  offer(places: readonly Place[], weightOf: (p: Place) => number): void {
    this.pending = { places, weightOf };
    this.timer ??= this.timers.set(() => {
      this.timer = null;
      void this.flush();
    }, this.delayMs);
  }

  /** Write the pending data now, if any. */
  async flush(): Promise<void> {
    const p = this.pending;
    this.cancel();
    if (!p) return;
    const { rows, sig } = work('quick_stops', () => {
      const rows = toQuickRows(p.places, p.weightOf);
      return { rows, sig: quickSignature(rows) };
    });
    if (sig === this.stored) return;
    const before = this.stored;
    this.stored = sig; // a second flush (visibilitychange then pagehide) must not write it twice
    if (!(await this.write(rows, sig)) && this.stored === sig) this.stored = before;
  }

  private cancel(): void {
    this.pending = null;
    if (this.timer !== null) this.timers.clear(this.timer);
    this.timer = null;
  }
}
