// The get-off matcher runs twice: the shared C matcher the iOS and Android shells call (native/ride-reminder/matcher.c) and the TypeScript
// reference (core/ride-reminder-matcher.ts, which the web simulator and the headless journey tests use). This feeds the same synthetic
// rides through both, fix by fix, and checks they agree on every result and on what a rider is told: the C matcher is compiled here with
// the host's C compiler through a small line driver (tests/native/ride_matcher_driver.c). Skipped where there is no `cc`.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Frame } from '../src/core/geometry/frame';
import { RideReminderMatcher, type RideMatch } from '../src/core/ride-reminder-matcher';
import { RIDE_REMINDER_VERSION, type RideRouteSnapshot } from '../src/core/ride-reminder';

const hasCc = spawnSync('cc', ['--version']).status === 0;
const frame = new Frame(25.04, 121.53);
const EPOCH = 1_800_000_000_000;
const STATES = ['acquiring', 'uncertain', 'tracking', 'approaching', 'missed'] as const;
const REASONS = [undefined, 'location-stale', 'location-inaccurate', 'off-route', 'ambiguous', 'implausible-motion'] as const;
const ALERTS = [undefined, 'next-stop', 'qualified'] as const;

/** A route drawn in metres east/north of the frame's origin, with stops at some of its vertices. */
interface Line {
  vertices: [number, number][];
  stops: number[];
  /** Occurrences the bus only drives past. */
  passBy?: number[];
}
/** One fix: seconds since the ride's start, metres east and north, and optional accuracy, speed, heading and "now" (seconds). */
type Row = [s: number, x: number, y: number, accuracy?: number, speed?: number, heading?: number, now?: number];
interface Ride {
  name: string;
  line: Line;
  destination: number;
  boarding?: number;
  fixes: Row[];
}
/** What a result says, the same shape from both matchers. */
interface Said {
  state: string;
  reason?: string;
  alert?: string;
  lastPassed?: number;
  next?: number;
  remaining?: number;
}

function cumulative(line: Line): number[] {
  let d = 0;
  return line.vertices.map(([x, y], i) => {
    const [px, py] = line.vertices[i - 1] ?? [x, y];
    return (d += Math.hypot(x - px, y - py));
  });
}
function snapshot(line: Line): RideRouteSnapshot {
  const metres = cumulative(line);
  return {
    version: RIDE_REMINDER_VERSION,
    routeId: 'synthetic',
    routeName: 'synthetic',
    direction: 0,
    directionName: 'outbound',
    coordinates: line.vertices.map(([x, y]) => [frame.lon(x), frame.lat(y)]),
    stops: line.stops.map((vertex, occurrence) => ({
      occurrence,
      vertex,
      distanceM: metres[vertex]!,
      stopId: `s${occurrence}`,
      name: `Stop ${occurrence}`,
      ...(line.passBy?.includes(occurrence) ? { passBy: true as const } : {}),
    })),
  };
}
const num = (v: number | undefined) => (v === undefined ? 'nan' : String(v));

function fromTs(m: RideMatch): Said {
  if (!('remainingStops' in m)) return { state: m.state, reason: m.reason };
  return {
    state: m.state,
    alert: m.alert,
    lastPassed: m.lastPassedOccurrence,
    next: m.nextOccurrence,
    remaining: m.remainingStops,
  };
}
function fromC(line: string): Said {
  const [state, reason, alert, lastPassed, next, remaining] = line.split(' ').map(Number) as number[];
  const said: Said = { state: STATES[state!]!, reason: REASONS[reason!] };
  if (said.state === 'acquiring' || said.state === 'uncertain') return said;
  return {
    state: said.state,
    alert: ALERTS[alert!],
    lastPassed: lastPassed! < 0 ? undefined : lastPassed,
    next: next! < 0 ? undefined : next,
    remaining: remaining,
  };
}

