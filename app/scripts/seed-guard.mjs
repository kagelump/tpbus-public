// Release guard for the first-launch seed (#18): build-seed.mjs writes whatever the feeds return, so a provider-side truncation (New Taipei's
// stops dataset served 2,173 of ~33k rows on 2026-11-30) would ship to every new install. The app refuses such a refresh at runtime
// (data/cache.ts validateRefresh); the seed builder applies the same check against the seed it is about to replace.
import { validateRefresh } from '../src/data/cache.ts';

/** Locations and visits per source namespace (`tpe:` / `ntpc:` id prefix). */
export function sourceCounts(index) {
  const out = {};
  const ns = id => id.slice(0, Math.max(0, id.indexOf(':'))) || '?';
  for (const id of Object.keys(index?.locations ?? {})) (out[ns(id)] ??= { locations: 0, visits: 0 }).locations++;
  for (const [id, vs] of Object.entries(index?.visitsByLocation ?? {})) (out[ns(id)] ??= { locations: 0, visits: 0 }).visits += vs.length;
  return out;
}

/**
 * Decide whether `next` may replace the committed seed `prev` (undefined when there is none).
 * Returns { ok, reason, forced, next: counts, prev: counts }; `ok` is true when validation passes or `force` overrides it.
 */
export function seedGuard(next, prev, { force = false } = {}) {
  const reason = validateRefresh(next, prev);
  return { ok: reason === null || force, reason, forced: reason !== null && force, next: sourceCounts(next), prev: sourceCounts(prev) };
}

/** One line per source for the build log: `tpe 5,379 -> 5,380 locations, 40,000 -> 40,010 visits`. */
export function describeCounts(g) {
  const n = x => (x ?? 0).toLocaleString('en-US');
  return [...new Set([...Object.keys(g.prev), ...Object.keys(g.next)])]
    .sort()
    .map(
      s =>
        `${s} ${n(g.prev[s]?.locations)} -> ${n(g.next[s]?.locations)} locations, ${n(g.prev[s]?.visits)} -> ${n(g.next[s]?.visits)} visits`,
    )
    .join('\n');
}
