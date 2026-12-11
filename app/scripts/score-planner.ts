// Scores the journey planner against the fixed Taipei / New Taipei origin–destination set (tests/fixtures/planner-od/od-set.json).
// Builds the full two-city network from the live feeds (or files in --dir), plans every case with headway waits (no live ETAs, so runs
// are repeatable for a given day's data), prices reference rides with the fare engine, and prints a table and a summary. Read-only.
// Never commit its output; record failures and thresholds with the planner quality work.
//   npx vite-node scripts/score-planner.ts
//   npx vite-node scripts/score-planner.ts -- --dir /tmp/feeds --json
// --dir reads tpe-GetStopLocation.gz, tpe-GetStop.gz, tpe-GetRoute.gz, ntpc-GetStop.gz, ntpc-GetRoute.gz and <ns>-GetBusRouteFareList.gz.
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { fareRegistry } from '../src/core/fares/engine';
import { greaterTaipeiScheme } from '../src/core/fares/greater-taipei';
import { buildTransitNetwork } from '../src/core/planner/network';
import { parseFareFeed } from '../src/data/fare-feed';
import { parseNtpcStatic } from '../src/data/ntpc';
import { mergeSources } from '../src/data/static-index';
import { parseStatic } from '../src/data/taipei-parse';
import { passed, scoreCase, type OdSet } from './planner-od';

const HOST = { tpe: 'https://tcgbusfs.blob.core.windows.net/blobbus', ntpc: 'https://tcgbusfs.blob.core.windows.net/ntpcbus' } as const;
const args = process.argv.slice(2);
const dirAt = args.indexOf('--dir');
const DIR = dirAt >= 0 ? args[dirAt + 1] : null;
const JSON_OUT = args.includes('--json');

async function raw(ns: 'tpe' | 'ntpc', name: string): Promise<string> {
  const buf = DIR
    ? readFileSync(`${DIR}/${ns}-${name}.gz`)
    : Buffer.from(await (await fetch(`${HOST[ns]}/${name}.gz`, { headers: { 'user-agent': 'tpbus-planner-score' } })).arrayBuffer());
  return (buf[0] === 0x1f && buf[1] === 0x8b ? gunzipSync(buf) : buf).toString('utf8').replace(/^﻿/, '');
}
const json = async (ns: 'tpe' | 'ntpc', name: string) => JSON.parse(await raw(ns, name));

const set = JSON.parse(readFileSync(new URL('../tests/fixtures/planner-od/od-set.json', import.meta.url), 'utf8')) as OdSet;
const [loc, stop, route, nRoute, nStop, tFare, nFare] = await Promise.all([
  json('tpe', 'GetStopLocation'),
  json('tpe', 'GetStop'),
  json('tpe', 'GetRoute'),
  json('ntpc', 'GetRoute'),
  json('ntpc', 'GetStop'),
  raw('tpe', 'GetBusRouteFareList'),
  raw('ntpc', 'GetBusRouteFareList'),
]);
const t = performance.now();
const index = mergeSources(parseStatic(loc, stop, route), parseNtpcStatic(nRoute.BusInfo, nStop.BusInfo));
const net = buildTransitNetwork(index);
const buildMs = performance.now() - t;
const fares = fareRegistry([
  greaterTaipeiScheme({ feeds: [parseFareFeed(tFare, 'tpe'), parseFareFeed(nFare, 'ntpc')], notes: id => index.routes[id]?.fareNotes }),
]);

const results = set.cases.map(c => scoreCase(net, c, { fares, routeName: id => index.routes[id]?.name }));
const scored = results.filter(r => !r.skipped);
const ms = scored.map(r => r.ms).sort((a, b) => a - b);
const pct = (q: number) => (ms.length ? ms[Math.min(ms.length - 1, Math.floor(q * ms.length))]! : 0);
const summary = {
  data: route.EssentialInfo?.UpdateTime,
  stops: net.ids.length,
  patterns: net.patterns.length,
  networkBuildMs: Math.round(buildMs),
  cases: results.length,
  scored: scored.length,
  passed: scored.filter(passed).length,
  skipped: results.length - scored.length,
  checks: scored.reduce((n, r) => n + r.checks.length, 0),
  checksFailed: scored.reduce((n, r) => n + r.checks.filter(c => !c.ok && !c.soft).length, 0),
  referenceRouteOffered: `${scored.filter(r => r.checks.some(c => c.check === 'referenceRoute' && c.ok)).length}/${scored.filter(r => r.checks.some(c => c.check === 'referenceRoute')).length}`,
  planMsP50: Math.round(pct(0.5)),
  planMsP95: Math.round(pct(0.95)),
  manualCases: set.manual.length,
};
if (JSON_OUT) console.log(JSON.stringify({ summary, results }, null, 2));
else {
  for (const r of results) {
    const mark = r.skipped ? 'SKIP' : passed(r) ? 'PASS' : 'FAIL';
    console.log(`${mark}  ${r.id}${r.skipped ? `  (${r.skipped})` : `  ${Math.round(r.ms)} ms, ${r.options} options`}`);
    if (r.best) console.log(`        best: ${r.best.transfers} changes, ${r.best.minutes} min, ${r.best.routes}`);
    for (const c of r.checks) console.log(`        ${c.ok ? '✓' : c.soft ? '·' : '✗'} ${c.check}${c.detail ? `: ${c.detail}` : ''}`);
  }
  console.log('\n', summary);
}
