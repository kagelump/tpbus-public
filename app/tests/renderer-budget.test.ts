// The renderer bridge's per-interaction budget (kagelump/tpbus#271, #275): for every interaction the scale drive measures, the most the
// bridge may carry to a native renderer that has the city's stops and road shapes (`stopCatalog` + `routeShapes`, as iOS and Android
// report), and which channels it may touch. Enforced on two cities:
// - `synthetic 12k`: tests/fixtures/scale/production-city.ts, at least 12,000 boarding sides (Taipei and New Taipei together);
// - `bundled Taipei`: tests/fixtures/scale/bundled-city.ts, the real bundled catalog and route shapes, read as shipped (never rebuilt).
// The audit behind the numbers (each channel's cardinality, cadence and invalidation) is app/docs/renderer-channel-audit.md.
//
// A row's ceiling is a margin above the larger of the two cities' measures (the table's comments), so a regression (a citywide part
// on a selection, a part resent unchanged, a second commit) trips it. A bundle rebuild moves the bundled city's numbers: most rows have
// wide margins, but the route and ride rows grow with the longest route, and a rebuild that lengthens it is meant to trip them.
// Never raise a ceiling to get green without saying why in the audit doc. A new interaction in the drive needs a row here (the first
// test checks it).
//
// What the bridge measures are: UTF-8 bytes of every message posted, scene transactions that replaced the context (`ctx`), messages, and
// the channels carried. Not measured here (device or Simulator only): native decode and apply, source writes, frame gaps.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bundledCity } from './fixtures/scale/bundled-city';
import { productionScaleCity, type ScaleCity } from './fixtures/scale/production-city';
import { KIB, drive, report, stubBrowser, type Run } from './support/renderer-scale';

const CONTEXT = ['context.stops', 'context.routeStops', 'context.routes', 'context.highlights', 'context.callouts'] as const;
const ROUTE_STATE = [...CONTEXT, 'interaction', 'basemap'] as const;
const ALL = ['viewport', 'basemap', ...CONTEXT, 'fleet.tracks', 'fleet.paths', 'signals', 'location', 'interaction', 'profile'] as const;
type Channel = (typeof ALL)[number];

interface Budget {
  /** Most UTF-8 bytes of all messages the interaction posts, in KiB. */
  kib: number;
  /** Most messages posted, and most context replacements. */
  messages: number;
  ctx: number;
  /** The only channels it may carry. */
  channels: readonly Channel[];
}

const row = (kib: number, channels: readonly Channel[], messages = 1, ctx = channels.includes('context.stops') ? 1 : 0): Budget => ({
  kib,
  messages,
  ctx,
  channels,
});
const NOTHING: Budget = { kib: 0, messages: 0, ctx: 0, channels: [] };

// Measured today (synthetic 12k / bundled Taipei), in KiB: in the comment above each row.
const BUDGET: Record<string, Budget> = {
  // Initial scene and capabilities: no stop catalog on the wire. 1.1 / 1.1.
  launch: row(2, ALL, 3, 1),
  // The open place's sides, their pills, lanes, islands and crossings: the selection, never the city. 3.4 / 3.5.
  'stop open (cold)': row(5, CONTEXT),
  'stop open (warm)': row(5, CONTEXT),
  'stop open with buses': row(5, CONTEXT),
  'stop open (en)': row(5, CONTEXT),
  'switch to place 1': row(5, CONTEXT),
  'switch to place 2': row(5, CONTEXT),
  'switch to place 3': row(5, CONTEXT),
  'switch to place 4': row(5, CONTEXT),
  'switch to place 5': row(5, CONTEXT),
  // The same place again: nothing at all.
  'stop open again (no-op)': NOTHING,
  // Another side of the open place: the same parts with a new `selected`. 3.4 / 3.4.
  'side switch': row(5, CONTEXT),
  // Empty context parts. 0.2 / 0.2.
  'stop close': row(1, CONTEXT),
  'stop close (after route)': row(1, CONTEXT),
  'stop close with buses': row(1, CONTEXT),
  'stop close (en)': row(1, CONTEXT),
  // The route by reference (the renderer has its road shape) and its stop occurrences, one transaction with its interaction policy and
  // basemap. A typical route 27.0 / 29.5; the longest (70 / 92 stops) 29.9 / 40.5: the route stops grow with the route's length.
  'route open': row(48, ROUTE_STATE),
  'ride route open (longest)': row(48, ROUTE_STATE),
  'route close': row(5, ROUTE_STATE),
  // A ride's road ahead, every ~6-9 s: the changed parts only (`contextParts`), the ride-ahead highlight and, at the start, the hidden
  // route line. 0.5 / 0.5 and 0.4 / 0.4 (were 18.3 / 24.9 each: the whole context, the route's stops riding along unchanged).
  'ride start': row(1, ['context.routes', 'context.highlights'], 1, 1),
  'ride-ahead step': row(1, ['context.highlights'], 1, 1),
  'ride end': row(1, ROUTE_STATE),
  // 120 buses: tracks and their paths by reference, then tracks only. 41.8 / 42.2 and 36.7 / 36.9 (about 310 B a track).
  'buses on': row(48, ['fleet.tracks', 'fleet.paths']),
  'buses tick': row(40, ['fleet.tracks']),
  'buses off': row(1, ['fleet.tracks']),
  // The native catalog carries both languages: a language switch is the basemap's label language only. 0.2 / 0.2.
  'language switch': row(1, ['basemap']),
  // The free map: 12 starred sides and the card in view's glow and lanes. 3.3 / 3.3; off 0.2.
  'home marks': row(5, CONTEXT),
  'carousel swipe': row(5, CONTEXT),
  'carousel swipe again': row(5, CONTEXT),
  'home marks off': row(1, CONTEXT),
  // A device fix crosses only when its kind changes (the native renderer has its own location service). 0.2, then nothing.
  'location fix': row(1, ['location']),
  'location fix again': NOTHING,
  // Six signal heads near you, replaced whole. 1.6 / 1.6.
  'signals on': row(2, ['signals']),
  'signals tick': row(2, ['signals']),
  'signals off': row(1, ['signals']),
  // A new renderer replays the whole scene in its initialize payload (no context transaction). 0.8 / 0.8.
  'renderer recovery': row(6, ALL, 1, 0),
};

