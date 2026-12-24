// What the app leaves out in a city: the metros its data lacks (Kaohsiung's MRT and light rail, Taichung's MRT), and place search, which
// covers Taipei and New Taipei only. The plan sheet and search say so there, where a rider would else take the answer for all there is. A
// city's entry goes when its metro is added. Pure.
import { distM } from './geo';
import type { StopLocation } from './types';

/** Cities with a metro that the app's data lacks. */
export type MetroGap = 'khh' | 'txg';
const METRO_GAPS: ReadonlySet<string> = new Set<MetroGap>(['khh', 'txg']);
/** The cities whose metro the planner has (features/plan: data metro.json). */
const METRO_CITIES: ReadonlySet<string> = new Set(['tpe', 'ntpc', 'tao']);
/** The cities whose places and addresses can be searched. */
const PLACE_CITIES: ReadonlySet<string> = new Set(['tpe', 'ntpc']);
/** Coaches' own stops: they are in every county, so they name none. */
const COACH_SOURCES: ReadonlySet<string> = new Set(['kl', 'thb']);
/** A stop farther away than this says nothing about which city a place is in. */
const CITY_STOP_M = 3000;

type LatLon = { lat: number; lon: number };

type Locations = Readonly<Record<string, Pick<StopLocation, 'id' | 'lat' | 'lon'>>>;
/** The city bus stops of an index, kept while it is: every map move asks, over tens of thousands of stops. */
const cityStops = new WeakMap<Locations, { lat: Float64Array; lon: Float64Array; city: string[] }>();
function stopsOf(locations: Locations) {
  const had = cityStops.get(locations);
  if (had) return had;
  const lat: number[] = [];
  const lon: number[] = [];
  const city: string[] = [];
  for (const id in locations) {
    const source = id.slice(0, id.indexOf(':'));
    if (COACH_SOURCES.has(source)) continue;
    lat.push(locations[id]!.lat);
    lon.push(locations[id]!.lon);
    city.push(source);
  }
  const stops = { lat: Float64Array.from(lat), lon: Float64Array.from(lon), city };
  cityStops.set(locations, stops);
  return stops;
}

/** The city of a place, by the source of the nearest city bus stop loaded; null with none near. */
export function cityAt(locations: Locations, at: LatLon): string | null {
  const { lat, lon, city } = stopsOf(locations);
  const dLat = CITY_STOP_M / 110_000;
  const dLon = dLat / Math.cos((at.lat * Math.PI) / 180);
  let best = CITY_STOP_M;
  let found: string | null = null;
  for (let i = 0; i < lat.length; i++) {
    if (Math.abs(lat[i]! - at.lat) > dLat || Math.abs(lon[i]! - at.lon) > dLon) continue;
    const m = distM(at.lat, at.lon, lat[i]!, lon[i]!);
    if (m < best) [best, found] = [m, city[i]!];
  }
  return found;
}

/** Whether places and addresses cannot be searched in a city; false where the city is not known. */
export const noPlacesIn = (city: string | null): boolean => city !== null && !PLACE_CITIES.has(city);

/** What a plan between two places leaves out. */
export interface PlanGaps {
  /** A metro at the start or the end that the app lacks. */
  metro: MetroGap | null;
  /** Neither end is in a city whose metro the app has: only buses were looked at. */
  busOnly: boolean;
}
export function planGaps(from: string | null, to: string | null): PlanGaps {
  const lacks = (c: string | null): c is MetroGap => c !== null && METRO_GAPS.has(c);
  const none = (c: string | null) => c !== null && !METRO_CITIES.has(c);
  return { metro: lacks(from) ? from : lacks(to) ? to : null, busOnly: none(from) && none(to) };
}