let dir = '';
let driver = '';
beforeAll(() => {
  if (!hasCc) return;
  dir = mkdtempSync(join(tmpdir(), 'tpbus-matcher-'));
  driver = join(dir, 'driver');
  const flags = ['-std=c99', '-Wall', '-Wextra', '-Werror'];
  const src = (rel: string) => fileURLToPath(new URL(rel, import.meta.url)); // whatever directory vitest runs from
  execFileSync('cc', [...flags, src('../native/ride-reminder/matcher.c'), src('native/ride_matcher_driver.c'), '-lm', '-o', driver]);
});
afterAll(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

/** Runs a ride through the compiled C matcher: one result line per fix. */
function runC(ride: Ride): Said[] {
  const metres = cumulative(ride.line);
  const lines = [
    `route ${ride.line.vertices.length} ${ride.line.stops.length} ${ride.destination} ${ride.boarding ?? -1} 0`,
    ...ride.line.vertices.map(([x, y]) => `${frame.lon(x)} ${frame.lat(y)}`),
    ...ride.line.stops.map(v => `${v} ${metres[v]}`),
    ...(ride.line.passBy ?? []).map(i => `passby ${i}`),
    ...ride.fixes.map(
      ([s, x, y, accuracy, speed, heading, now]) =>
        `fix ${frame.lon(x)} ${frame.lat(y)} ${accuracy ?? 7} ${EPOCH + s * 1000} ${EPOCH + (now ?? s) * 1000} ${num(speed)} ${num(heading)}`,
    ),
  ];
  const out = execFileSync(driver, { input: lines.join('\n') + '\n' })
    .toString()
    .trim()
    .split('\n');
  const setup = 1 + (ride.line.passBy?.length ?? 0);
  expect(out.slice(0, setup).every(line => line === 'ok')).toBe(true);
  return out.slice(setup).map(fromC);
}
function runTs(ride: Ride): Said[] {
  const matcher = new RideReminderMatcher(snapshot(ride.line), ride.destination, ride.boarding);
  return ride.fixes.map(([s, x, y, accuracy, speed, heading, now]) =>
    fromTs(
      matcher.accept(
        {
          longitude: frame.lon(x),
          latitude: frame.lat(y),
          accuracyM: accuracy ?? 7,
          timestampMs: EPOCH + s * 1000,
          speedMps: speed,
          headingDegrees: heading,
        },
        EPOCH + (now ?? s) * 1000,
      ),
    ),
  );
}

/** A straight road east, 900 m, a stop every 150 m (occurrences 0 to 6). */
const STRAIGHT: Line = { vertices: Array.from({ length: 7 }, (_, i) => [i * 150, 0]), stops: [0, 1, 2, 3, 4, 5, 6] };
/** East 600 m, then north 600 m, stops every 200 m along it. */
const CORNER: Line = {
  vertices: [
    [0, 0],
    [200, 0],
    [400, 0],
    [600, 0],
    [600, 200],
    [600, 400],
    [600, 600],
  ],
  stops: [0, 1, 2, 3, 4, 5, 6],
};
/** Fixes every `every` seconds from `from` to `to` metres east along y = `y`, at `speed` m/s. */
function drive(from: number, to: number, speed: number, every: number, y = 0, t0 = 0): Row[] {
  const rows: Row[] = [];
  for (let t = 0; from + speed * t <= to; t += every) rows.push([t0 + t, from + speed * t, y]);
  return rows;
}
/** Along CORNER by distance travelled. */
function alongCorner(d: number): [number, number] {
  return d <= 600 ? [d, 0] : [600, Math.min(600, d - 600)];
}

const RIDES: Ride[] = [
  { name: 'a ride at 10 m/s, a fix every 3 s, to occurrence 5', line: STRAIGHT, destination: 5, fixes: drive(40, 860, 10, 3) },
  { name: 'a slow crawl at 3.5 m/s, a fix every second', line: STRAIGHT, destination: 4, fixes: drive(330, 640, 3.5, 1) },
  { name: 'a short hop to the next stop', line: STRAIGHT, destination: 2, fixes: drive(160, 330, 8, 2) },
  {
    name: 'a dwell with jitter at a stop, then on',
    line: STRAIGHT,
    destination: 4,
    fixes: [
      ...drive(200, 440, 9, 3),
      ...[1, 2, 3, 4, 5, 6].map((i): Row => [24 + i * 3, 446 + (i % 2 ? 3 : -3), i % 2 ? 2 : -2]),
      ...drive(450, 640, 9, 3, 0, 45),
    ],
  },
  {
    name: 'a stale fix, an out-of-order fix and an inaccurate one in a good ride',
    line: STRAIGHT,
    destination: 5,
    fixes: [
      [0, 300, 0],
      [3, 330, 0],
      [6, 360, 0],
      [9, 390, 0, 7, undefined, undefined, 30],
      [12, 420, 0],
      [10, 400, 0],
      [15, 450, 0, 400],
      [18, 480, 0],
      [21, 510, 0],
    ],
  },
  { name: 'a parallel road 200 m north stays off route', line: STRAIGHT, destination: 5, fixes: drive(100, 700, 10, 3, 200) },
  {
    name: 'one 500 m jump is set aside, two drop the track',
    line: STRAIGHT,
    destination: 6,
    fixes: [...drive(100, 190, 10, 3), [12, 160, 500], [15, 230, 0], [18, 260, 0], [21, 290, 500], [24, 300, 500], [27, 320, 0]],
  },
  {
    name: 'heading against the route with a plausible speed',
    line: STRAIGHT,
    destination: 5,
    fixes: drive(100, 400, 10, 3).map(([t, x, y]): Row => [t, x, y, 7, 10, 270]),
  },
  {
    name: 'round the corner to occurrence 5',
    line: CORNER,
    destination: 5,
    fixes: Array.from({ length: 34 }, (_, i): Row => [i * 3, ...alongCorner(100 + i * 30)]),
  },
  {
    name: 'starting past the destination',
    line: STRAIGHT,
    destination: 2,
    fixes: drive(500, 700, 10, 3),
  },
  {
    name: 'a gap of 40 s without fixes',
    line: STRAIGHT,
    destination: 5,
    fixes: [...drive(100, 250, 10, 3), [55, 600, 0], [58, 630, 0], [61, 660, 0], [64, 690, 0]],
  },
  { name: 'boarding at occurrence 2', line: STRAIGHT, destination: 5, boarding: 2, fixes: drive(280, 860, 12, 2) },
];

/**
 * A freeway leg as New Taipei's data has it (939副 to 恩主公醫院): the last stop before it is 21 km back, and the last point the bus only
 * drives past is 300 m short of the destination.
 */
const FREEWAY: Line = {
  vertices: [
    [0, 0],
    [400, 0],
    [800, 0],
    [7_000, 0],
    [14_000, 0],
    [21_500, 0],
    [21_800, 0],
    [22_200, 0],
  ],
  stops: [0, 1, 2, 3, 4, 5, 6, 7],
  passBy: [3, 4, 5],
};
const HOSPITAL = 6;
/** The metres left at the first alert, and its kind. */
function firstAlert(ride: Ride, said = runC(ride)): { kind: string; left: number } | undefined {
  const i = said.findIndex(s => s.alert);
  return i < 0
    ? undefined
    : { kind: said[i]!.alert!, left: cumulative(ride.line)[ride.line.stops[ride.destination]!]! - ride.fixes[i]![1] };
}

describe.skipIf(!hasCc)('a freeway leg with points the bus only drives past', () => {
  const ride = (speed: number, line = FREEWAY, every = 2, extra: Partial<Ride> = {}): Ride => ({
    name: 'freeway',
    line,
    destination: HOSPITAL,
    fixes: drive(300, 21_790, speed, every),
    ...extra,
  });
  it.each([4, 8, 14, 25])('both matchers agree at %d m/s', speed => expect(runC(ride(speed))).toEqual(runTs(ride(speed))));
  it('says "get off next" three minutes out at freeway speed, and never later than 2 km out', () => {
    expect(firstAlert(ride(25))).toMatchObject({ kind: 'next-stop' });
    expect(firstAlert(ride(25))!.left / 25).toBeCloseTo(180, -1);
    for (const speed of [4, 8]) {
      const { kind, left } = firstAlert(ride(speed))!;
      expect(kind).toBe('next-stop');
      expect(left).toBeGreaterThan(1_900);
      expect(left).toBeLessThanOrEqual(2_000);
    }
  });
  it('still alerts from a fix every 12 s, and after GPS was lost on the way', () => {
    expect(firstAlert(ride(25, FREEWAY, 12))!.left).toBeGreaterThan(4_000);
    const lost = ride(25);
    lost.fixes = lost.fixes.filter(([, x]) => x < 10_000 || x > 21_000); // back 800 m before the stop
    expect(firstAlert(lost)).toMatchObject({ kind: 'next-stop' });
    expect(firstAlert(lost)!.left).toBeGreaterThan(600);
  });
  it('an unmarked route, as an older page sends it, alerts as before: past the point 300 m out', () => {
    const { passBy: _, ...unmarked } = FREEWAY;
    const alert = firstAlert(ride(14, unmarked))!;
    expect(alert.left).toBeLessThanOrEqual(300);
  });
  it('a leg between two stops with no such points alerts as it starts, however long', () => {
    const plain: Line = { vertices: [0, 400, 800, 21_800].map((x): [number, number] => [x, 0]), stops: [0, 1, 2, 3] };
    expect(firstAlert({ ...ride(25, plain), destination: 3 })!.left).toBeGreaterThan(20_800);
  });
  it('waits on a leg that begins at such a point, as a service window can', () => {
    const line: Line = { vertices: [0, 14_000].map((x): [number, number] => [x, 0]), stops: [0, 1], passBy: [0] };
    const r: Ride = { name: 'window', line, destination: 1, fixes: drive(50, 13_990, 14, 2) };
    expect(runC(r)).toEqual(runTs(r));
    expect(firstAlert(r)!.left).toBeLessThanOrEqual(2_600);
    expect(firstAlert(r)!.left).toBeGreaterThan(2_000);
  });
  it('gives the qualified alert near the stop on imprecise fixes, with such points still ahead', () => {
    // 40 m accuracy never makes the confident alert. Two such points lie in the last 120 m before the stop.
    const line: Line = {
      vertices: [0, 5_000, 9_880, 9_940, 10_000, 10_400].map((x): [number, number] => [x, 0]),
      stops: [0, 1, 2, 3, 4, 5],
      passBy: [1, 2, 3],
    };
    const r: Ride = { name: 'imprecise', line, destination: 4, fixes: drive(9_300, 9_990, 12, 2).map(([t, x, y]): Row => [t, x, y, 40]) };
    expect(runC(r)).toEqual(runTs(r));
    expect(firstAlert(r)).toMatchObject({ kind: 'qualified' });
    expect(firstAlert(r)!.left).toBeGreaterThan(180);
  });
  it('alerts for a stop with only such points before it', () => {
    const line: Line = {
      vertices: [0, 1_000, 5_000, 9_000, 9_600].map((x): [number, number] => [x, 0]),
      stops: [0, 1, 2, 3, 4],
      passBy: [0, 1, 2],
    };
    const r: Ride = { name: 'start', line, destination: 3, fixes: drive(50, 8_990, 14, 2) };
    expect(runC(r)).toEqual(runTs(r));
    expect(firstAlert(r)!.left).toBeGreaterThan(2_000);
  });
});

describe.skipIf(!hasCc)('the C get-off matcher and the TypeScript reference agree', () => {
  it.each(RIDES)('$name', ride => {
    const c = runC(ride),
      ts = runTs(ride);
    expect(c).toEqual(ts);
  });

  it('says "get off next" only once the stop before the destination is passed', () => {
    // A qualified alert ("about to arrive") may come earlier on a short last leg, by design; the shells send only the first alert.
    for (const ride of RIDES)
      for (const s of runC(ride).filter(s => s.alert === 'next-stop')) expect(s.remaining, `${ride.name}: ${JSON.stringify(s)}`).toBe(1);
  });

  it('the rides reach the outcomes they are meant to', () => {
    const alerted = (name: string) => runC(RIDES.find(r => r.name === name)!).some(s => s.alert);
    expect(alerted('a ride at 10 m/s, a fix every 3 s, to occurrence 5')).toBe(true);
    expect(alerted('a slow crawl at 3.5 m/s, a fix every second')).toBe(true);
    expect(alerted('round the corner to occurrence 5')).toBe(true);
    expect(alerted('a parallel road 200 m north stays off route')).toBe(false);
    expect(alerted('starting past the destination')).toBe(false);
    const offRoute = runC(RIDES.find(r => r.name.startsWith('a parallel road'))!);
    expect(offRoute.every(s => s.state === 'acquiring' || s.state === 'uncertain')).toBe(true);
    const bad = runC(RIDES.find(r => r.name.startsWith('a stale fix'))!);
    expect(bad[3]?.reason).toBe('location-stale');
    expect(bad[5]?.reason).toBe('location-stale');
    expect(bad[6]?.reason).toBe('location-inaccurate');
    expect(bad.at(-1)?.state).toBe('tracking');
  });

  it('refuses a route it cannot use, as the shells rely on', () => {
    const out = execFileSync(driver, {
      input: `route 2 2 0 -1 0\n${frame.lon(0)} ${frame.lat(0)}\n${frame.lon(9)} ${frame.lat(0)}\n0 0\n1 9\n`,
    })
      .toString()
      .trim();
    expect(out).toBe('refused');
  });
});