/** The rows an interaction's measure breaks, as `[label, what, measured, budget]`. */
function overBudget(run: Run): [string, string, number | string, number | string][] {
  const out: [string, string, number | string, number | string][] = [];
  for (const [label, x] of Object.entries(run.m)) {
    const b = BUDGET[label];
    if (!b) {
      out.push([label, 'no budget row', '', '']);
      continue;
    }
    const kib = Math.round((x.bytes / KIB) * 10) / 10;
    if (x.bytes > b.kib * KIB) out.push([label, 'KiB', kib, b.kib]);
    if (x.messages > b.messages) out.push([label, 'messages', x.messages, b.messages]);
    if (x.contextCommits > b.ctx) out.push([label, 'context commits', x.contextCommits, b.ctx]);
    const extra = Object.keys(x.channels).filter(c => !(b.channels as readonly string[]).includes(c));
    if (extra.length) out.push([label, 'channels', extra.join(','), b.channels.join(',')]);
    if (x.catalogSides > 0) out.push([label, 'catalog sides', x.catalogSides, 0]);
    if (label !== 'launch' && (x.counters.placesScanned ?? 0) > 0) out.push([label, 'place-list walks', x.counters.placesScanned!, 0]);
  }
  return out;
}

const CITIES: [string, () => ScaleCity][] = [
  ['synthetic 12k', () => productionScaleCity()],
  ['bundled Taipei', bundledCity],
];

describe.each(CITIES)('renderer bridge budget: %s', (_name, cityOf) => {
  let restore: () => void;
  let native: Run, gl: Run;
  beforeAll(async () => {
    restore = stubBrowser();
    const city = cityOf();
    native = await drive(city, { stopCatalog: true, routeShapes: true });
    gl = await drive(city, { stopCatalog: true, routeShapes: false }, 'gl');
    if (process.env.RENDERER_SCALE_REPORT) report([native]);
  }, 90_000);
  afterAll(() => restore());

  it('measures every interaction the budget lists, and lists every interaction it measures', () => {
    expect(Object.keys(BUDGET).filter(k => !native.m[k])).toEqual([]);
    expect(Object.keys(native.m).filter(k => !BUDGET[k])).toEqual([]);
  });

  it('keeps every interaction within its bytes, messages, context commits and channels, with no catalog side or city walk', () => {
    expect(overBudget(native)).toEqual([]);
  });

  it('on gl, walks the place list only at launch, as the native catalog does', () => {
    const walks = Object.values(gl.m).filter(x => x.label !== 'launch' && (x.counters.placesScanned ?? 0) > 0);
    expect(walks.map(x => [x.label, x.counters.placesScanned])).toEqual([]);
  });
});

describe('bundled Taipei fixture', () => {
  it('is the shipped catalog: real sides, places and route directions, nearly all on their bundled road shapes', () => {
    const city = bundledCity();
    expect(city.sides).toBeGreaterThan(5000);
    expect(city.places.length).toBeGreaterThan(2500);
    expect(city.routes.length).toBeGreaterThan(800);
    // A rebuild that stops matching the shapes would silently draw chords: the route rows would no longer measure real shapes.
    expect(city.roadShaped / city.routes.length).toBeGreaterThan(0.95);
    expect(city.places.every(p => p.locations.every(l => /^tpe:L\d+$/.test(l.id)))).toBe(true);
  });
});

describe('the budget table', () => {
  it('fails an interaction that resends the city: the inline catalog (no capabilities) breaks every selection row', async () => {
    const restore = stubBrowser();
    try {
      const inline = await drive(bundledCity(), { stopCatalog: false, routeShapes: false });
      const broken = new Set(overBudget(inline).map(([label]) => label));
      for (const k of ['stop open (cold)', 'side switch', 'stop close', 'carousel swipe', 'language switch']) expect(broken).toContain(k);
    } finally {
      restore();
    }
  }, 90_000);
});
