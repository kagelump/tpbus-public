// Base map tiles that survive between launches: every vector tile goes through the `tpbus-tile://z/x/y` protocol, which answers from our own
// IndexedDB copy when it has one (whatever OpenFreeMap data release it came from) and otherwise downloads it and keeps it.
//
// Tile addresses carry OpenFreeMap's data release (…/planet/20261122_124456_pt/{z}/{x}/{y}.pbf), named by its tile index
// (https://tiles.openfreemap.org/planet). We keep that index too, so launch never waits to ask for it: a saved index up to
// INDEX_MAX_AGE_MS old is used at once and refreshed in the background; an older one is waited for, as if none were saved. If a download
// still fails (say the release we kept was withdrawn), the index is fetched again once and the tile retried.
// A kept tile from an older release is still shown at once, and replaced in the background with the current release's copy.

import { timeoutSignal } from '../platform/timeout-signal';

export const TILE_PROTOCOL = 'tpbus-tile';
export const INDEX_URL = 'https://tiles.openfreemap.org/planet';
export const INDEX_KEY = 'tpbus.tileIndex.v1';
export const INDEX_MAX_AGE_MS = 2 * 24 * 3600_000;
/** Most tiles kept (the least recently used go first): a z14 city tile is ~50–600 KB, so this caps the store at a few hundred MB at worst. */
export const MAX_TILES = 1200;
const PRUNE_TO = 1000;
/** A kept tile's last-used time is only rewritten when it is older than this (saves a write per tile per launch). */
const TOUCH_MS = 24 * 3600_000;
/** How long a finished kept-tile read stays shared with later requests for the same tile. */
const SHARE_MS = 1000;

export interface TileKey {
  z: number;
  x: number;
  y: number;
}
export interface KeptTile {
  k: string;
  v: string;
  at: number;
  data: ArrayBuffer;
}
export interface TileStore {
  get(k: string): Promise<KeptTile | undefined>;
  put(t: KeptTile): Promise<void>;
  /** Deletes the least recently used tiles once there are more than `max`, down to `to`. */
  prune(max: number, to: number): Promise<void>;
}
interface KV {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
}
type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export const tileKey = ({ z, x, y }: TileKey) => `${z}/${x}/${y}`;
export function parseTileUrl(url: string): TileKey | null {
  const m = /^tpbus-tile:\/\/(\d+)\/(\d+)\/(\d+)$/.exec(url);
  return m ? { z: +m[1]!, x: +m[2]!, y: +m[3]! } : null;
}
export const fillTemplate = (template: string, t: TileKey) =>
  template.replace('{z}', String(t.z)).replace('{x}', String(t.x)).replace('{y}', String(t.y));
/** The source tiles under a view (centre, zoom, bearing, size in CSS px), at the zoom the map loads them at: floor(zoom) for 512 px vector
 *  tiles, at most `maxzoom`. Pitch is left out (the near half of a pitched view is what this covers; farther tiles load as usual). */
export function launchTiles(
  [lon, lat]: [number, number],
  zoom: number,
  bearing: number,
  widthPx: number,
  heightPx: number,
  maxzoom = 14,
): TileKey[] {
  if (![lon, lat, zoom, widthPx, heightPx].every(Number.isFinite) || widthPx <= 0 || heightPx <= 0) return [];
  const z = Math.max(0, Math.min(maxzoom, Math.floor(zoom))),
    n = 2 ** z,
    tilePx = 512 * 2 ** (zoom - z),
    sin = Math.abs(Math.sin((bearing * Math.PI) / 180)),
    cos = Math.abs(Math.cos((bearing * Math.PI) / 180)),
    // half extent of the rotated view's bounding box, in tiles
    hw = (widthPx * cos + heightPx * sin) / 2 / tilePx,
    hh = (widthPx * sin + heightPx * cos) / 2 / tilePx,
    x = ((lon + 180) / 360) * n,
    r = (Math.max(-85.05, Math.min(85.05, lat)) * Math.PI) / 180,
    y = ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n;
  const out: TileKey[] = [];
  for (let ty = Math.max(0, Math.floor(y - hh)); ty <= Math.min(n - 1, Math.floor(y + hh)); ty++)
    for (let tx = Math.floor(x - hw); tx <= Math.floor(x + hw); tx++) out.push({ z, x: ((tx % n) + n) % n, y: ty });
  return out;
}
/** Which tile addresses to use now. */
export class TileIndex {
  private current: Promise<string> | null = null;
  private repaired: Promise<string> | null = null;
  private live: Promise<string> | null = null;
  constructor(
    private fetchFn: Fetch = (u, i) => fetch(u, i),
    private kv: KV | null = safeStorage(),
    private now = () => Date.now(),
  ) {}

