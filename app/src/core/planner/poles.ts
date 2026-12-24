// A trip end chosen as a stop is the stop by name, not one pole: every pole of that name close by is it, whichever side of the road its
// buses stop on. A trip to it ends where the bus stops, and one from it starts at the pole of the bus. Pure.
import { distM } from '../geo';
import { MAX_DIAMETER_M } from '../group';
import type { Id, StaticIndex } from '../types';
import { stationEnd, type LatLon, type PlanEnd } from './router';

/** One pole of a stop: its location id and where it stands. */
export interface Pole extends LatLon {
  id: Id;
}

/** A bracket that says which part of a terminal (第8月台, 下客站): a trip end is the terminal. */
const PART = /\s*[(（][^()（）]*(?:月台|[上下]客)[^()（）]*[)）]$/;
/** A stop's name without the part of a terminal it is. */
export const stopWithoutPart = (name: string): string => name.replace(PART, '');
/** What makes two names one: the feeds write a name with half and full width brackets, and with or without spaces. */
export const stopNameKey = (name: string): string => stopWithoutPart(name).normalize('NFKC').replace(/\s+/g, '');

type EndShape = NonNullable<Parameters<typeof stationEnd>[0]> & Partial<LatLon> & { locationId?: Id };

/** Poles found, by catalog (never changed in place) and end: a scan of every stop, asked again on each update of the sheet. */
const found = new WeakMap<object, Map<string, readonly Pole[]>>();

/** The poles of the stop a trip end is; none for any other end. An id the index no longer has (an old recent) goes by its name. */
export function stopPoles(index: Pick<StaticIndex, 'locations'>, e: EndShape | null | undefined): readonly Pole[] {
  if (e?.kind !== 'stop' || e.lat === undefined || e.lon === undefined) return [];
  let byEnd = found.get(index.locations);
  if (!byEnd) found.set(index.locations, (byEnd = new Map()));
  const key = [e.locationId, e.name, e.lat, e.lon].join('|');
  let poles = byEnd.get(key);
  if (!poles) byEnd.set(key, (poles = findPoles(index, { ...e, lat: e.lat, lon: e.lon })));
  return poles;
}

function findPoles(index: Pick<StaticIndex, 'locations'>, e: EndShape & LatLon): Pole[] {
  const own = index.locations[(e.locationId ?? '').replace(/^place:/, '')];
  const keys = new Set([own?.name ?? e.name ?? ''].filter(Boolean).map(stopNameKey));
  if (!keys.size) return [];
  const out: Pole[] = [];
  for (const l of Object.values(index.locations)) {
    if (!l || Math.abs(l.lat - e.lat) > 0.003 || distM(l.lat, l.lon, e.lat, e.lon) > MAX_DIAMETER_M) continue;
    if (keys.has(stopNameKey(l.name)) || (!own && l.nameEn && keys.has(stopNameKey(l.nameEn))))
      out.push({ id: l.id, lat: l.lat, lon: l.lon });
  }
  return out;
}

/** What a trip end says about being a station or a stop, for the router and the started trip. */
export function tripEnd(index: Pick<StaticIndex, 'locations'>, e: EndShape | null | undefined): Omit<PlanEnd, keyof LatLon> {
  const poles = stopPoles(index, e);
  return { ...stationEnd(e), ...(poles.length ? { poles } : {}) };
}
