// Nearby physical boarding locations (issue #6). Pure, local ranking only:
// the caller keeps the coarse origin in memory for the open nearby sheet, never stores or sends it.
import { distM, bearingDeg } from './geo';
import { headingDeg } from './user-fix';
import { nextStopLabel } from './label';
import type { Direction, Id, Place, StaticIndex, StopLocation } from './types';
import { type Lang, nameFor, routeNameText, DEFAULT_LANG } from './i18n';

/** A useful first screenful within a few minutes' walk, but not a claim that nothing exists farther away. */
export const NEARBY_RADIUS_M = 800;
/** Expanding is a local re-rank of the same in-memory origin; it never asks for location again. */
export const NEARBY_MAX_RADIUS_M = 3200;
export const NEARBY_LIMIT = 12;
/** Past this distance, say the index is far away rather than claiming the user is outside a jurisdiction. */
export const NEARBY_OUTSIDE_M = 5000;

export interface LatLon {
  lat: number;
  lon: number;
}
export interface NearbyService {
  routeId: Id;
  routeName: string;
  routeNameEn?: string;
  destination: string;
  destinationEn?: string;
  direction: Direction;
}
export interface NearbyStop {
  /** The exact physical boarding side, never its place/name. */
  locationId: Id;
  placeId: Id;
  /** Localised display name, with the Chinese source name when English is unavailable. */
  name: string;
  nameZh: string;
  nameEn: string | null;
  address: string;
  bearing: string;
  lat: number;
  lon: number;
  /** Great-circle/straight-line metres, not a walking route. */
  distanceM: number;
  direction: string | null;
  directionShort: string | null;
  directionEn: string | null;
  directionShortEn: string | null;
  /** A few exact route+direction examples to show what can be boarded here. */
  services: NearbyService[];
}
export type NearbyStatus = 'ok' | 'none' | 'outside' | 'invalid-origin';
export interface NearbyResult {
  status: NearbyStatus;
  radiusM: number;
  limit: number;
  items: NearbyStop[];
  /** Distance to the nearest indexed location within the requested radius, if any. */
  nearestM: number | null;
  /** Distance to the nearest indexed location anywhere (used for honest out-of-area wording). */
  nearestIndexedM: number | null;
}

export const isValidCoordinate = (lat: unknown, lon: unknown): lat is number =>
  typeof lat === 'number' &&
  typeof lon === 'number' &&
  Number.isFinite(lat) &&
  Number.isFinite(lon) &&
  lat >= -90 &&
  lat <= 90 &&
  lon >= -180 &&
  lon <= 180;

