import { test } from 'node:test';
import assert from 'node:assert/strict';
import { busPlan, busAt, busRow, pathPoint, shiftRows, taipeiTime } from './ride-feed.mjs';
import { summarizePhase, medianOfRuns, profileHotspots } from './ride-metrics.mjs';

test('Taipei feed time is UTC+8 wall time', () => {
  assert.equal(taipeiTime(Date.parse('2026-11-25T02:30:05Z')), '2026-11-25 10:30:05');
});

test('the planned bus speeds up, cruises, stops at each stop and dwells there', () => {
  const plan = busPlan({ startS: 0, endS: 1000, stops: [400], cruise: 10, accel: 1, dwellMs: 20_000 });
  assert.equal(plan.legs.length, 2);
  assert.deepEqual(busAt(plan, 0), { s: 0, v: 0, dwelling: false });
  assert.equal(busAt(plan, 5_000).v, 5); // still speeding up
  const cruising = busAt(plan, 20_000);
  assert.equal(cruising.v, 10);
  assert.equal(cruising.s, 50 + 10 * 10); // 50 m to reach 10 m/s in 10 s, then 10 s at 10 m/s
  const arrive = plan.legs[1].t0 - 20_000; // the first leg's moving time
  assert.ok(Math.abs(busAt(plan, arrive - 1).s - 400) < 0.1);
  const dwelling = busAt(plan, arrive + 10_000);
  assert.deepEqual(dwelling, { s: 400, v: 0, dwelling: true });
  assert.equal(busAt(plan, 1e9).s, 1000); // parked at the end
});

test('a leg too short to reach cruise peaks below it', () => {
  const plan = busPlan({ startS: 0, endS: 16, cruise: 10, accel: 1 });
  assert.equal(plan.legs[0].peak, 4);
  assert.equal(busAt(plan, 4_000).s, 8); // halfway at the peak
});

test('a bus with nowhere to go stands where it starts', () => {
  const plan = busPlan({ startS: 500, endS: 500 });
  assert.deepEqual(busAt(plan, 10_000), { s: 500, v: 0, dwelling: true });
});

test('points along a path carry the heading of their segment', () => {
  const path = { lon: [121.5, 121.5, 121.51], lat: [25.0, 25.001, 25.001], cum: [0, 111.3, 212.2] };
  const north = pathPoint(path, 50);
  assert.equal(north.heading, 0);
  assert.ok(Math.abs(north.lat - (25 + 0.001 * (50 / 111.3))) < 1e-9);
  assert.equal(Math.round(pathPoint(path, 150).heading), 90);
  assert.deepEqual(pathPoint(path, 1e6), { ...pathPoint(path, 212.2) }); // clamped to the end
});

test('the followed bus reports the last fix boundary before the lag, as the feed would', () => {
  const path = { lon: [121.5, 121.5], lat: [25.0, 25.01], cum: [0, 1113] };
  const plan = busPlan({ startS: 0, endS: 1113, cruise: 10, accel: 1 });
  const startMs = Date.parse('2026-11-25T02:30:00Z');
  const row = busRow({ path, plan, startMs, nowMs: startMs + 25_000, busId: 'B', branchId: 123, goBack: 1 });
  assert.equal(row.DataTime, '2026-11-25 10:30:20'); // 25 s minus 3 s lag, down to the 10 s boundary
  assert.equal(row.RouteID, '123');
  assert.equal(row.GoBack, '1');
  assert.equal(Number(row.Latitude).toFixed(6), (25 + (0.01 * (50 + 100)) / 1113).toFixed(6)); // 20 s in: 50 m + 10 s at 10 m/s
  assert.equal(row.Speed, '36');
});

test('recorded rows move to the pinned clock keeping their age', () => {
  const rec = Date.parse('2026-11-20T00:00:30Z');
  const [r] = shiftRows([{ BusID: 'x', DataTime: '2026-11-20 08:00:10' }], rec, Date.parse('2026-11-25T02:30:00Z'));
  assert.equal(r.DataTime, '2026-11-25 10:29:40');
});

test('phase summaries are per second of wall time', () => {
  const s = summarizePhase([
    { ms: 1000, taskMs: 100, scriptMs: 60, layoutMs: 5, renders: 30, frames: [16, 17, 50], longTasks: 1 },
    { ms: 1000, taskMs: 50, scriptMs: 20, layoutMs: 1, renders: 10, frames: [16, 16], longTasks: 0 },
  ]);
  assert.equal(s.seconds, 2);
  assert.equal(s.busyMsPerS, 75);
  assert.equal(s.rendersPerS, 20);
  assert.equal(s.frameMaxMs, 50);
  assert.equal(s.overBudgetPercent, 20);
  assert.equal(s.longTasks, 1);
  assert.equal(summarizePhase([]), null);
  assert.deepEqual(medianOfRuns([{ a: 1 }, { a: 3 }, { a: 2 }, null]), { a: 2, runs: 3 });
});

test('profile hotspots split self and inclusive time and leave idle out', () => {
  const cf = (functionName, lineNumber) => ({ functionName, url: 'http://x/assets/index-abc.js', lineNumber, columnNumber: 0 });
  const profile = {
    nodes: [
      { id: 1, callFrame: cf('(root)', -1), children: [2, 4] },
      { id: 2, callFrame: cf('frame', 10), children: [3] },
      { id: 3, callFrame: cf('predict', 20), children: [] },
      { id: 4, callFrame: { functionName: '(idle)', url: '', lineNumber: -1, columnNumber: -1 }, children: [] },
    ],
    samples: [2, 3, 3, 4, 4],
    timeDeltas: [0, 1000, 2000, 2000, 5000, 0],
  };
  const h = profileHotspots(profile);
  assert.equal(h.busyMs, 5); // frame 1 ms + predict 2 + 2 ms
  assert.deepEqual(
    h.functions.map(f => [f.name, f.ms]),
    [
      ['predict', 4],
      ['frame', 1],
    ],
  );
  assert.equal(h.inclusive.find(f => f.name.startsWith('frame')).ms, 5);
});
