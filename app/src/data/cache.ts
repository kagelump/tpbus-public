import type { StaticIndex } from '../core/types';
import { STATIC_I18N_VERSION } from '../core/types';
import { missingPathSources } from '../core/routepaths';
const DB = 'tpbus',
  STORE = 'kv';
const open = () =>
  new Promise<IDBDatabase>((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
export async function cacheGet<T>(key: string): Promise<T | undefined> {
  try {
    const db = await open();
    return await new Promise(res => {
      const r = db.transaction(STORE).objectStore(STORE).get(key);
      r.onsuccess = () => res(r.result as T);
      r.onerror = () => res(undefined);
    });
  } catch {
    return undefined;
  }
}
export async function cachePut(key: string, v: unknown): Promise<void> {
  try {
    const db = await open();
    await new Promise<void>(res => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(v, key);
      tx.oncomplete = () => res();
      tx.onerror = () => res();
    });
  } catch {
    /* private mode etc: run without cache */
  }
}
export async function cacheDelete(key: string): Promise<void> {
  try {
    const db = await open();
    await new Promise<void>(res => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).delete(key);
      tx.oncomplete = () => res();
      tx.onerror = () => res();
    });
  } catch {
    /* private mode etc */
  }
}
export const TTL_MS = 24 * 3600_000;
/** A refreshed index replaces the previous generation only if it looks complete: counts within ±20% and no join collapse. */
export function validateRefresh(next: StaticIndex, prev: StaticIndex | undefined): string | null {
  const n = Object.keys(next.locations).length,
    v = next.stats.visits;
  if (n < 1000 || v < 5000) return `too small (${n} locations, ${v} visits)`;
  if (next.stats.droppedVisits > 0.05 * (v + next.stats.droppedVisits)) return 'too many dropped visits';
  const lost = (prev?.sources ?? ['tpe']).filter(x => !(next.sources ?? ['tpe']).includes(x));
  if (lost.length) return `lost source ${lost.join(',')}`; // a refresh must not silently drop a source the previous generation had
  const grew = (next.sources ?? ['tpe']).some(x => !(prev?.sources ?? ['tpe']).includes(x));
  if (prev && !grew) {
    const pn = Object.keys(prev.locations).length,
      pv = prev.stats.visits;
    if (Math.abs(n - pn) > 0.2 * pn || Math.abs(v - pv) > 0.2 * pv) return 'count shifted >20% vs previous generation';
  }
  return null;
}

/**
 * What the worker does with a downloaded refresh (#35 D7). A lost source is a transport outcome, not a bad dataset: loadStatic
 * treats New Taipei as optional and returns a Taipei-only index when the proxy is down, so it is retried on the failure backoff
 * (1 min doubling) instead of being rejected for six hours. Anything else validateRefresh objects to is a bad dataset.
 */
export type RefreshOutcome = { kind: 'accept' } | { kind: 'reject'; reason: string } | { kind: 'retry'; reason: string };
export function refreshOutcome(next: StaticIndex, prev: StaticIndex | undefined): RefreshOutcome {
  const reason = validateRefresh(next, prev);
  if (!reason) return { kind: 'accept' };
  return reason.startsWith('lost source') ? { kind: 'retry', reason } : { kind: 'reject', reason };
}

export const REFRESH_RETRY_MS = 60_000,
  REFRESH_RETRY_MAX_MS = 3600_000,
  /** After a refresh that downloaded fine but failed validation: asking again soon would fetch the same megabytes and reject them again. */
  REFRESH_REJECTED_MS = 6 * 3600_000,
  /** A refresh that has not finished by now is abandoned, so a stalled connection cannot hold up every later one. */
  REFRESH_TIMEOUT_MS = 120_000;
/**
 * How long until the next refresh attempt. After a rejected one (`rejected`): six hours. After `fails` failed attempts in a row: 1 min,
 * doubling, at most hourly (a launch with no network recovers once it is back, without hammering a feed that is down). Otherwise when
 * the index turns TTL_MS old, so an app kept open for days does not stay on the index it started with; never sooner than a minute.
 */
