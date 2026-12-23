// Loads what the planner scorers need from the cities' static feeds: the two-city static index, the planner network built from it,
// and the fare registry. Shared by score-planner.ts (fixed origin–destination checks) and score-planner-replay.ts (observed buses).
// Reads the live feeds, or files named <ns>-<Feed>.gz from a directory (dir).
import { existsSync, readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { fareRegistry, type FareRegistry } from '../src/core/fares/engine';
import { greaterTaipeiScheme } from '../src/core/fares/greater-taipei';
import { buildTransitNetwork, type TransitNetwork } from '../src/core/planner/network';
import type { CityDays } from '../src/core/planner/departures';
import { applyOperatorPlan, parseCityDay, taipeiServiceDay, type ServiceDay } from '../src/core/timetable';
import { parseMetroNetwork, type MetroNetwork } from '../src/core/metro';
import type { StaticIndex } from '../src/core/types';
import { parseFareFeed } from '../src/data/fare-feed';
import { parseNtpcStatic } from '../src/data/ntpc';
import { mergeSources } from '../src/data/static-index';
import { parseStatic } from '../src/data/taipei-parse';

const HOST = { tpe: 'https://tcgbusfs.blob.core.windows.net/blobbus', ntpc: 'https://tcgbusfs.blob.core.windows.net/ntpcbus' } as const;

export interface PlannerFeeds {
  index: StaticIndex;
  net: TransitNetwork;
  fares: FareRegistry;
  /** The Taipei route feed's UpdateTime. */
  dataTime: string | undefined;
  networkBuildMs: number;
  /** The MRT network the app ships (public/geo/metro.json), planned with the buses; null with `metro: false` or no file. */
  metro: MetroNetwork | null;
}

const METRO_FILE = new URL('../public/geo/metro.json', import.meta.url);

/** The departures listed for the service day of `at` (an ISO time), from the timetable feeds in `dir` (<ns>-<Feed>.gz). */
export function readDepartures(dir: string, at: string): { day: ServiceDay; days: CityDays } {
  const day = taipeiServiceDay(Date.parse(at));
  const json = (file: string) =>
    JSON.parse(
      gunzipSync(readFileSync(`${dir}/${file}.gz`))
        .toString('utf8')
        .replace(/^\uFEFF/, ''),
    );
  const rows = (file: string) => json(file).BusInfo;
  // Taipei's operators' plan names the days it is for, so one of another week changes nothing.
  const plan = existsSync(`${dir}/tpe-GetSpecTimeTable.gz`) ? json('tpe-GetSpecTimeTable') : null;
  const city = (ns: 'tpe' | 'ntpc') => parseCityDay(rows(`${ns}-GetTimeTable`), rows(`${ns}-GetSemiTimeTable`), day);
  return { day, days: { tpe: applyOperatorPlan(city('tpe'), plan, day), ntpc: city('ntpc') } };
}

export async function loadPlannerFeeds(dir: string | null, opts: { metro?: boolean } = {}): Promise<PlannerFeeds> {
  const raw = async (ns: 'tpe' | 'ntpc', name: string): Promise<string> => {
    const buf = dir
      ? readFileSync(`${dir}/${ns}-${name}.gz`)
      : Buffer.from(await (await fetch(`${HOST[ns]}/${name}.gz`, { headers: { 'user-agent': 'tpbus-planner-score' } })).arrayBuffer());
    return (buf[0] === 0x1f && buf[1] === 0x8b ? gunzipSync(buf) : buf).toString('utf8').replace(/^﻿/, '');
  };
  const json = async (ns: 'tpe' | 'ntpc', name: string) => JSON.parse(await raw(ns, name));
  const [loc, stop, route, nRoute, nStop, tFare, nFare] = await Promise.all([
    json('tpe', 'GetStopLocation'),
    json('tpe', 'GetStop'),
    json('tpe', 'GetRoute'),
    json('ntpc', 'GetRoute'),
    json('ntpc', 'GetStop'),
    raw('tpe', 'GetBusRouteFareList'),
    raw('ntpc', 'GetBusRouteFareList'),
  ]);
  const metro = opts.metro !== false && existsSync(METRO_FILE) ? parseMetroNetwork(JSON.parse(readFileSync(METRO_FILE, 'utf8'))) : null;
  const t = performance.now();
  const index = mergeSources(parseStatic(loc, stop, route), parseNtpcStatic(nRoute.BusInfo, nStop.BusInfo));
  const net = buildTransitNetwork(index, metro);
  const networkBuildMs = performance.now() - t;
  const fares = fareRegistry([
    greaterTaipeiScheme({ feeds: [parseFareFeed(tFare, 'tpe'), parseFareFeed(nFare, 'ntpc')], notes: id => index.routes[id]?.fareNotes }),
  ]);
  return { index, net, fares, dataTime: route.EssentialInfo?.UpdateTime, networkBuildMs, metro };
}
