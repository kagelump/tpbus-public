// The importable part of build-route-shapes.mjs: given a road router over OSM roads, the seed index's stop sequences and GPS hints, the
// per-city route-shape bundles, the offline lane inputs and the build report. The routing itself is src/core/routeshape.ts; the CLI keeps the
// file I/O and timing, so tests/route-shapes-build.test.ts can pin the output on a small fixture.
// © OpenStreetMap contributors, ODbL. Geometry is derived from OSM and the stop sequences, not surveyed.
import { geometryFingerprint, staleLaneKeys } from './route-lane-tags.mjs';
import { isPassBy } from '../src/core/pass-by.ts';
import { encodePattern, fitsStops, hashIds, staleOverlayKeys } from '../src/core/geometry/roadshapes.ts';

/** Remove top-level pattern entries `"key":{...}` from compact JSON text without re-serialising the rest. */
export function dropKeys(text, keys) {
  for (const k of keys) {
    const head = `"${k}":{`,
      at = text.indexOf(head);
    if (at < 0) throw new Error(`overlay key not found: ${k}`);
    let depth = 0,
      i = at + head.length - 1,
      inStr = false;
    for (; i < text.length; i++) {
      const c = text[i];
      if (inStr) {
        if (c === '\\') i++;
        else if (c === '"') inStr = false;
      } else if (c === '"') inStr = true;
      else if (c === '{') depth++;
      else if (c === '}' && --depth === 0) break;
    }
    // also take one adjoining comma
    let from = at,
      to = i + 1;
    if (text[to] === ',') to++;
    else if (text[from - 1] === ',') from--;
    text = text.slice(0, from) + text.slice(to);
  }
  return text;
}

/** The base bundle's file name under public/geo/ for a source namespace (Taipei keeps the unsuffixed name). */
export const shapesFile = src => (src === 'tpe' ? 'route-shapes.json' : `route-shapes-${src}.json`);
/** The GPS-learned overlay's file name under public/geo/ for a source namespace. */
export const learnedFile = src => (src === 'tpe' ? 'route-shapes-learned.json' : `route-shapes-learned-${src}.json`);

/**
 * For a `--changed` run: the patterns of a city's shipped bundle that still fit the index's stop lists, so they are kept as they are.
 * Rebuilding them all would also apply newer road rules and drop their learned overlay. A stop that moved but kept its id does not count
 * as a change: its place along the line stays the old one, as it does in the app when the live feed moves it. Keys in `also` are rebuilt too.
 */
export const keptPatterns = (bundle, index, also = []) =>
  Object.fromEntries(
    Object.entries(bundle?.patterns ?? {}).filter(
      ([k, e]) => !also.includes(k) && Object.hasOwn(index.sequences, k) && fitsStops(e, index.sequences[k]),
    ),
  );

/** `keep` and the newly routed patterns as one map, in the index's order. */
export const joinPatterns = (index, keep, routed) =>
  Object.fromEntries(Object.keys(index.sequences).flatMap(k => ((routed[k] ?? keep[k]) ? [[k, routed[k] ?? keep[k]]] : [])));

/** The shipped overlay's keys whose base pattern was rebuilt or is gone, for a `--changed` run (every other key keeps its base as it was). */
export const unkeptLearnedKeys = (overlay, keep) => Object.keys(overlay.patterns).filter(k => !Object.hasOwn(keep, k));

/**
 * Route every pattern of `index.sequences` whose namespace is in `sources` (or only the key `only`) over `router` (a RoadRouter), using a
 * pattern's GPS hint when its stop hash still matches. Keys in `skip` are left out. `lanes` is the lane-input map to fill (the old one for an `--only` run, else empty);
 * `laneTags` is route-lane-tags' laneConstraints(roads). Returns the encoded patterns per source, `lanes`, the totals and the patterns that
 * are more than 30% chord.
 */