export function nextRefreshIn(builtAt: number, fails: number, now: number, rejected = false): number {
  if (rejected) return REFRESH_REJECTED_MS;
  if (fails > 0) return Math.min(REFRESH_RETRY_MAX_MS, REFRESH_RETRY_MS * 2 ** Math.min(fails - 1, 10));
  const due = builtAt + TTL_MS - now;
  return Number.isFinite(due) ? Math.max(REFRESH_RETRY_MS, due) : REFRESH_RETRY_MS;
}

/** A refresh that downloaded fine but was rejected as a bad dataset, kept in IndexedDB so the back-off survives a relaunch (otherwise every launch re-downloads the same megabytes). */
export interface RefreshRejection {
  at: number;
  /** `builtAt` of the index that was kept. A new generation (accepted refresh, new seed) makes the record irrelevant. */
  indexBuiltAt: number;
  reason: string;
}
export const REFRESH_REJECTION_KEY = 'static-refresh-rejected';
/**
 * Time left on a persisted rejection's back-off, or null when a refresh should go ahead: no record, a record for another index
 * generation, an expired one, or a clock that went backwards.
 */
export function rejectedRefreshDelay(builtAt: number, r: RefreshRejection | undefined, now: number): number | null {
  if (!r || r.indexBuiltAt !== builtAt) return null;
  const age = now - r.at;
  return age >= 0 && age < REFRESH_REJECTED_MS ? REFRESH_REJECTED_MS - age : null;
}

/** True when the index lacks a source the app now ships (e.g. a cache or seed from before New Taipei support). */
export const WANTED_SOURCES = ['tpe', 'ntpc'];
export const missingSources = (index: StaticIndex | undefined): string[] =>
  WANTED_SOURCES.filter(x => !(index?.sources ?? ['tpe']).includes(x));

/** True when at least one source English name survived into the index. */
export function hasEnglishNames(index: StaticIndex | undefined): boolean {
  if (!index) return false;
  if (Object.values(index.routes ?? {}).some(r => !!(r?.nameEn ?? '').trim())) return true;
  if (Object.values(index.locations ?? {}).some(l => !!(l?.nameEn ?? '').trim())) return true;
  return Object.values(index.sequences ?? {}).some(seq => Array.isArray(seq) && seq.some(v => !!(v?.nameEn ?? '').trim()));
}

export interface StaticMigration {
  index: StaticIndex;
  /** The index was written before the bilingual parser, so display falls back to Chinese safely. */
  upgraded: boolean;
  hasEnglish: boolean;
}
/**
 * Accept an old cached/seed index and add the bilingual-format marker. English cannot be invented
 * locally: callers should keep the Chinese values and refresh from the bilingual source when online.
 */
export function migrateStaticIndex(raw: StaticIndex | undefined | null): StaticMigration | null {
  if (!raw || raw.version !== 1) return null;
  const index: StaticIndex = { ...raw, i18nVersion: STATIC_I18N_VERSION };
  // Defensive normalisation: malformed optional English fields fall back to the Chinese source name.
  for (const loc of Object.values(index.locations ?? {})) {
    if (loc.nameEn !== undefined && (typeof loc.nameEn !== 'string' || !loc.nameEn.trim())) delete loc.nameEn;
  }
  for (const route of Object.values(index.routes ?? {})) {
    for (const key of ['nameEn', 'departureEn', 'destinationEn'] as const)
      if (route[key] !== undefined && (typeof route[key] !== 'string' || !route[key]!.trim())) delete route[key];
    if (Array.isArray(route.variantsEn)) route.variantsEn = route.variantsEn.map(v => (typeof v === 'string' ? v : ''));
  }
  for (const seq of Object.values(index.sequences ?? {}))
    for (const visit of Array.isArray(seq) ? seq : [])
      if (visit.nameEn !== undefined && (typeof visit.nameEn !== 'string' || !visit.nameEn.trim())) delete visit.nameEn;
  // An index from before the branch-id map cannot place most live buses, so it counts as needing a refetch.
  return {
    index,
    upgraded: raw.i18nVersion !== STATIC_I18N_VERSION || missingPathSources(raw).length > 0,
    hasEnglish: hasEnglishNames(index),
  };
}