  private saved(): { template: string; at: number } | null {
    try {
      const s = JSON.parse(this.kv?.getItem(INDEX_KEY) ?? 'null');
      return typeof s?.template === 'string' && s.template.includes('{z}') && Number.isFinite(s.at) ? s : null;
    } catch {
      return null;
    }
  }
  private async download(): Promise<string> {
    const r = await this.fetchFn(INDEX_URL, { signal: timeoutSignal(8000) });
    if (!r.ok) throw new Error(`tile index ${r.status}`);
    const template = (await r.json())?.tiles?.[0];
    if (typeof template !== 'string' || !template.includes('{z}')) throw new Error('tile index without tiles');
    try {
      this.kv?.setItem(INDEX_KEY, JSON.stringify({ template, at: this.now() }));
    } catch {
      /* not kept: the next launch asks again */
    }
    return template;
  }
  /** The tile address template. A recent saved one at once (refreshed in the background); otherwise the network, or a stale saved one offline. */
  template(): Promise<string> {
    if (this.current) return this.current;
    const kept = this.saved(),
      live = (this.live = this.download());
    if (kept && this.now() - kept.at <= INDEX_MAX_AGE_MS) {
      live.catch(() => {});
      this.current = Promise.resolve(kept.template);
    } else
      this.current = live.catch(e => {
        if (kept) return kept.template;
        throw e;
      });
    return this.current;
  }
  /** The template from this session's own index download (for refreshing kept tiles); the saved one if that download fails. */
  latest(): Promise<string> {
    void this.template();
    return this.live!.catch(() => this.template());
  }
  /** After a failed tile: the current template from the network, asked for at most once per session. */
  repair(): Promise<string> {
    if (this.repaired) return this.repaired;
    const before = this.template(); // offline: keep what we had
    this.repaired = (this.live ?? this.download()).catch(() => before); // this launch's own index download is already current
    this.current = this.repaired;
    return this.repaired;
  }
}

/** How an answered tile was answered: from the kept copy or the network, how long the kept-copy read took, and its size. */
export interface TileInfo {
  kept: boolean;
  /** Answered from a read started at boot (`prefetch`). */
  early?: boolean;
  readMs: number;
  bytes: number;
}
/** Hooks the loader calls for each tile: requested, then answered (`ok`) or failed/cancelled. */
export interface TileHooks {
  start(t: TileKey): void;
  finish(t: TileKey, ok: boolean, info?: TileInfo): void;
}
/** Launch timings of the base map's tiles (perf log only). */
export interface TileSummary {
  tiles: number;
  kept: number;
  /** Kept tiles answered from a read started at boot. */
  early: number;
  downloaded: number;
  failed: number;
  /** Kept-copy reads (IndexedDB), ms. */
  readP50: number;
  readMax: number;
  kb: number;
  sourceReady: number;
  requestToSourceP50Ms: number;
  requestToSourceMaxMs: number;
  responseToSourceP50Ms: number;
  responseToSourceMaxMs: number;
}
const pct = (xs: number[], q: number) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return Math.round(s[Math.min(s.length - 1, Math.floor(q * s.length))]!);
};