export function routePatterns({ router, laneTags, index, hints = {}, sources, only = '', lanes = {}, skip = {} }) {
  const bySource = Object.fromEntries([...sources].map(x => [x, {}])),
    tot = { patterns: 0, skipped: 0, pairs: 0, routed: 0, contra: 0, chord: 0, long: 0, allChord: 0 },
    worst = [];
  for (const [key, seq] of Object.entries(index.sequences)) {
    if (!sources.has(key.split(':')[0]) || (only && key !== only) || Object.hasOwn(skip, key)) continue;
    const stops = seq.map(v => index.locations[v.locationId]);
    if (stops.some(l => !l || !Number.isFinite(l.lat) || !Number.isFinite(l.lon))) {
      tot.skipped++;
      continue;
    }
    const hint = hints[key];
    const observations = hint?.h === hashIds(seq.map(v => v.locationId)) ? hint.pairs : undefined;
    const r = router.routePattern(
      stops.map(l => ({ id: l.id, lat: l.lat, lon: l.lon, bearing: l.bearing, passBy: isPassBy(l) })),
      observations,
    );
    if (!r) {
      tot.skipped++;
      continue;
    }
    tot.patterns++;
    tot.pairs += r.stats.pairs;
    tot.routed += r.stats.routed;
    tot.contra += r.stats.contra;
    tot.chord += r.stats.chord;
    tot.long += r.stats.long;
    if (r.stats.routed === 0) tot.allChord++;
    if (r.stats.chord / r.stats.pairs > 0.3) worst.push([key, r.stats.chord, r.stats.pairs]);
    const encoded = encodePattern(
      r.pts,
      r.stopIdx,
      seq.map(v => v.locationId),
      [r.stats.routed, r.stats.pairs],
    );
    // Lane layouts and busway runs (base vertex indices) are offline inputs to the learner, kept out of the shipped bundle.
    lanes[key] = { h: encoded.h, g: geometryFingerprint(encoded.p), ...laneTags(r.pts) };
    bySource[key.split(':')[0]][key] = encoded;
  }
  return { bySource, lanes, tot, worst };
}

const NOTE =
  'Route shapes are the shortest legal path over the OSM road graph between consecutive stops (contraflow only when no legal path exists; straight chord where no sensible road path exists). Stop pairs at least 3 km apart in a straight line are routed by approximate travel time instead (motorway and trunk roads preferred, tunnels allowed). Derived, not surveyed.';

/** One city's base bundle (public/geo/<shapesFile(src)>). */
export function shapesBundle(src, patterns, snapshot) {
  const assumption = src === 'tpe' ? NOTE + ' Where GPS hints exist, trip-backed observations select among legal carriageways.' : NOTE;
  return { v: 1, license: 'ODbL © OpenStreetMap contributors', snapshot, assumption, patterns };
}

/**
 * GPS-learned overlay patterns were learned against the old base geometry and lanes; mergeLearned would put one back on a stop-hash match.
 * The overlay keys to drop so they get re-learned: those whose base geometry or lane layout changed.
 */
export const staleLearnedKeys = (oldBase, newBase, overlay, oldLanes, lanes) => [
  ...new Set([...staleOverlayKeys(oldBase, newBase, overlay), ...staleLaneKeys(oldLanes, lanes, overlay)]),
];

/** data/route-shape-lanes.json. */
export const lanesBundle = (snapshot, lanes) => ({
  snapshot,
  note: 'Offline learner input (observatory/obs/route_geometry.py), not shipped: per pattern, h = stop hash, g = fingerprint of the base geometry the lanes were matched against, b = separate busway runs and l = [first, last, signed carriageway chain id, bus lane index or -1, ...lane centres in metres left of travel], in base vertex indices.',
  patterns: lanes,
});

/** The build summary (logged) and data/route-shapes-report.json (the summary plus the 40 most-chord patterns). */
export function shapesReport(tot, worst, ms) {
  const summary = {
    ...tot,
    chordPct: +((100 * tot.chord) / tot.pairs).toFixed(1),
    contraPct: +((100 * tot.contra) / tot.pairs).toFixed(1),
    ms,
    mostlyChord: worst.length,
  };
  return { summary, report: { ...summary, worst: [...worst].sort((a, b) => b[1] / b[2] - a[1] / a[2]).slice(0, 40) } };
}