const context = (
  index: StaticIndex,
  location: StopLocation,
  lang: Lang,
): Pick<NearbyStop, 'direction' | 'directionShort' | 'directionEn' | 'directionShortEn' | 'services'> => {
  const label = nextStopLabel(index, location.id);
  const services: NearbyService[] = [],
    seen = new Set<string>();
  for (const v of index.visitsByLocation[location.id] ?? []) {
    const route = index.routes[v.routeId];
    if (!route) continue;
    const key = `${v.routeId}:${v.direction}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const destination = v.direction === 0 ? route.destination : route.departure;
    const destinationEn = v.direction === 0 ? route.destinationEn : route.departureEn;
    services.push({
      routeId: v.routeId,
      routeName: routeNameText(lang, route.name, route.nameEn),
      routeNameEn: route.nameEn,
      destination: nameFor(lang, destination, destinationEn),
      destinationEn,
      direction: v.direction,
    });
    if (services.length >= 3) break;
  }
  const bearing = location.bearing || null;
  const english = lang === 'en';
  return {
    direction: (english ? (label.nextEn ?? label.next) : label.next) ?? bearing,
    directionShort: (english ? (label.shortEn ?? label.short) : label.short) ?? bearing,
    directionEn: label.nextEn ?? bearing,
    directionShortEn: label.shortEn ?? bearing,
    services,
  };
};

/** Rank physical locations from one in-memory origin. Invalid origins and bad stop coordinates are never guessed. */
export function findNearby(input: {
  index: StaticIndex;
  places: readonly Place[];
  origin: LatLon | null | undefined;
  radiusM?: number;
  limit?: number;
  lang?: Lang;
}): NearbyResult {
  const lang = input.lang ?? DEFAULT_LANG;
  const radiusM = Math.max(1, Number.isFinite(input.radiusM) ? input.radiusM! : NEARBY_RADIUS_M);
  const limit = Math.max(1, Math.floor(Number.isFinite(input.limit) ? input.limit! : NEARBY_LIMIT));
  const base = { radiusM, limit, items: [] as NearbyStop[], nearestM: null, nearestIndexedM: null };
  const o = input.origin;
  if (!o || !isValidCoordinate(o.lat, o.lon)) return { ...base, status: 'invalid-origin' };

  let nearestIndexedM: number | null = null;
  const inside: NearbyStop[] = [];
  for (const place of input.places)
    for (const l of place.locations) {
      if (!isValidCoordinate(l.lat, l.lon)) continue; // never let NaN/out-of-range source rows win a nearest-first list
      const distanceM = distM(o.lat, o.lon, l.lat, l.lon);
      if (!Number.isFinite(distanceM)) continue;
      if (nearestIndexedM === null || distanceM < nearestIndexedM) nearestIndexedM = distanceM;
      if (distanceM > radiusM) continue;
      inside.push({
        locationId: l.id,
        placeId: place.id,
        name: nameFor(lang, l.name, l.nameEn),
        nameZh: l.name,
        nameEn: l.nameEn ?? null,
        address: l.address,
        bearing: l.bearing,
        lat: l.lat,
        lon: l.lon,
        distanceM,
        ...context(input.index, l, lang),
      });
    }
  inside.sort((a, b) => a.distanceM - b.distanceM || a.locationId.localeCompare(b.locationId, 'en', { numeric: true }));
  const items = inside.slice(0, limit);
  const outside = nearestIndexedM !== null && nearestIndexedM > NEARBY_OUTSIDE_M;
  return {
    status: items.length ? 'ok' : outside ? 'outside' : 'none',
    radiusM,
    limit,
    items,
    nearestM: inside[0]?.distanceM ?? null,
    nearestIndexedM,
  };
}

/** A side whose buses travel toward the user (the user is ahead of the stop) counts as this much farther away: walking there means walking against the buses. */
export const TOWARD_USER_PENALTY_M = 60;
/** Boarding sides of `place` best-first for someone at `origin`: straight-line distance, plus a penalty when the side's travel direction points at the user. */
export function rankLocsFor(place: Place, origin: LatLon | null | undefined): Id[] {
  if (!origin || !isValidCoordinate(origin.lat, origin.lon)) return [];
  const scored: { id: Id; score: number }[] = [];
  for (const l of place.locations) {
    if (!isValidCoordinate(l.lat, l.lon)) continue;
    const brg = bearingDeg(l.bearing),
      toUser = headingDeg(l.lat, l.lon, origin.lat, origin.lon);
    const towards = brg !== null && Math.abs(((toUser - brg + 540) % 360) - 180) < 90;
    scored.push({ id: l.id, score: distM(origin.lat, origin.lon, l.lat, l.lon) + (towards ? TOWARD_USER_PENALTY_M : 0) });
  }
  return scored.sort((a, b) => a.score - b.score).map(x => x.id);
}
/** The boarding side of `place` closest to `origin` (straight-line), or null when none has a valid coordinate. */
export function nearestLocIn(place: Place, origin: LatLon | null | undefined): Id | null {
  if (!origin || !isValidCoordinate(origin.lat, origin.lon)) return null;
  let best: Id | null = null,
    bestM = Infinity;
  for (const l of place.locations) {
    if (!isValidCoordinate(l.lat, l.lon)) continue;
    const m = distM(origin.lat, origin.lon, l.lat, l.lon);
    if (m < bestM) {
      bestM = m;
      best = l.id;
    }
  }
  return best;
}

/** Map frame for a nearby result: the nearest `max` distinct places (their nearest side each), plus the origin when it is close to them. Zoom is clamped to 16–17.5 so stop-name pills (unclustered above z15) show. */
export function nearbyFrame(
  origin: LatLon,
  items: Pick<NearbyStop, 'lat' | 'lon' | 'placeId'>[],
  vp: { w: number; h: number; top: number; bottom: number },
  max = 6,
): { center: [number, number]; zoom: number } {
  // Distinct places, nearest first: a busy intersection can contribute several of the nearest sides, and framing only that would hide the alternatives.
  const seen = new Set<string>(),
    near: Pick<NearbyStop, 'lat' | 'lon' | 'placeId'>[] = [];
  for (const i of items) {
    if (seen.has(i.placeId)) continue;
    seen.add(i.placeId);
    near.push(i);
    if (near.length >= max) break;
  }
  const pts = near.map(i => [i.lon, i.lat] as [number, number]);
  // The origin joins the frame only when it is close to the nearest stop; otherwise the stops win (the zoom clamp would crop one of them).
  if (!near.length || distM(origin.lat, origin.lon, near[0]!.lat, near[0]!.lon) < 400) pts.push([origin.lon, origin.lat]);
  const lons = pts.map(p => p[0]),
    lats = pts.map(p => p[1]);
  const w = Math.max(...lons) - Math.min(...lons),
    h = Math.max(...lats) - Math.min(...lats);
  const center: [number, number] = [(Math.max(...lons) + Math.min(...lons)) / 2, (Math.max(...lats) + Math.min(...lats)) / 2];
  const availW = Math.max(100, vp.w - 60),
    availH = Math.max(100, vp.h - vp.top - vp.bottom - 40);
  // Web-mercator, 512 px world: degrees per pixel = 360 / (512 · 2^z); latitude degrees are stretched by 1/cos(lat).
  const cosLat = Math.cos((center[1] * Math.PI) / 180) || 1;
  const zx = w > 0 ? Math.log2((360 * availW) / (512 * w)) : 99,
    zy = h > 0 ? Math.log2((360 * cosLat * availH) / (512 * h)) : 99;
  return { center, zoom: Math.min(17.5, Math.max(16, Math.min(zx, zy))) };
}

/** Greater Taipei with a margin: where trips can be planned. */
export const inCoverage = (lat: number, lon: number): boolean =>
  isValidCoordinate(lat, lon) && lat >= 24.6 && lat <= 25.35 && lon >= 121.2 && lon <= 122.05;

/**
 * Taiwan with its outer islands (Kinmen, Matsu, Penghu): every county whose stops load when the map shows it (core/sched-regions). A fix
 * outside it is real but a map centred there would show nothing of this data, so the launch view stays on the city. One plain box: the
 * strip of the Fujian coast between Kinmen and Matsu is in it, where the map centres on you with no stops.
 */
export const inTaiwan = (lat: number, lon: number): boolean =>
  isValidCoordinate(lat, lon) && lat >= 21.8 && lat <= 26.45 && lon >= 118.1 && lon <= 122.1;

/** The closest of `locs` (saved boarding sides) to `origin` within `maxM`, or null. Straight-line distance, like the rest of nearby. */
export function nearestWithin<T extends { lat: number; lon: number }>(
  origin: LatLon,
  locs: readonly T[],
  maxM: number,
): { loc: T; distanceM: number } | null {
  if (!isValidCoordinate(origin.lat, origin.lon)) return null;
  let best: { loc: T; distanceM: number } | null = null;
  for (const l of locs) {
    if (!isValidCoordinate(l.lat, l.lon)) continue;
    const m = distM(origin.lat, origin.lon, l.lat, l.lon);
    if (m <= maxM && (!best || m < best.distanceM)) best = { loc: l, distanceM: m };
  }
  return best;
}

/**
 * The zoom that shows an approximate fix: a circle of `accuracyM` (2 km when the phone gave none) about 280 px across, which almost fits
 * between the hint card and the home sheet. Never closer than ◎ goes for a precise one.
 */
export const areaZoom = (accuracyM: number | null): number => Math.min(16, 23.25 - Math.log2(accuracyM || 2000));
