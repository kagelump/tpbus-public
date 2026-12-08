// The Active Journey's Start → alert scenario as a recorded session (step 5.4; docs/architecture/active-journey.md, "Simulation"): one
// synthetic stretch of road in Taipei with two routes that both run from the boarding stop to the get-off stop, their ETAs at two times,
// and the rider's device track riding the first route past the get-off stop. The kernel scenario (tests/kernel-journey.test.ts) replays
// it headless, and `?replay=journey&ridesim` (dev and test builds) plays it in the page, where the `journey-replay` flow runs it.
//
// Everything here is made up: the stops, routes and times are not Taipei's, so the session can be committed and shared.
import { Frame } from '../core/geometry/frame';
import { encodePattern, type EncodedPattern } from '../core/geometry/roadshapes';
import { sessionStart, type SessionEntry, type SessionFix, type TpSession } from './session';

/** `?replay=journey`: the name the page knows this session by (src/app/dev-data.ts). */
export const JOURNEY_SESSION = 'journey';

const RECORDED_AT = '2026-11-16T08:00:00+08:00';
/** Six stops on a straight east-west road, about 200 m apart. */
const ROAD = { lon: 121.528, lat: 25.037, step: 0.002 };
const STOP_NAMES: readonly (readonly [string, string])[] = [
  ['模擬西站', 'Sim West'],
  ['模擬上車站', 'Sim Boarding'],
  ['模擬中站', 'Sim Middle'],
  ['模擬前站', 'Sim Before'],
  ['模擬下車站', 'Sim Get Off'],
  ['模擬東站', 'Sim East'],
];
const locationNumber = (i: number) => 9100 + i;
/** Route 1 starts at the boarding stop; route 2 one stop before it, so their occurrences of the same stops differ. */
const ROUTES = [
  { id: 9001, zh: '模擬1', en: 'Sim 1', stops: [1, 2, 3, 4, 5] },
  { id: 9002, zh: '模擬2', en: 'Sim 2', stops: [0, 1, 2, 3, 4, 5] },
] as const;
const stopNumber = (route: number, seq: number) => route * 100 + seq;

/** What the scenario's scripts read: the stops and routes by the app's ids, and when the ride starts. */
export const JOURNEY_SCENARIO = {
  recordedAt: RECORDED_AT,
  /** The boarding and get-off stops (stop location ids). */
  boarding: `tpe:L${locationNumber(1)}`,
  alighting: `tpe:L${locationNumber(4)}`,
  /** Both routes, in the order they serve the boarding stop (route 1's bus comes first). */
  routes: ROUTES.map(r => `tpe:R${r.id}`),
  /** The route the rider takes. */
  ride: `tpe:R${ROUTES[0].id}`,
  /** The device track: the rider's first fix on the bus, ms after the start, and the gap between fixes. */
  rideStartT: 150_000,
  fixEveryMs: 3_000,
  /** The later ETA download, ms after the start. */
  laterEtaT: 120_000,
} as const;

const position = (i: number): [number, number] => [ROAD.lon + ROAD.step * i, ROAD.lat];
const header = (time: string) => ({ Location: { name: '臺北市', CenterName: 'simulated' }, UpdateTime: time, CoordinateSystem: 'WGS84' });
/** Taipei's feed clock: local time, `YYYY/MM/DD HH:mm:ss`. */
const taipeiTime = (ms: number) => new Date(ms + 8 * 3600_000).toISOString().slice(0, 19).replace(/-/g, '/').replace('T', ' ');

/** The routes' road shapes, as geo/route-shapes.json keys them (`routeId:direction`, hashed by its stop locations): one vertex per stop. */
export function journeyScenarioPatterns(): Record<string, EncodedPattern> {
  return Object.fromEntries(
    ROUTES.map(r => [
      `tpe:R${r.id}:0`,
      encodePattern(
        r.stops.map(position),
        r.stops.map((_, i) => i),
        r.stops.map(i => `tpe:L${locationNumber(i)}`),
        // Every stop-to-stop pair is a matched road (the quality the reminder asks of a pattern).
        [r.stops.length - 1, r.stops.length - 1],
      ),
    ]),
  );
}

