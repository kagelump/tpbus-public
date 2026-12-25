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
  /** Tracked by stop order: the vertices are the stops (no road shape). Only the C matcher has this mode. */
  sequence?: boolean;
  /** The vertices are the road, but some stops are joined by a straight line only. Only the C matcher has this mode. */
  gaps?: boolean;
  legs?: boolean;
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
function runC(ride: Ride, after: string[] = []): Said[] {
  const metres = cumulative(ride.line);
  const lines = [
    `route ${ride.line.vertices.length} ${ride.line.stops.length} ${ride.destination} ${ride.boarding ?? -1} ${ride.sequence ? 1 : ride.gaps ? 2 : ride.legs ? 3 : 0}`,
    ...ride.line.vertices.map(([x, y]) => `${frame.lon(x)} ${frame.lat(y)}`),
    ...ride.line.stops.map(v => `${v} ${metres[v]}`),
    ...(ride.line.passBy ?? []).map(i => `passby ${i}`),
    ...ride.fixes.map(
      ([s, x, y, accuracy, speed, heading, now]) =>
        `fix ${frame.lon(x)} ${frame.lat(y)} ${accuracy ?? 7} ${EPOCH + s * 1000} ${EPOCH + (now ?? s) * 1000} ${num(speed)} ${num(heading)}`,
    ),
    ...after,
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
  return feed(tsMatcher(ride), ride);
}
const tsMatcher = (ride: Ride) => new RideReminderMatcher(snapshot(ride.line), ride.destination, ride.boarding);
function feed(matcher: RideReminderMatcher, ride: Ride): Said[] {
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

/** An ordinary last leg of 21 km. */
const PLAIN: Line = { vertices: [0, 400, 800, 21_800].map((x): [number, number] => [x, 0]), stops: [0, 1, 2, 3] };

describe.skipIf(!hasCc)('GPS lost while the alert waits on a long last leg', () => {
  /** What both matchers say when asked at each second with no further fix. */
  const silent = (ride: Ride, seconds: number[]) => {
    const c = runC(ride, seconds.map(s => `silent ${EPOCH + s * 1000}`)); // prettier-ignore
    const said = c.slice(ride.fixes.length);
    if (!ride.sequence) {
      const ts = tsMatcher(ride);
      feed(ts, ride);
      expect(seconds.map(s => (ts.silent(EPOCH + s * 1000) ? 'qualified' : undefined))).toEqual(said.map(x => x.alert));
    }
    return said.map(x => x.alert);
  };
  const upTo = (metres: number, speed: number, extra: Partial<Ride> = {}): Ride => ({
    name: 'lost',
    line: PLAIN,
    destination: 3,
    fixes: drive(300, metres, speed, 2),
    ...extra,
  });
  it.each([false, true])('alerts without a fix once the bus could be near, not before (stop order: %s)', sequence => {
    const ride = upTo(10_000, 25, { sequence });
    const last = ride.fixes.at(-1)![0];
    // 11,800 m left, alert due at 4,500 m: 263 s at 100 km/h.
    expect(silent(ride, [last, last + 250, last + 280])).toEqual([undefined, undefined, 'qualified']);
  });
  it('takes a slow bus for one that may speed up to 100 km/h', () => {
    const ride = upTo(5_000, 5);
    const last = ride.fixes.at(-1)![0];
    expect(silent(ride, [last + 520, last + 545])).toEqual([undefined, 'qualified']); // 14,800 m at 27.8 m/s: 533 s
  });
  it('alerts by itself on fixes that are no good, and stays quiet while good ones come', () => {
    const ride = upTo(18_000, 5); // slower than the time was reckoned with
    expect(firstAlert(ride)).toBeUndefined();
    const bad = upTo(10_000, 25);
    const last = bad.fixes.at(-1)![0];
    bad.fixes.push(...Array.from({ length: 80 }, (_, i): Row => [last + 5 + i * 5, 10_000, 900, i % 2 ? 30 : 300]));
    const said = runC(bad);
    expect(said).toEqual(runTs(bad));
    const at = said.findIndex(s => s.alert);
    expect(said[at]).toMatchObject({ state: 'approaching', alert: 'qualified' });
    expect(bad.fixes[at]![0] - last).toBeGreaterThan(250);
    expect(bad.fixes[at]![0] - last).toBeLessThan(275);
  });
  it('does not alert from far out on imprecise fixes that still place the bus', () => {
    const ride = upTo(8_000, 5, { fixes: drive(300, 18_000, 5, 2).map(([t, x, y]): Row => [t, x, y, x > 3_000 ? 30 : 7]) });
    expect(runC(ride)).toEqual(runTs(ride));
    expect(firstAlert(ride)).toBeUndefined();
    const near = { ...ride, fixes: drive(300, 21_700, 20, 2).map(([t, x, y]): Row => [t, x, y, x > 3_000 ? 30 : 7]) };
    expect(runC(near)).toEqual(runTs(near));
    expect(firstAlert(near)).toMatchObject({ kind: 'qualified' });
    expect(firstAlert(near)!.left).toBeGreaterThan(2_800);
  });
  it.each([false, true])('is not armed for a rider still waiting at the last stop, who loses GPS there (stop order: %s)', sequence => {
    // 30 m past the pole, a few metres of drift either way.
    const waiting = Array.from({ length: 200 }, (_, i): Row => [i * 2, 830 + ((i * 7) % 11) - 5, ((i * 5) % 9) - 4, 9]);
    expect(silent({ name: 'waiting', line: PLAIN, destination: 3, boarding: 2, fixes: waiting, sequence }, [9_000])).toEqual([undefined]);
  });
  it('keeps the time when the runtime drops the alert for a poor fix after it', () => {
    const ride = upTo(21_000, 25);
    const at = runC(ride).findIndex(s => s.alert);
    ride.fixes = ride.fixes.slice(0, at + 1);
    const [t, x] = ride.fixes[at]!;
    ride.fixes.push([t + 2, x + 50, 0, 90]);
    expect(runC(ride).at(-1)!.alert).toBeUndefined();
    expect(silent(ride, [t + 10, t + 21])).toEqual([undefined, 'qualified']);
  });
  it('waits on while good fixes off the route place the bus far from the stop, and still alerts', () => {
    const ride = upTo(10_000, 25);
    const last = ride.fixes.at(-1)![0];
    // A detour 900 m aside, standing for 400 s: 11,800 m in a straight line, 9,800 m of it before the alert, 353 s.
    ride.fixes.push(...Array.from({ length: 80 }, (_, i): Row => [last + 5 + i * 5, 10_000, 900]));
    expect(runC(ride)).toEqual(runTs(ride));
    expect(firstAlert(ride)).toBeUndefined();
    expect(silent(ride, [last + 400 + 330, last + 400 + 375])).toEqual([undefined, 'qualified']);
  });
  it('is not armed before the last leg, nor on a short one', () => {
    expect(silent(upTo(700, 10), [9_000])).toEqual([undefined]);
    const line: Line = { vertices: [0, 400, 800, 2_700].map((x): [number, number] => [x, 0]), stops: [0, 1, 2, 3] };
    const stopped: Row[] = Array.from({ length: 5 }, (_, i) => [60 + i * 2, 822, 0]);
    expect(silent({ name: 'short', line, destination: 3, fixes: [...drive(300, 810, 10, 2), ...stopped] }, [9_000])).toEqual([undefined]);
  });
});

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
    expect(runC(lost)).toEqual(runTs(lost));
    expect(firstAlert(lost)).toMatchObject({ kind: 'qualified' }); // due long ago: the first fix back gives it
    expect(firstAlert(lost)!.left).toBeGreaterThan(700);
  });
  it('an unmarked route, as an older page sends it, alerts as before: past the point 300 m out', () => {
    const { passBy: _, ...unmarked } = FREEWAY;
    const alert = firstAlert(ride(14, unmarked))!;
    expect(alert.left).toBeLessThanOrEqual(300);
  });
  it('waits on a long leg without such points by the same rule, and not on a leg under 2 km', () => {
    const long = { ...ride(25, PLAIN), destination: 3 };
    expect(runC(long)).toEqual(runTs(long));
    expect(firstAlert(long)).toMatchObject({ kind: 'next-stop' });
    expect(firstAlert(long)!.left / 25).toBeCloseTo(180, -1);
    const line: Line = { vertices: [0, 400, 800, 2_780].map((x): [number, number] => [x, 0]), stops: [0, 1, 2, 3] };
    const short: Ride = { name: 'short', line, destination: 3, fixes: drive(300, 2_770, 8, 2) };
    expect(runC(short)).toEqual(runTs(short));
    expect(firstAlert(short)!.left).toBeGreaterThan(1_930);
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

/** Fixes every `every` seconds at `speed` along a road drawn as corner points, which need not pass exactly by the stops. */
function follow(road: [number, number][], speed: number, every = 2, t0 = 0): Row[] {
  const rows: Row[] = [];
  let ahead = 0; // metres of the next segment before the next fix
  let t = t0;
  for (let i = 1; i < road.length; i++) {
    const [ax, ay] = road[i - 1]!,
      [bx, by] = road[i]!;
    const length = Math.hypot(bx - ax, by - ay);
    for (; ahead < length; ahead += speed * every, t += every)
      rows.push([t, ax + ((bx - ax) * ahead) / length, ay + ((by - ay) * ahead) / length]);
    ahead -= length;
  }
  return rows;
}
const stopsAt = (...vertices: [number, number][]): Line => ({ vertices, stops: vertices.map((_, i) => i) });
/** The fix of the first alert, as [seconds, x, y], and what was said there. */
function alertAt(ride: Ride): { t: number; x: number; y: number; said: Said } | undefined {
  const said = runC(ride);
  const i = said.findIndex(s => s.alert);
  return i < 0 ? undefined : { t: ride.fixes[i]![0], x: ride.fixes[i]![1], y: ride.fixes[i]![2], said: said[i]! };
}

describe.skipIf(!hasCc)('tracking by stop order, without a road shape', () => {
  /** The road leaves the straight line between the stops by up to 600 m, as a freeway does. */
  const BENT: [number, number][] = [
    [0, 0],
    [800, 0],
    [2_000, 600],
    [20_000, 600],
    [21_500, 0],
    [21_800, 0],
  ];
  const freeway = (speed: number, extra: Partial<Ride> = {}): Ride => ({
    name: 'freeway by stop order',
    line: FREEWAY,
    destination: HOSPITAL,
    sequence: true,
    fixes: follow(BENT, speed),
    ...extra,
  });

  it('alerts on a freeway leg 2 km or three minutes out, whichever comes first', () => {
    const fast = alertAt(freeway(25))!;
    expect((21_800 - fast.x) / 25).toBeGreaterThan(165);
    expect((21_800 - fast.x) / 25).toBeLessThan(190);
    expect(fast.said).toMatchObject({ state: 'approaching', alert: 'qualified' });
    const slow = alertAt(freeway(8))!;
    expect(21_800 - slow.x).toBeGreaterThan(1_800);
    expect(21_800 - slow.x).toBeLessThanOrEqual(2_000);
  });
  it('keeps saying so on every fix until the stop, so a later fix never takes the alert back', () => {
    const ride = freeway(25);
    const said = runC(ride);
    const first = said.findIndex(s => s.alert);
    const last = ride.fixes.filter(([, x]) => x < 21_780).length - 1;
    expect(said.slice(first, last + 1).every(s => s.alert)).toBe(true);
  });
  it('alerts after GPS was lost on the way, and when the reminder began on the freeway', () => {
    const lost = freeway(25);
    lost.fixes = lost.fixes.filter(([, x]) => x < 5_000 || x > 21_000);
    expect(alertAt(lost)!.x).toBeLessThan(21_200);
    const joined = freeway(25);
    joined.fixes = joined.fixes.filter(([, x]) => x > 9_000);
    expect(alertAt(joined)!.x).toBeLessThan(18_000);
  });
  it('alerts on a long leg without freeway points, by the same rule', () => {
    const line = stopsAt([0, 0], [400, 0], [800, 0], [21_800, 0]);
    const alert = alertAt({ ...freeway(25), line, destination: 3 })!;
    expect(21_800 - alert.x).toBeLessThan(4_600);
    expect(21_800 - alert.x).toBeGreaterThan(4_000);
  });
  it('alerts on an ordinary leg whose road bends away from the straight line, after the stop before', () => {
    const line = stopsAt([0, 0], [400, 0], [800, 0], [1_300, 0], [1_700, 0]);
    const road: [number, number][] = [
      [0, 8],
      [800, 8],
      [900, 120],
      [1_200, 120],
      [1_300, 8],
      [1_700, 8],
    ];
    const alert = alertAt({ name: 'bend', line, destination: 3, sequence: true, fixes: follow(road, 8) })!;
    expect(alert.x).toBeGreaterThan(840);
    expect(alert.x).toBeLessThan(900);
    expect(alert.said).toMatchObject({ lastPassed: 2, next: 3, remaining: 1 });
  });
  it('waits while the bus stands at the stop before, with GPS wandering', () => {
    const line = stopsAt([0, 0], [400, 0], [800, 0], [1_300, 0]);
    const dwell = Array.from({ length: 40 }, (_, i): Row => [102 + i * 2, 800 + (i % 4 < 2 ? 14 : -14), i % 3 ? 12 : -12]);
    const ride: Ride = { name: 'dwell', line, destination: 3, sequence: true, fixes: [...follow([[0, 5], [800, 5]], 8), ...dwell] }; // prettier-ignore
    expect(alertAt(ride)).toBeUndefined();
    ride.fixes.push(...drive(805, 1_290, 8, 2, 5, 184));
    expect(alertAt(ride)!.x).toBeGreaterThan(850);
  });

  /** Out along one side of a road and back along the other, 20 m apart: the destination is opposite the second stop. */
  const OUT_AND_BACK = stopsAt([0, 0], [500, 0], [1_000, 0], [1_500, 0], [1_500, 20], [1_000, 20], [500, 20], [0, 20]);
  const outAndBack = follow([[30, 5], [1_500, 5], [1_500, 15], [0, 15]], 9); // prettier-ignore
  it('stays quiet when an out-and-back route first drives past the destination on the other side', () => {
    const alert = alertAt({ name: 'out and back', line: OUT_AND_BACK, destination: 6, sequence: true, fixes: outAndBack })!;
    expect(alert.y).toBe(15); // on the way back
    expect(alert.x).toBeGreaterThan(500);
    expect(alert.x).toBeLessThan(960);
  });
  it('stays quiet when a loop comes near the destination, and near the stop before it, earlier in the ride', () => {
    // Up the west side, round, and back through the middle: the bus is 60 m from the destination while two stops are still to come.
    const line = stopsAt([0, 0], [0, 600], [0, 1_200], [700, 1_200], [700, 600], [60, 600], [60, 100]);
    const road: [number, number][] = [
      [0, 30],
      [0, 1_200],
      [700, 1_200],
      [700, 600],
      [60, 600],
      [60, 100],
    ];
    const alert = alertAt({ name: 'loop', line, destination: 5, sequence: true, fixes: follow(road, 9) })!;
    expect(alert.y).toBe(600);
    expect(alert.x).toBeLessThan(660);
  });
  /** Nine stops 400 m apart on a straight road; the destination is the last. The road bends off the line on the last leg. */
  const NINE = stopsAt(...Array.from({ length: 9 }, (_, i): [number, number] => [i * 400, 0]));
  const LAST_BEND: [number, number][] = [
    [0, 8],
    [2_830, 8],
    [2_900, 120],
    [3_100, 120],
    [3_195, 8],
  ];
  const nine = (fixes: Row[], extra: Partial<Ride> = {}): Ride => ({ name: 'nine stops', line: NINE, destination: 8, sequence: true, fixes, ...extra }); // prettier-ignore
  const onTheLastLeg = (ride: Ride) => {
    const alert = alertAt(ride);
    expect(alert).toBeDefined();
    expect(alert!.x).toBeGreaterThan(2_820);
    expect(alert!.x).toBeLessThan(3_100);
  };
  it.each([
    ['around the stop before the destination', 2_740, 2_860],
    ['over the last four stops', 1_000, 2_860],
    ['until just before the stop before the destination', 1_000, 2_700],
  ])('alerts when GPS is lost %s', (_, from, to) => onTheLastLeg(nine(follow(LAST_BEND, 8).filter(([, x]) => x < from || x > to))));
  it('alerts when the stop before the destination is drawn 45 m off the road', () => {
    const line = stopsAt(...NINE.vertices.map(([x, y], i): [number, number] => [x, i === 7 ? 53 : y]));
    onTheLastLeg(nine(follow(LAST_BEND, 8), { line }));
  });
  it('alerts when every fix is only good to 40 m', () => onTheLastLeg(nine(follow(LAST_BEND, 8).map(([t, x, y]): Row => [t, x, y, 40]))));
  it('ignores one fix 2 km away', () => {
    const fixes = follow(LAST_BEND, 8);
    fixes[60] = [fixes[60]![0], 3_000, 0];
    onTheLastLeg(nine(fixes));
  });
  it.each([45, 79])('alerts when the reminder starts %d m past the boarding stop', past =>
    onTheLastLeg(nine(follow([[400 + past, 8], ...LAST_BEND.slice(1)], 8), { boarding: 1 })),
  );
  it('alerts when the boarding stop is drawn 45 m off the road', () => {
    const line = stopsAt(...NINE.vertices.map(([x, y], i): [number, number] => [x, i === 1 ? 53 : y]));
    onTheLastLeg(nine(follow([[400, 8], ...LAST_BEND.slice(1)], 8), { line, boarding: 1 }));
  });
  it.each([
    ['walking', 1.4],
    ['cycling', 4],
    ['by another bus', 8],
  ])('says nothing to a rider %s to the stop, with no boarding stop known, then alerts on the ride', (_, speed) => {
    for (const from of [
      [2_000, 700],
      [1_600, 10],
      [2_390, 10],
    ] as [number, number][]) {
      // prettier-ignore
      const there = follow([from, [2_000, 10]], speed);
      if (speed < 2) for (const row of there.slice(-30)) row[1] += 20; // a GPS jump that lasts
      const t0 = there.at(-1)![0];
      const waiting = Array.from({ length: 40 }, (_, i): Row => [t0 + 2 + i * 2, 2_002, 8]);
      const ride = nine([...there, ...waiting], { destination: 6 });
      expect(alertAt(ride), `from ${from}`).toBeUndefined();
      ride.fixes.push(...drive(2_005, 2_390, 8, 2, 5, t0 + 84));
      expect(alertAt(ride)!.x, `from ${from}`).toBeGreaterThan(2_055);
    }
  });
  it('says nothing to a rider still on the way to the boarding stop, then alerts on the ride', () => {
    const line = stopsAt([0, 0], [500, 0], [1_000, 0], [1_500, 0]);
    const ride: Ride = { name: 'waiting', line, destination: 2, boarding: 1, sequence: true, fixes: [] };
    // Dropped off by another bus from the side, coming nearer to both stops.
    const there = follow([[700, 900], [500, 10]], 8); // prettier-ignore
    const t0 = there.at(-1)![0];
    const waiting = Array.from({ length: 60 }, (_, i): Row => [t0 + 2 + i * 2, 500 + (i % 3) * 5, 8]);
    ride.fixes = [...there, ...waiting];
    expect(alertAt(ride)).toBeUndefined();
    ride.fixes.push(...drive(505, 990, 8, 2, 5, t0 + 124));
    expect(alertAt(ride)!.x).toBeGreaterThan(555);
  });
  it('says nothing once the stop is behind, or on another road that never comes near the route', () => {
    const line = stopsAt([0, 0], [500, 0], [1_000, 0], [1_500, 0], [2_000, 0]);
    const past: Ride = { name: 'past', line, destination: 2, sequence: true, fixes: drive(1_100, 1_990, 9, 2, 5) };
    expect(alertAt(past)).toBeUndefined();
    const away: Ride = { name: 'away', line, destination: 2, sequence: true, fixes: follow([[500, 400], [500, 9_000]], 9) }; // prettier-ignore
    expect(alertAt(away)).toBeUndefined();
  });
});

describe.skipIf(!hasCc)('the GPS alert, which knows only the place', () => {
  /** The bus comes from the west (or along `path`) to a stop at 0, 0. The stop before is `gap` metres west. One word per fix: the alert, or the state. */
  const near = (fixes: Row[], { gap = 158, stop = [-gap, 0] as [number, number], within = 'nan' as number | string, from = true } = {}) => {
    const lines = [
      `proximity ${frame.lon(0)} ${frame.lat(0)} ${from ? `${frame.lon(stop[0])} ${frame.lat(stop[1])}` : 'nan nan'}`,
      `within ${within}`,
      ...fixes.map(
        ([s, x, y, accuracy]) => `fix ${frame.lon(x)} ${frame.lat(y)} ${accuracy ?? 8} ${EPOCH + s * 1000} ${EPOCH + s * 1000} nan nan`,
      ),
    ];
    const out = execFileSync(driver, { input: lines.join('\n') + '\n' })
      .toString()
      .trim()
      .split('\n');
    expect(out.slice(0, 2)).toEqual(['ok', 'ok']);
    return out.slice(2).map(line => fromC(line));
  };
  /** East along y at `speed` from `from`, a fix every `every` seconds, standing `halt` seconds at `haltAt`. */
  const drive = ({ from = -700, to = 200, y = 0, speed = 8, every = 2, halt = 0, haltAt = -158, accuracy = 8 }): Row[] => {
    const rows: Row[] = [];
    let stood = 0;
    for (let s = 0, x = from; x <= to; s++) {
      if (s % every === 0) rows.push([s, x, y, accuracy]);
      if (x + speed > haltAt && x <= haltAt && stood < halt) {
        x = haltAt;
        stood++;
      } else x += speed;
    }
    return rows;
  };
  /** Metres from the stop when the alert went out; undefined: it never did. */
  const alertAt = (fixes: Row[], options?: Parameters<typeof near>[1]) => {
    const i = near(fixes, options).findIndex(said => said.alert);
    return i < 0 ? undefined : Math.hypot(fixes[i]![1], fixes[i]![2]);
  };

  it('comes 95 to 130 m out after a halt at a close stop before, at any speed and pace of fixes', () => {
    for (const speed of [4, 6, 8, 10, 14])
      for (const every of [1, 2, 3])
        for (const halt of [0, 15, 90]) {
          const at = alertAt(drive({ speed, every, halt }));
          expect(at, `${speed} m/s, a fix every ${every} s, ${halt} s halt`).toBeGreaterThanOrEqual(85);
          expect(at, `${speed} m/s, a fix every ${every} s, ${halt} s halt`).toBeLessThanOrEqual(130);
        }
  });
  it('comes on a wide road, on a turn, and with a poor position', () => {
    expect(alertAt(drive({ y: 30, halt: 15 }))).toBeGreaterThan(90);
    expect(alertAt(drive({ accuracy: 30, halt: 15 }))).toBeGreaterThan(80);
    const turn = Array.from({ length: 60 }, (_, i): Row => (i < 38 ? [i * 2, -700 + i * 16, 300] : [i * 2, -92 + 0, 300 - (i - 38) * 16]));
    expect(alertAt(turn, { gap: 500 })).toBeGreaterThan(80);
  });
  /** Metres from the stop at each fix where "get ready" was due, and what was said at every fix. */
  const readyAt = (fixes: Row[], ready: number | string, { gap = 158, within = 'nan' as number | string } = {}) => {
    const lines = [
      `proximity ${frame.lon(0)} ${frame.lat(0)} ${frame.lon(-gap)} ${frame.lat(0)}`,
      `within ${within}`,
      `readywithin ${ready}`,
      ...fixes.flatMap(([s, x, y, accuracy]) => [
        `fix ${frame.lon(x)} ${frame.lat(y)} ${accuracy ?? 8} ${EPOCH + s * 1000} ${EPOCH + s * 1000} nan nan`,
        'ready',
      ]),
    ];
    const out = execFileSync(driver, { input: lines.join('\n') + '\n' })
      .toString()
      .trim()
      .split('\n')
      .slice(3);
    return {
      due: fixes.filter((_, i) => out[2 * i + 1] === '1').map(([, x, y]) => Math.hypot(x, y)),
      said: fixes.map((_, i) => fromC(out[2 * i]!)),
    };
  };
  it('says "get ready" about a minute out, 300 to 600 m, even before the stop before, and the alert stays as it is', () => {
    for (const speed of [4, 6, 8, 10, 14]) {
      const ride = drive({ from: -1500, speed, halt: 15 });
      const { due, said } = readyAt(ride, 600);
      expect(due[0], `${speed} m/s`).toBeLessThanOrEqual(Math.max(300, speed * 60));
      expect(due[0], `${speed} m/s`).toBeGreaterThan(Math.max(300, Math.min(600, speed * 60)) - 40);
      expect(said).toEqual(near(ride));
    }
  });
  it('says "get ready" no farther out than the page allows, and not at all without its word or under 300 m', () => {
    const ride = drive({ from: -1500, speed: 14 });
    expect(readyAt(ride, 420).due[0]).toBeLessThanOrEqual(420);
    expect(readyAt(ride, 9000).due[0]).toBeLessThanOrEqual(600);
    for (const metres of ['nan', 0, 299]) expect(readyAt(ride, metres).due).toEqual([]);
  });
  it('does not say "get ready" within 15 s of the alert, to a rider who walks, or to a bus on its way out', () => {
    // At 14 m/s the alert itself is 400 m out, and 15 s more is beyond 600 m.
    expect(readyAt(drive({ from: -1500, speed: 14, every: 1 }), 600, { gap: 900, within: 400 }).due).toEqual([]);
    for (const speed of [6, 10]) {
      const ride = drive({ from: -1500, speed, every: 1 });
      const { due, said } = readyAt(ride, 600, { gap: 900, within: 400 });
      expect(due.length).toBeGreaterThan(0);
      const alert = Math.abs(ride[said.findIndex(s => s.alert)]![1]);
      expect(Math.min(...due) - alert, `${speed} m/s`).toBeGreaterThanOrEqual(14 * speed);
    }
    expect(readyAt(drive({ from: -500, speed: 1.4 }), 600).due).toEqual([]);
    expect(readyAt(drive({ from: 140, to: 900 }), 600).due).toEqual([]);
  });
  it('keeps "get ready" for the bus that comes from the stop before, not one passing the other way', () => {
    const out = drive({ from: -1500, to: 1500 }).map(([s, x]): Row => [s, -x, 15]);
    const back = drive({ from: -1500 }).map(([s, x]): Row => [s + 400, x, 0]);
    const ride = [...out, ...back];
    const { due } = readyAt(ride, 600, { gap: 400 });
    expect(due.length).toBeGreaterThan(0);
    expect(readyAt(out, 600, { gap: 400 }).due).toEqual([]);
  });
  it('goes out farther away where the page says the bus has not been that near before', () => {
    expect(alertAt(drive({ speed: 14 }), { gap: 600, within: 400 })).toBeGreaterThan(350);
    expect(alertAt(drive({ speed: 6 }), { gap: 600, within: 400 })).toBeLessThanOrEqual(180);
    expect(alertAt(drive({ speed: 14 }), { gap: 600, within: 9000 })).toBeLessThanOrEqual(400);
    expect(alertAt(drive({ speed: 14 }), { gap: 600, within: 10 })).toBeGreaterThan(90);
  });
  it('waits for the bus to leave a stop before that is nearer than 130 m, and for the last leg where the bus passes near earlier', () => {
    for (const gap of [45, 60, 80, 100])
      for (const speed of [4, 8, 12])
        for (let shift = 0; shift < 16; shift += 3) {
          const at = alertAt(drive({ from: -700 - shift, speed, halt: 15, haltAt: -gap, every: 1 }), {
            gap,
            within: Math.max(20, gap - 30),
          });
          expect(at, `${gap} m, ${speed} m/s, start ${shift} m earlier`).toBeLessThan(gap);
          expect(at, `${gap} m, ${speed} m/s, start ${shift} m earlier`).toBeGreaterThanOrEqual(12);
        }
    // Past the stop 60 m off on the way to the stop before, 400 m farther on, and back.
    const rows: Row[] = [];
    let s = 0;
    for (let x = -600; x <= 400; x += 16) rows.push([(s += 2), x, 60]);
    for (let x = 400; x >= 0; x -= 16) rows.push([(s += 2), x, 0]);
    const i = near(rows, { gap: -400, within: 30 }).findIndex(said => said.alert);
    expect(rows[i]![2]).toBe(0);
    expect(rows[i]![1]).toBeGreaterThan(100);
    expect(near(rows, { gap: -400, within: 30 }).some(said => said.state === 'missed')).toBe(false);
  });
  it('waits for the way back where the bus first passes the stop and the one before on the other side of the road', () => {
    for (const gap of [60, 80, 100]) {
      const rows: Row[] = [];
      let s = 0;
      for (let x = 600; x >= -gap - 250; x -= 16) rows.push([(s += 2), x, 20]);
      for (let x = -gap - 250; x <= 0; x += 8) rows.push([(s += 2), x, 0]);
      const said = near(rows, { gap, within: 20 });
      const i = said.findIndex(r => r.alert);
      expect(said.some(r => r.state === 'missed')).toBe(false);
      expect(rows[i]![2]).toBe(0);
      expect(rows[i]![1]).toBeGreaterThan(-gap);
    }
  });
  it('does not take the stop before, close by, for the stop where the bus drives on and comes back', () => {
    for (const gap of [40, 50, 80])
      for (const on of [150, 300]) {
        const rows: Row[] = [];
        let s = 0;
        for (let x = -600; x <= on; x += 16) rows.push([(s += 2), x, -gap]);
        for (let y = -gap; y <= 0; y += 10) rows.push([(s += 2), on, y]);
        for (let x = on; x >= -300; x -= 16) rows.push([(s += 2), x, 0]);
        const lines = near(rows, { gap: 0, stop: [0, -gap], within: 20 });
        const end = lines.findIndex(r => r.alert || r.state === 'missed');
        expect(rows[end]![2], `${gap} m, ${on} m on`).toBe(0);
        if (lines[end]!.state === 'missed') expect(rows[end]![1]).toBeLessThan(0);
      }
  });
  it('does not take a way round the block, not seen, for a pass', () => {
    const rows: Row[] = [];
    for (let i = 0; i <= 40; i++) rows.push([i * 2, -200, 700 - i * 17]);
    rows.push([145, 212, 20], [147, 212, 36], [149, 212, 52], [151, 212, 68]);
    expect(near(rows, { from: false, within: 170 }).some(r => r.state === 'missed')).toBe(false);
  });
  it('comes after a gap in the fixes, as soon as the bus is seen again', () => {
    const fixes = drive({}).filter(([, x]) => x < -400 || x > -110);
    expect(alertAt(fixes)).toBeGreaterThan(85);
  });
  it('is not for someone who walks there, waits there, or was never farther away', () => {
    expect(alertAt(drive({ speed: 1.4, from: -400 }))).toBeUndefined();
    expect(alertAt(drive({ from: -100 }))).toBeUndefined();
    const waiting = Array.from({ length: 200 }, (_, i): Row => [i * 2, -158 + 8 * Math.sin(i), 8 * Math.cos(i * 1.7)]);
    expect(alertAt(waiting)).toBeUndefined();
  });
  it('is not for a bus that comes from the other side, turns away or jumps there', () => {
    const back = drive({}).map(([s, x, y, a]): Row => [s, -x, y, a]);
    expect(alertAt(back)).toBeUndefined();
    const away: Row[] = [...drive({ from: -500, to: -180 }), [42, -180, -40], [44, -180, -60], [46, -180, -80]];
    expect(alertAt(away)).toBeUndefined();
    expect(alertAt([...drive({ to: -400 }).slice(0, 15), [30, -100, 0]])).toBeUndefined();
  });
  it('says so when the stop has gone by unseen', () => {
    const fixes = drive({ to: 300 }).filter(([, x]) => x < -200 || x > 40);
    const said = near(fixes);
    expect(said.some(s => s.alert)).toBe(false);
    expect(said.at(-1)!.state).toBe('missed');
    expect(near(drive({ to: 300 }).filter(([, x]) => x < -200)).at(-1)!.state).toBe('tracking');
  });
  it('has a position from the first good fix, halted or not', () => {
    const states = near(drive({ halt: 30 }).filter(([, x]) => x <= -150)).map(s => s.state);
    expect(new Set(states)).toEqual(new Set(['tracking']));
  });
});

describe.skipIf(!hasCc)('the minutes the rider reads', () => {
  /** Stops 400 m apart; the bus drives at 10 m/s and stands `halts[i]` seconds at stop i. */
  const line = stopsAt(...Array.from({ length: 21 }, (_, i): [number, number] => [i * 400, 0]));
  const ride = (halts: Record<number, number>, every = 3): Ride => {
    const fixes: Row[] = [];
    let t = 0;
    for (let x = 30; x < 7_900; x += 10) {
      for (let s = x % 400 ? 1 : (halts[x / 400] ?? 30); s > 0; s--, t++) if (t % every === 0) fixes.push([t, x, 0]);
    }
    return { name: 'halts', line, destination: 20, fixes };
  };
  /** The seconds left at each fix, or -1. */
  const left = (r: Ride): number[] => {
    const metres = cumulative(r.line);
    const input = [
      `route ${r.line.vertices.length} ${r.line.stops.length} ${r.destination} -1 ${r.sequence ? 1 : 0}`,
      ...r.line.vertices.map(([x, y]) => `${frame.lon(x)} ${frame.lat(y)}`),
      ...r.line.stops.map(v => `${v} ${metres[v]}`),
      ...r.fixes.map(([s, x, y]) => `fix ${frame.lon(x)} ${frame.lat(y)} 7 ${EPOCH + s * 1000} ${EPOCH + s * 1000} nan nan\nleft`),
    ];
    const out = execFileSync(driver, { input: input.join('\n') + '\n' }).toString().trim().split('\n'); // prettier-ignore
    return out.slice(1).filter((_, i) => i % 2).map(Number); // prettier-ignore
  };
  it.each([1, 3, 12])('does not jump while the bus stands at a stop, with a fix every %d s', every => {
    const r = ride({ 5: 45, 9: 90 }, every);
    const s = left(r);
    const from = s.findIndex(x => x >= 0);
    expect(r.fixes[from]![1]).toBeLessThan(500);
    expect(s.slice(from).every(x => x >= 0)).toBe(true);
    for (let i = from + 1; i < s.length; i++) expect(s[i]! - s[i - 1]!, `fix ${i}`).toBeLessThan(75);
    // Over the 90 s halt as a whole, not much more than two minutes on 12.
    const halt = r.fixes.flatMap(([, x], i) => (x === 3_600 ? [s[i]!] : []));
    expect(Math.max(...halt) - Math.min(...halt)).toBeLessThan(130);
  });
  it('comes to within a fifth of the time the ride then takes', () => {
    const r = ride({});
    const s = left(r);
    const end = r.fixes.at(-1)![0] + 10;
    for (const at of [0.3, 0.5, 0.7]) {
      const i = Math.floor(r.fixes.length * at);
      expect(s[i]! / (end - r.fixes[i]![0])).toBeGreaterThan(0.8);
      expect(s[i]! / (end - r.fixes[i]![0])).toBeLessThan(1.2);
    }
  });
  it('says nothing for a rider still waiting, without a road shape, or on a fix off the route', () => {
    const waiting = Array.from({ length: 60 }, (_, i): Row => [i * 2, 400 + (i % 4) * 5, i % 2 ? 4 : -4]);
    expect(left({ ...ride({}), fixes: waiting }).every(x => x === -1)).toBe(true);
    expect(left({ ...ride({}), sequence: true }).every(x => x === -1)).toBe(true);
    const off = ride({});
    const [t, x] = off.fixes.at(-1)!;
    off.fixes.push([t + 3, x, 400]);
    expect(left(off).at(-1)).toBe(-1);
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

  describe('a complete road shape, as the shells follow it', () => {
    const LINE = stopsAt([0, 0], [400, 0], [800, 0], [1_200, 0], [1_600, 0], [2_000, 0]);
    const ride = (extra: Partial<Ride>): Ride => ({ name: 'legs', line: LINE, destination: 4, legs: true, fixes: [], ...extra });

    it('alerts on the last leg though every position is 25 m beside the road', () => {
      const r = ride({ fixes: follow([[30, 25], [2_000, 25]], 8) }); // prettier-ignore
      expect(alertAt({ ...r, legs: false })).toBeUndefined();
      const alert = alertAt(r)!;
      expect(alert.x).toBeGreaterThan(1_200);
      expect(alert.x).toBeLessThan(1_560);
    });
    it('finds the road again when the bus left the boarding stop before two fixes were on it', () => {
      const r = ride({ boarding: 0, fixes: follow([[90, 60], [250, 60], [300, 4], [2_000, 4]], 8) }); // prettier-ignore
      const at = (said: Said[]) => said[r.fixes.findIndex(f => f[1] >= 600)]!;
      expect(at(runC({ ...r, legs: false }))).toMatchObject({ state: 'uncertain', reason: 'off-route' });
      expect(at(runC(r))).toMatchObject({ lastPassed: 1, remaining: 3 });
      expect(alertAt(r)!.x).toBeGreaterThan(1_200);
    });
    it('keeps to the boarding stop while the rider waits there', () => {
      // The route comes back along the same street: a rider at the first stop is not placed on the way back.
      const line = stopsAt([0, 0], [400, 0], [800, 0], [800, 300], [-200, 300], [-200, 8], [200, 8], [600, 8]);
      const fixes: Row[] = Array.from({ length: 60 }, (_, t) => [t, 2 + (t % 3), 3]);
      expect(runC(ride({ line, destination: 7, boarding: 0, fixes })).some(s => s.alert || (s.lastPassed ?? 0) > 0)).toBe(false);
    });
    it('gives the same alert as the road alone on a clean ride, early on a short last leg too', () => {
      const short = stopsAt([0, 0], [400, 0], [800, 0], [900, 0], [1_300, 0]);
      for (const r of [ride({ fixes: drive(30, 1_990, 9, 1, 3) }), ride({ line: short, destination: 3, fixes: drive(30, 895, 9, 1, 3) })])
        expect(alertAt(r)).toEqual(alertAt({ ...r, legs: false }));
    });
    it('waits on a winding last leg by the way left along the road, not in a straight line', () => {
      // 6.4 km by road, 600 m from the stop as the crow flies before it turns away.
      const line: Line = { vertices: [[0, 0], [400, 0], [800, 0], [1_400, 0], [1_400, 2_600], [2_000, 2_600], [2_000, 0]], stops: [0, 1, 2, 6] }; // prettier-ignore
      const fixes = follow([[30, 20], [1_420, 20], [1_420, 2_620], [2_020, 2_620], [2_020, 0]], 10); // prettier-ignore
      const alert = alertAt(ride({ line, destination: 3, fixes }))!;
      expect(alert.x).toBeGreaterThan(1_990); // on the last stretch
      // GPS lost as it turns away: the alert waits as long as a bus needs to come near.
      const upTo = fixes.slice(0, fixes.indexOf(fixes.find(([, x]) => x >= 1_390)!));
      const last = upTo.at(-1)![0];
      const ask = [30, 60, 120, 240].map(k => `silent ${EPOCH + (last + k) * 1000}`);
      expect(runC(ride({ line, destination: 3, fixes: upTo }), ask).map(r => r.alert).slice(-ask.length)).toEqual([undefined, undefined, undefined, 'qualified']); // prettier-ignore
    });
    it('gives none to a rider who comes to the stop by another street, or against the route', () => {
      expect(alertAt(ride({ fixes: follow([[30, 90], [1_600, 90]], 8) }))).toBeUndefined(); // prettier-ignore
      expect(alertAt(ride({ fixes: follow([[1_990, 25], [1_230, 25]], 8) }))).toBeUndefined(); // prettier-ignore
    });
    it('gives none to a bus that drives a bend of the last leg the other way, nearing the stop', () => {
      const line: Line = { vertices: [[0, 0], [400, 0], [800, 0], [1_400, 0], [1_400, 300], [1_800, 300], [1_800, 0]], stops: [0, 1, 2, 6] }; // prettier-ignore
      expect(alertAt(ride({ line, destination: 3, fixes: follow([[1_425, 300], [1_425, 10]], 8) }))).toBeUndefined(); // prettier-ignore
    });
    it('keeps an alert once given, though the next position is off the road', () => {
      const fixes = follow([[30, 25], [1_300, 25], [1_300, 90], [1_500, 90]], 8); // prettier-ignore
      const said = runC(ride({ fixes }));
      const first = said.findIndex(r => r.alert);
      expect(first).toBeGreaterThan(0);
      expect(said.slice(first).every(r => r.alert)).toBe(true);
    });
    it('does not take the way back along the same street, 40 m away, for the last leg', () => {
      const line = stopsAt([0, 0], [400, 0], [800, 0], [1_200, 0], [1_200, 400], [-200, 400], [-200, 40], [200, 40], [600, 40], [1_000, 40]); // prettier-ignore
      const fixes = follow([[30, 0], [90, 0], [100, 180], [390, 180], [400, 36], [780, 36]], 8); // prettier-ignore
      for (const destination of [7, 8, 9]) {
        const said = runC(ride({ line, destination, boarding: 0, fixes }));
        expect(said.some(r => r.alert || r.state === 'missed')).toBe(false);
      }
    });
    it.each([150, 600, 1_300])('alerts though the first position comes %d m past the boarding stop', x => {
      const line = stopsAt(...Array.from({ length: 9 }, (_, k): [number, number] => [k * 400, 0]));
      const alert = alertAt(ride({ line, destination: 7, boarding: 0, fixes: follow([[x, 20], [3_200, 20]], 8) }))!; // prettier-ignore
      expect(alert.x).toBeGreaterThan(2_400);
      expect(alert.x).toBeLessThan(2_760);
    });
    it('is not held back by a GPS spike far back along the road just before GPS is lost', () => {
      const line = stopsAt([0, 0], [400, 0], [800, 0], [20_000, 0]);
      const fixes = follow([[30, 4], [10_000, 4]], 25); // prettier-ignore
      const last = fixes.at(-1)![0];
      const lost = [...fixes, [last + 2, 1_000, 4, 10] as Row];
      const ask = Array.from({ length: 60 }, (_, i) => `silent ${EPOCH + (last + 10 * (i + 1)) * 1000}`);
      const at = runC(ride({ line, destination: 3, fixes: lost }), ask).slice(lost.length).findIndex(r => r.alert); // prettier-ignore
      // The bus needs 400 s for the 10 km left.
      expect(at).toBeGreaterThan(5);
      expect(10 * (at + 1)).toBeLessThan(390);
    });
    it.each([-25, -15, 0, 25])('on a last leg that doubles back 20 m beside itself, alerts on the way back (%d m beside the road)', off => {
      const line: Line = { vertices: [[0, 0], [400, 0], [800, 0], [5_000, 0], [5_000, 20], [2_000, 20], [1_000, 20]], stops: [0, 1, 2, 5, 6] }; // prettier-ignore
      const fixes = follow([[30, off], [5_000, off], [5_000, 20 + off], [1_900, 20 + off]], 12); // prettier-ignore
      const alert = alertAt(ride({ line, destination: 3, fixes }))!;
      expect(alert.y).toBe(20 + off);
      expect(alert.x).toBeGreaterThan(3_000);
      expect(alert.x).toBeLessThan(4_300);
    });
    it('does not take a street driven earlier for the last leg while the road places the bus there', () => {
      // The first leg runs along a street and then turns off; the last one runs along its other side, and fits a straight line better.
      const line: Line = { vertices: [[0, 0], [900, 0], [900, 400], [-200, 400], [-200, 40], [0, 40], [850, 40], [1_300, 40]], stops: [0, 2, 4, 5, 6, 7] }; // prettier-ignore
      const said = runC(ride({ line, fixes: follow([[30, 2], [880, 2]], 8) })); // prettier-ignore
      expect(said.some(s => s.alert || s.state === 'missed')).toBe(false);
    });
  });

  describe('a road shape with a gap', () => {
    /** Five stops, 400 m apart along a road that swings 150 m out between two of them; the shape has a straight line there. */
    const swing = (k: number): [number, number][] => [[k * 400 + 2, 0], [k * 400 + 10, 150], [k * 400 + 390, 150], [k * 400 + 398, 0]]; // prettier-ignore
    const LINE = stopsAt([0, 0], [400, 0], [800, 0], [1_200, 0], [1_600, 0], [2_000, 0]);
    const ride = (gap: number, extra: Partial<Ride> = {}): Ride => ({
      name: `a gap from stop ${gap}`,
      line: LINE,
      destination: 4,
      gaps: true,
      fixes: follow([[30, 4], ...swing(gap), [2_000, 4]], 8),
      ...extra,
    });

    it.each([0, 1, 2, 3])('alerts after the stop before the destination, with the gap from stop %d', gap => {
      const alert = alertAt(ride(gap))!;
      expect(alert.x).toBeGreaterThan(1_200);
      expect(alert.x).toBeLessThan(1_560);
      if (gap === 3) expect(alertAt(ride(gap, { gaps: false }))).toBeUndefined(); // the road alone misses it
    });
    it('counts the stops on the road before and after the gap', () => {
      const r = ride(1);
      const said = runC(r);
      const at = (x: number) => said[r.fixes.findIndex(f => f[1] >= x)]!;
      expect(at(200)).toMatchObject({ lastPassed: 0, remaining: 4 });
      expect(at(600)).toMatchObject({ state: 'uncertain', reason: 'off-route' });
      expect(at(1_000)).toMatchObject({ lastPassed: 2, remaining: 2 });
    });
    it.each([7, 8, 9])(
      'neither ends the ride nor alerts when, after the gap, the road places the bus on a later pass (to stop %d)',
      destination => {
        // East along a street, round a block, and east along its other side, 40 m away: the destination is the first stop there.
        const line = stopsAt([0, 0], [400, 0], [800, 0], [1_200, 0], [1_200, 400], [-200, 400], [-200, 40], [200, 40], [600, 40], [1_000, 40]); // prettier-ignore
        // On the first pass, off the shape as far as 400 m, then with GPS that far to the side.
        const fixes = follow([[30, 0], [90, 0], [100, 180], [390, 180], [400, 36], [780, 36]], 8); // prettier-ignore
        const said = runC({ name: 'later pass', line, destination, boarding: 0, gaps: true, fixes });
        expect(said.some(s => s.state === 'missed')).toBe(false);
        expect(said.some(s => s.alert)).toBe(false);
      },
    );
    it('still alerts when GPS is lost on a long last leg that is a gap', () => {
      const line = stopsAt([0, 0], [400, 0], [800, 0], [10_800, 0]);
      const fixes = follow([[30, 4], [805, 4], [900, 400], [3_000, 400]], 20); // prettier-ignore
      const last = fixes.at(-1)![0];
      const ask = Array.from({ length: 60 }, (_, i) => `silent ${EPOCH + (last + 10 * (i + 1)) * 1000}`);
      const said = runC({ name: 'lost', line, destination: 3, gaps: true, fixes }, ask);
      expect(said.slice(0, fixes.length).some(s => s.alert)).toBe(false);
      const at = said.slice(fixes.length).findIndex(s => s.alert === 'qualified');
      // Before a bus at 20 m/s has driven the 7.8 km left, and not at once.
      expect(at).toBeGreaterThan(5);
      expect(10 * (at + 1)).toBeLessThan(390);
    });
    it('moves to another stop during the ride, across the gap', () => {
      const r = ride(2, { destination: 2 });
      const upTo = r.fixes.filter(([, x]) => x < 500);
      const rest = r.fixes.slice(upTo.length);
      const now = EPOCH + upTo.at(-1)![0] * 1000;
      const line = ([t, x, y]: Row) => `fix ${frame.lon(x)} ${frame.lat(y)} 7 ${EPOCH + t * 1000} ${EPOCH + t * 1000} nan nan`;
      const said = runC({ ...r, fixes: upTo }, [`change 4 ${now}`, ...rest.map(line)]).slice(upTo.length + 1);
      const alert = said.findIndex(s => s.alert);
      expect(rest[alert]![1]).toBeGreaterThan(1_200);
      expect(rest[alert]![1]).toBeLessThan(1_560);
    });
    it('does not alert before the stop before the destination on a short last leg', () => {
      const line = stopsAt([0, 0], [400, 0], [800, 0], [900, 0], [1_300, 0]);
      const alert = alertAt({ name: 'short', line, destination: 3, gaps: true, fixes: drive(30, 895, 9, 1, 3) })!;
      expect(alert.x).toBeGreaterThan(800);
    });
  });
});