/** Loader diagnostics, keyed by source tile because one source tile can supply several over-zoomed tiles. */
export class TileLoadStats implements TileHooks {
  private log = new Map<string, { requestedAt: number; answer?: { at: number; info: TileInfo }; readyAt?: number; failed?: boolean }>();
  private collecting = true;

  constructor(private now = () => performance.now()) {}

  start(t: TileKey) {
    if (!this.collecting) return;
    const k = tileKey(t);
    if (!this.log.has(k)) this.log.set(k, { requestedAt: this.now() });
  }
  finish(t: TileKey, ok: boolean, info?: TileInfo) {
    if (!this.collecting) return;
    const e = this.log.get(tileKey(t));
    if (!e) return;
    if (ok && info && !e.answer) e.answer = { at: this.now(), info };
    if (!ok) e.failed = true;
  }
  /** A successful MapLibre sourcedata event, after the worker returns. Screen presentation happens later. */
  sourceReady({ z, x, y }: TileKey, maxZoom: number) {
    if (!this.collecting) return;
    const levels = Math.max(0, z - maxZoom);
    const e = this.log.get(tileKey({ z: z - levels, x: x >> levels, y: y >> levels }));
    if (e?.answer && e.readyAt === undefined) e.readyAt = this.now();
  }
  stop() {
    this.collecting = false;
  }
  summary(): TileSummary {
    const all = [...this.log.values()],
      answered = all.flatMap(e => (e.answer ? [e.answer.info] : [])),
      kept = answered.filter(info => info.kept),
      requestToSource: number[] = [],
      responseToSource: number[] = [];
    for (const e of all) {
      if (!e.answer || e.readyAt === undefined) continue;
      requestToSource.push(e.readyAt - e.requestedAt);
      responseToSource.push(e.readyAt - e.answer.at);
    }
    return {
      tiles: all.length,
      kept: kept.length,
      early: kept.filter(info => info.early).length,
      downloaded: answered.length - kept.length,
      failed: all.filter(e => e.failed).length,
      readP50: pct(
        kept.map(info => info.readMs),
        0.5,
      ),
      readMax: pct(
        kept.map(info => info.readMs),
        1,
      ),
      kb: Math.round(answered.reduce((n, info) => n + info.bytes, 0) / 1024),
      sourceReady: requestToSource.length,
      requestToSourceP50Ms: pct(requestToSource, 0.5),
      requestToSourceMaxMs: pct(requestToSource, 1),
      responseToSourceP50Ms: pct(responseToSource, 0.5),
      responseToSourceMaxMs: pct(responseToSource, 1),
    };
  }
}

/** First wait before failed base tiles are asked for again; it doubles after each retry that leaves a tile failed, up to RETRY_MAX_MS. */
export const RETRY_FIRST_MS = 2000;
export const RETRY_MAX_MS = 60_000;
/** What happened: a tile failed, a retry was just sent, the network came back, the app came to the foreground, or went offline or to
 *  the background. */
export type RetryEvent = 'failed' | 'retried' | 'online' | 'foreground' | 'offline' | 'background';
export interface RetryState {
  /** Retries sent since the last fresh start (network back, foreground, or nothing failed). */
  attempt: number;
  /** Failed tiles still in view. */
  failed: number;
  /** A retry is already due on a timer. */
  pending: boolean;
  online: boolean;
  visible: boolean;
}
/** `at`: 'now' (retry at once), a delay in ms (set the timer to it), 'keep' (leave the due retry as it is), 'none' (no timer). */
export interface RetryPlan {
  attempt: number;
  at: 'now' | 'keep' | 'none' | number;
}
const backoff = (attempt: number) => Math.min(RETRY_MAX_MS, RETRY_FIRST_MS * 2 ** attempt);
/** When to ask the map again for base tiles whose download failed. The map never asks for a failed tile again while it stays in view
 *  (MapLibre keeps it as `errored`), so without this a blank stays until the tile is panned away. Retries run only while some tile in
 *  view has failed and the app is in the foreground; at once when the network comes back or the app returns, otherwise on a doubling
 *  wait capped at RETRY_MAX_MS. While the device says it is offline, only at RETRY_MAX_MS: a web view can report offline wrongly and
 *  then send no `online` event. In the background nothing runs; coming back retries at once. */