/** The session: Taipei's static tables for the two routes, two ETA downloads, no buses or stop events, and the rider's ride. */
export function journeySession(): TpSession {
  const start = sessionStart({ recordedAt: RECORDED_AT });
  const time = taipeiTime(start - 60_000);
  const loc = {
    EssentialInfo: header(time),
    BusInfo: STOP_NAMES.map(([zh], i) => {
      const [lon, lat] = position(i);
      return { id: locationNumber(i), name: zh, address: `${zh}(向東)`, lon: String(lon), lat: String(lat), bearing: 'E' };
    }),
  };
  const stop = {
    EssentialInfo: header(time),
    BusInfo: ROUTES.flatMap(r =>
      r.stops.map((i, seq) => {
        const [lon, lat] = position(i);
        return {
          Id: stopNumber(r.id, seq),
          routeId: r.id,
          nameZh: STOP_NAMES[i]![0],
          nameEn: STOP_NAMES[i]![1],
          seqNo: seq,
          goBack: '0',
          stopLocationId: locationNumber(i),
          longitude: String(lon),
          latitude: String(lat),
          address: `${STOP_NAMES[i]![0]}(向東)`,
        };
      }),
    ),
  };
  const route = {
    EssentialInfo: header(time),
    BusInfo: ROUTES.map(r => ({
      Id: r.id,
      providerName: '模擬客運',
      nameZh: r.zh,
      nameEn: r.en,
      departureZh: STOP_NAMES[r.stops[0]]![0],
      departureEn: STOP_NAMES[r.stops[0]]![1],
      destinationZh: STOP_NAMES[r.stops.at(-1)!]![0],
      destinationEn: STOP_NAMES[r.stops.at(-1)!]![1],
    })),
  };
  /** Each route's bus reaches the boarding stop `first` seconds after `t`, and each later stop 30 s after the one before. */
  const eta = (t: number, first: readonly [number, number]) => ({
    EssentialInfo: header(taipeiTime(start + t - 5_000)),
    BusInfo: ROUTES.flatMap((r, ri) => {
      const boardingSeq = r.stops.indexOf(1);
      return r.stops.map((_, seq) => ({
        RouteID: r.id,
        StopID: stopNumber(r.id, seq),
        // Stops before the boarding stop: the bus has passed them (-3, not in service there now).
        EstimateTime: String(seq < boardingSeq ? -3 : first[ri]! + 30 * (seq - boardingSeq)),
        GoBack: '0',
      }));
    }),
  });
  const entry = (t: number, feed: SessionEntry['feed'], body: unknown): SessionEntry => ({
    t,
    city: 'tpe',
    feed,
    receivedAt: start + t,
    body,
  });
  const empty = { EssentialInfo: { UpdateTime: '' }, BusInfo: [] };
  const { rideStartT, fixEveryMs, laterEtaT } = JOURNEY_SCENARIO;
  // The rider on route 1's bus at 8 m/s from 20 m past the boarding stop to past the get-off stop, a fix every 3 s.
  const frame = new Frame(ROAD.lat, position(1)[0]);
  const device: SessionFix[] = [];
  for (let k = 0, along = 20; along <= 700; k++, along += 8 * (fixEveryMs / 1000))
    device.push({
      t: rideStartT + k * fixEveryMs,
      fix: { lon: frame.lon(along), lat: ROAD.lat, accuracyM: 8, speedMps: 8, headingDegrees: 90 },
    });
  return {
    format: 'tpsession/1',
    recordedAt: RECORDED_AT,
    source: 'sim/journey-scenario.ts',
    feeds: [
      entry(0, 'static', { loc, stop, route }),
      entry(0, 'eta', eta(0, [240, 420])),
      entry(0, 'gps', empty),
      entry(0, 'events', empty),
      entry(laterEtaT, 'eta', eta(laterEtaT, [60, 300])),
    ],
    device,
  };
}
