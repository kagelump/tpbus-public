// core/departures: a feed clock ahead of the device is never remembered, so one future stamp cannot hold back the real feeds after it
// (#264; docs/data-failure-scenarios.md, future source clock).
import { describe, expect, it } from 'vitest';
import { emptyDepartureLog, observeDepartures, type DepartureLog } from '../src/core/departures';
import type { Arrival, ArrivalsResult } from '../src/core/types';

const T = Date.UTC(2026, 11, 10, 2, 0, 0);
const row = (routeId: string, etaSeconds: number): Arrival => ({
  key: `p|${routeId}|s`,
  routeId,
  stopId: 's',
  routeName: '1',
  destination: 'd',
  nextStop: null,
  locationId: 'L',
  direction: 0,
  status: 'eta',
  etaSeconds,
});
/** One poll of one city's row: its feed clock `clock`, received at `at`. */
const poll = (routeId: string, etaSeconds: number, clock: number, at: number): ArrivalsResult => ({
  provider: 'p',
  simulated: false,
  arrivals: [row(routeId, etaSeconds)],
  sourceUpdatedAt: clock,
  ...(routeId.startsWith('ntpc:') ? { ntpcSourceUpdatedAt: clock } : {}),
  fetchedAt: at,
});

describe('observeDepartures with a future source clock', () => {
  for (const routeId of ['tpe:1', 'ntpc:1'])
    it(`${routeId}: a future stamp between two real snapshots does not stop the rollover being seen`, () => {
      let log: DepartureLog = emptyDepartureLog();
      const step = (eta: number, clock: number, at: number) => (log = observeDepartures(log, poll(routeId, eta, clock, at), at));
      step(30, T - 5_000, T); // due
      step(30, T + 10 * 60_000, T + 20_000); // stamped 10 min in the future: shown as 時間未知, never remembered
      step(900, T + 35_000, T + 40_000); // the real next snapshot: rolled over
      expect([...log.departed.keys()]).toEqual([`p|${routeId}|s`]);
    });
});
