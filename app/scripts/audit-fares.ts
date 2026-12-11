// Fare data audit: how well the cities' fare feeds price rides with the fare engine (core/fares), and where they disagree
// with the routes' own fare notes. Read-only; one GET per file. A summary on stdout (JSON with --json). Never commit its output; record
// the numbers that matter on the issue.
//   npx vite-node scripts/audit-fares.ts                  # downloads the six files it needs from the bus-data blob host
//   npx vite-node scripts/audit-fares.ts -- --dir /tmp/f  # or reads <ns>-GetBusRouteFareList.gz, <ns>-GetRoute.gz, <ns>-GetStop.gz
//
// For each route direction it prices the longest ride (first stop to last) for an adult paying by card, and counts statuses and
// reasons. Stop sequences come from GetStop (goBack, seqNo), close to what the app indexes.
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { greaterTaipeiScheme, parseFareNote } from '../src/core/fares/greater-taipei';
import { DEFAULT_RIDER } from '../src/core/fares/types';
import { parseFareFeed } from '../src/data/fare-feed';

type Ns = 'tpe' | 'ntpc';
const HOST: Record<Ns, string> = {
  tpe: 'https://tcgbusfs.blob.core.windows.net/blobbus',
  ntpc: 'https://tcgbusfs.blob.core.windows.net/ntpcbus',
};
const args = process.argv.slice(2);
const dirAt = args.indexOf('--dir');
const DIR = dirAt >= 0 ? args[dirAt + 1] : null;
const JSON_OUT = args.includes('--json');

async function file(ns: Ns, name: string): Promise<string> {
  const buf = DIR
    ? readFileSync(`${DIR}/${ns}-${name}.gz`)
    : Buffer.from(await (await fetch(`${HOST[ns]}/${name}.gz`, { headers: { 'user-agent': 'tpbus-fare-audit' } })).arrayBuffer());
  return (buf[0] === 0x1f && buf[1] === 0x8b ? gunzipSync(buf) : buf).toString('utf8').replace(/^﻿/, '');
}

interface RawRoute {
  Id: number;
  pathAttributeId?: number;
  nameZh: string;
  ticketPriceDescriptionZh?: string;
}
interface RawStop {
  Id: number;
  routeId: number;
  goBack: string | number;
  seqNo: number;
}

const count = (m: Record<string, number>, k: string) => (m[k] = (m[k] ?? 0) + 1);
const report: Record<string, unknown> = {};
for (const ns of ['tpe', 'ntpc'] as const) {
  const feed = parseFareFeed(await file(ns, 'GetBusRouteFareList'), ns);
  const routes = (JSON.parse(await file(ns, 'GetRoute')) as { BusInfo: RawRoute[] }).BusInfo;
  const stops = (JSON.parse(await file(ns, 'GetStop')) as { BusInfo: RawStop[] }).BusInfo;
  const notes = new Map<string, string[]>();
  const names = new Map<string, string>();
  for (const r of routes) {
    const id = `${ns}:R${r.Id}`;
    names.set(id, r.nameZh);
    const n = r.ticketPriceDescriptionZh?.trim();
    const list = notes.get(id) ?? (notes.set(id, []).get(id) as string[]);
    if (n && !list.includes(n)) list.push(n);
  }
  const seqs = new Map<string, RawStop[]>();
  for (const s of stops) {
    const k = `${ns}:R${s.routeId}:${String(s.goBack) === '1' ? 1 : 0}`;
    (seqs.get(k) ?? (seqs.set(k, []).get(k) as RawStop[])).push(s);
  }
  const scheme = greaterTaipeiScheme({ feeds: [feed], notes: id => notes.get(id) });

  const status: Record<string, number> = {},
    reasons: Record<string, number> = {},
    noteKinds: Record<string, number> = {};
  const examples: Record<string, string[]> = {};
  for (const [, list] of notes)
    for (const n of list.length ? list : ['(none)']) count(noteKinds, n === '(none)' ? n : parseFareNote(n).kind);
  for (const [k, seq] of seqs) {
    seq.sort((a, b) => a.seqNo - b.seqNo);
    const [rid, dir] = [k.slice(0, k.lastIndexOf(':')), Number(k.slice(-1)) as 0 | 1];
    const f = scheme.legFare(
      {
        mode: 'bus',
        authority: ns,
        routeId: rid,
        direction: dir,
        stopIds: seq.map(s => `${ns}:S${s.Id}`),
        boarding: 0,
        alighting: seq.length - 1,
        boardAt: 0,
        alightAt: 0,
      },
      DEFAULT_RIDER,
    );
    count(status, f.status);
    for (const r of f.reasons) {
      count(reasons, r);
      const ex = (examples[r] ??= []);
      if (ex.length < 6) ex.push(`${names.get(rid) ?? rid}${dir ? ' (返)' : ''} ${(notes.get(rid) ?? []).join('/')}`);
    }
  }
  report[ns] = {
    feedUpdatedAt: feed.source.updatedAt,
    fareRoutes: Object.keys(feed.routes).length,
    getRouteRoutes: notes.size,
    routesWithoutFareRecord: [...notes.keys()].filter(id => !feed.routes[id]).length,
    fareRecordsWithoutRoute: Object.keys(feed.routes).filter(id => !notes.has(id)).length,
    noteKinds,
    fullLengthRideStatus: status,
    reasons,
    examples,
  };
}
if (JSON_OUT) console.log(JSON.stringify(report, null, 2));
else
  for (const [ns, r] of Object.entries(report)) {
    console.log(`\n== ${ns}`);
    for (const [k, v] of Object.entries(r as Record<string, unknown>))
      console.log(`${k}: ${typeof v === 'object' ? JSON.stringify(v, null, 1) : v}`);
  }