export function planTileRetry(ev: RetryEvent, s: RetryState): RetryPlan {
  if (s.failed <= 0) return { attempt: 0, at: 'none' };
  if (!s.visible) return { attempt: s.attempt, at: 'none' };
  if (!s.online) {
    const attempt = ev === 'retried' ? s.attempt + 1 : s.attempt;
    return { attempt, at: ev === 'failed' && s.pending ? 'keep' : RETRY_MAX_MS }; // `offline` replaces a sooner retry already due
  }
  if (ev === 'online' || ev === 'foreground') return { attempt: 0, at: 'now' };
  if (ev === 'retried') return { attempt: s.attempt + 1, at: backoff(s.attempt + 1) };
  // A tile failed (or the device came back after an `offline`/`background` with nothing else to go on): a retry already due stands.
  return { attempt: s.attempt, at: s.pending ? 'keep' : backoff(s.attempt) };
}

/** The protocol's loader: kept copy first, else download (with one index repair), keeping what it downloads.
 *  Upkeep of kept tiles (replacing an older release's copy, rewriting a last-used time) waits for `quiet`, so it never competes with
 *  the tiles launch is waiting for (#147). */
export function makeTileLoader(
  index: TileIndex,
  store: TileStore | null,
  tracker: TileHooks | undefined,
  fetchFn: Fetch = (u, i) => fetch(u, i),
  now = () => Date.now(),
  quiet: Promise<unknown> = Promise.resolve(),
  clock: () => number = () => performance.now(),
) {
  const refreshing = new Set<string>();
  /** Kept-tile reads in flight or just done, shared by every request for the same tile: past z14 the map asks for one source tile once
   *  per over-zoomed tile cut from it, and launch starts some reads before the map asks at all (prefetch). */
  const reads = new Map<string, { p: Promise<KeptTile | undefined>; early: boolean }>();
  const read = (k: string, early: boolean, keepMs: number) => {
    let r = reads.get(k);
    if (r) return r;
    const p = store!.get(k).catch(() => undefined);
    reads.set(k, (r = { p, early }));
    const entry = r;
    void p.then(() => setTimeout(() => reads.get(k) === entry && reads.delete(k), keepMs));
    return r;
  };
  let writes = 0;
  const keep = (t: KeptTile) => {
    if (!store) return;
    void store.put(t).catch(() => {});
    if (++writes % 100 === 0) void store.prune(MAX_TILES, PRUNE_TO).catch(() => {});
  };
  const download = async (t: TileKey, signal?: AbortSignal, release?: string): Promise<{ data: ArrayBuffer; v: string }> => {
    let v = release ?? (await index.template()),
      r = await fetchFn(fillTemplate(v, t), { signal });
    if (!r.ok && r.status !== 204) {
      v = await index.repair();
      r = await fetchFn(fillTemplate(v, t), { signal });
    }
    // Thrown without a `.status` on purpose, a 404 included: MapLibre draws a tile that failed with status 404 as empty land and never
    // asks again, but OpenFreeMap answers every place up to its max zoom with a tile (open sea: a few bytes), so a 404 that survives the
    // index repair means an address that is wrong for now, not a place with nothing on it. Throwing lets the app retry the failed tile.
    if (!r.ok && r.status !== 204) throw new Error(`tile ${tileKey(t)}: HTTP ${r.status}`);
    return { data: r.status === 204 ? new ArrayBuffer(0) : await r.arrayBuffer(), v };
  };
  const load = async (url: string, abort?: AbortController): Promise<{ data: ArrayBuffer }> => {
    const t = parseTileUrl(url);
    if (!t) throw new Error(`not a tile address: ${url}`);
    const k = tileKey(t);
    let ok = false,
      info: TileInfo | undefined;
    tracker?.start(t);
    try {
      const r0 = clock(),
        r = store ? read(k, false, SHARE_MS) : null,
        kept = r ? await r.p : undefined,
        readMs = clock() - r0;
      if (kept) {
        ok = true;
        info = { kept: true, readMs, bytes: kept.data.byteLength, ...(r!.early ? { early: true } : {}) };
        // Behind the current release (or not used for a day): refresh it quietly for next time, once launch is done; the kept copy is drawn now.
        void quiet
          .then(() => index.latest())
          .then(v => {
            if (kept.v === v) {
              if (now() - kept.at > TOUCH_MS) keep({ ...kept, at: now() });
              return;
            }
            if (refreshing.has(k)) return;
            refreshing.add(k);
            return download(t, undefined, v)
              .then(d => keep({ k, v: d.v, at: now(), data: d.data }))
              .finally(() => refreshing.delete(k));
          })
          .catch(() => {});
        return { data: kept.data.slice(0) }; // its own copy: the map may hand the bytes on to its worker, and the read is shared
      }
      const d = await download(t, abort?.signal);
      reads.delete(k); // a shared read that found nothing is out of date now
      keep({ k, v: d.v, at: now(), data: d.data });
      ok = true;
      info = { kept: false, readMs, bytes: d.data.byteLength };
      return { data: d.data };
    } finally {
      tracker?.finish(t, ok, info);
    }
  };
  /** Starts reading these kept tiles now (launch knows its view before the map asks for any): the map's requests then take the reads
   *  already done instead of queueing them behind startup's busy main thread (#147). Reads are dropped `keepMs` after they finish. */
  const prefetch = (tiles: TileKey[], keepMs = 10_000) => {
    if (store) for (const t of tiles) read(tileKey(t), true, keepMs);
  };
  return Object.assign(load, { prefetch });
}

/** IndexedDB store, or null where IndexedDB is unavailable (then tiles come from the network and the browser's own cache only). */
export function openTileStore(): TileStore | null {
  if (typeof indexedDB === 'undefined') return null;
  const DB = 'tpbus-tiles',
    S = 'tiles';
  let db: Promise<IDBDatabase> | null = null;
  const open = () =>
    (db ??= new Promise((res, rej) => {
      const r = indexedDB.open(DB, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(S, { keyPath: 'k' }).createIndex('at', 'at');
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    }));
  open().catch(() => {}); // now, alongside the style, not on the first tile request (#147)
  const req = <T>(mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T>) =>
    open().then(
      d =>
        new Promise<T>((res, rej) => {
          const q = f(d.transaction(S, mode).objectStore(S));
          q.onsuccess = () => res(q.result);
          q.onerror = () => rej(q.error);
        }),
    );
  return {
    get: k => req('readonly', s => s.get(k) as IDBRequest<KeptTile | undefined>),
    put: t => req('readwrite', s => s.put(t)).then(() => {}),
    async prune(max, to) {
      const n = await req('readonly', s => s.count());
      if (n <= max) return;
      const d = await open();
      await new Promise<void>((res, rej) => {
        const tx = d.transaction(S, 'readwrite'),
          c = tx.objectStore(S).index('at').openCursor();
        let left = n - to;
        c.onsuccess = () => {
          const cur = c.result;
          if (cur && left-- > 0) {
            cur.delete();
            cur.continue();
          }
        };
        tx.oncomplete = () => res();
        tx.onerror = () => rej(tx.error);
      });
    },
  };
}

function safeStorage(): KV | null {
  try {
    return localStorage;
  } catch {
    return null;
  }
}
