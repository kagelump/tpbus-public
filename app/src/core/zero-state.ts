// The zero-state sheet on the free map: what its carousel, nearby list and 收藏 tab hold, and when a new location fix may
// re-rank them. Pure: no DOM, no map, no network. The origin is the person's own position (or the map centre after a pan of theirs),
// held in memory by the caller only; it is never stored or sent.
import { distM } from './geo';
import { nextStopLabel, directionPhrase } from './label';
import { type Lang, nameFor, routeNameText, tr } from './i18n';
import type { Id, Place, StaticIndex } from './types';
import { findNearby, isValidCoordinate, NEARBY_MAX_RADIUS_M, NEARBY_RADIUS_M, type LatLon, type NearbyStatus } from './nearby';

/**
 * The carousel is a short guess at the stop you came for, not a strip of nearby stops: the starred sides near you and the stop you are
 * standing at, likeliest first (homeModel). It holds HOME_CAROUSEL_USUAL cards; a fourth only to keep a starred side the three left out.
 */
export const HOME_CAROUSEL_MAX = 4;
export const HOME_CAROUSEL_USUAL = 3;
/** A side this close is the stop you are at, so it joins the carousel unstarred. */
export const HOME_AT_HAND_M = 150;
/** A starred side ranks as if it were this much nearer (about three minutes' walk): your own pick, but not over the stop you stand at. */
export const HOME_STAR_HEAD_START_M = 250;
/** Ranked from the map centre or a stop left, a star's head start is only this: a nudge, so the stop in the middle of the map comes first. */
export const HOME_STAR_HEAD_START_AWAY_M = 75;
/**
 * Below this zoom the map shows a district, not a place: its centre is no context for the sheet (a pan ranks from you again), and the card in
 * view is not highlighted on the map (no glow, lanes or chevrons). About where the stop pins give way to dots (13.5).
 */
export const HOME_DETAIL_MIN_ZOOM = 14;
/** The 附近 tab (and the list under the carousel) shows up to this many sides. */
export const HOME_NEARBY_LIMIT = 24;
/** A fix this coarse may rank the wrong side of the street (the same threshold as the launch fix and the nearby accuracy note). */
export const HOME_COARSE_M = 150;
/** Walking this far from where the sheet was ranked re-ranks it (when no finger is on the sheet). */
export const HOME_RERANK_M = 75;
/**
 * A pan of the person's own that leaves the map centre this far from the origin re-ranks the sheet from the centre (originAfterPan): the
 * at-hand radius, past which the stops at hand are other stops.
 */
export const HOME_AREA_FOLLOW_M = HOME_AT_HAND_M;

export interface HomeOrigin extends LatLon {
  /** Reported accuracy radius in metres (null = unknown). Always null for a map-centre origin. */
  accuracyM: number | null;
  /**
   * 'you': the device position. 'area': the map centre after a pan of the person's own (originAfterPan). 'stop': a stop the person left,
   * ranked around (docs/stop-sheet-peek-design.md); `pin` is the side they left, always card 0. 'area' and 'stop' stay until ◎, a pan,
   * or leaving another stop; a location fix never moves them.
   */
  source: 'you' | 'area' | 'stop';
  /** 'stop' only: the side pinned as the carousel's first card. */
  pin?: Id;
}

export interface HomeSide {
  locationId: Id;
  placeId: Id;
  /** Localised stop name (the Chinese source name when English is unavailable). */
  name: string;
  /** "往 X" / "to X", or 終點站; empty when the side has no visits. */
  direction: string;
  /** Straight-line metres from the origin; null without one. */
  distanceM: number | null;
  starred: boolean;
}

export interface HomeModel {
  origin: HomeOrigin | null;
  /** Peek: starred sides within the nearby radius (nearest first), then the nearest other sides. Without an origin: the starred sides in saved order. */
  carousel: HomeSide[];
  /** Under the carousel at mid: the nearby sides the carousel does not already show, nearest first. */
  more: HomeSide[];
  /** The 附近 tab: every side within the radius, nearest first. */
  nearby: HomeSide[];
  /** The 收藏 tab: every starred side in saved order, far ones too. */
  starred: HomeSide[];
  /** Starred ids the current data no longer has (kept, and explained in the 收藏 tab). */
  missingStarred: Id[];
  /** findNearby's verdict for the origin ('invalid-origin' without one). */
  nearbyStatus: NearbyStatus;
  /** The radius actually searched: widened once when nothing is within the default but something is within reach. */
  radiusM: number;
  /** Straight-line distance to the nearest indexed side anywhere (for honest out-of-area wording). */
  nearestIndexedM: number | null;
}

/** The sheet's line under a stop name: the boarding direction as the stop view's side buttons word it. */
export function sideDirection(index: StaticIndex, locationId: Id, lang: Lang): string {
  // A saved drop-off-only stop (nobody boards there, core/drop-off) says so where a boarding side says where its buses go.
  if (index.locations[locationId]?.dropOffOnly) return tr(lang, '僅下車', 'Drop-off only');
  const lab = nextStopLabel(index, locationId);
  const short = lang === 'en' ? (lab.shortEn ?? lab.short) : lab.short;
  return directionPhrase(short, lab, lang, index.locations[locationId]?.bearing);
}

export function homeModel(input: {
  index: StaticIndex;
  places: readonly Place[];
  /** Saved boarding sides, in saved order. */
  favorites: readonly Id[];
  locToPlace: ReadonlyMap<Id, Place>;
  origin: HomeOrigin | null;
  lang: Lang;
  radiusM?: number;
}): HomeModel {
  const { index, places, favorites, locToPlace, origin, lang } = input;
  const fav = new Set(favorites);
  const side = (locationId: Id, place: Place, distanceM: number | null): HomeSide => {
    const l = index.locations[locationId];
    return {
      locationId,
      placeId: place.id,
      name: nameFor(lang, l?.name ?? place.name, l?.nameEn ?? place.nameEn),
      direction: sideDirection(index, locationId, lang),
      distanceM,
      starred: fav.has(locationId),
    };
  };
  const distanceTo = (id: Id): number | null => {
    const l = index.locations[id];
    if (!origin || !l || !isValidCoordinate(l.lat, l.lon)) return null;
    const m = distM(origin.lat, origin.lon, l.lat, l.lon);
    return Number.isFinite(m) ? m : null;
  };

  const starred: HomeSide[] = [],
    missingStarred: Id[] = [];
  for (const id of favorites) {
    const p = locToPlace.get(id);
    if (!p || !index.locations[id]) missingStarred.push(id);
    else starred.push(side(id, p, distanceTo(id)));
  }

  let radiusM = input.radiusM ?? NEARBY_RADIUS_M;
  let result = findNearby({ index, places, origin, radiusM, limit: HOME_NEARBY_LIMIT, lang });
  // Nothing within the default radius but something within reach: widen once, as ◎ always has.
  if (
    !result.items.length &&
    result.nearestIndexedM !== null &&
    result.nearestIndexedM > radiusM &&
    result.nearestIndexedM <= NEARBY_MAX_RADIUS_M
  ) {
    radiusM = NEARBY_MAX_RADIUS_M;
    result = findNearby({ index, places, origin, radiusM, limit: HOME_NEARBY_LIMIT, lang });
  }
  const nearby = result.items.flatMap(i => {
    const p = locToPlace.get(i.locationId);
    return p ? [side(i.locationId, p, i.distanceM)] : [];
  });

  let carousel: HomeSide[];
  if (origin) {
    const nearStars = starred.filter(s => s.distanceM !== null && s.distanceM <= radiusM);
    // Ranked from the map centre or a stop the person left, the sheet answers "what is there" more than "where will I board": the stop at
    // the centre comes first, and a star gets only a nudge.
    const fromYou = origin.source === 'you';
    // Unstarred sides only when you are at their stop (or, with nothing else to offer, the nearest stop if it is near at all). Away from
    // you, the nearest stop is always offered.
    const starIds = new Set(nearStars.map(s => s.locationId));
    const atHand = nearby.filter(s => !starIds.has(s.locationId) && s.distanceM !== null && s.distanceM <= HOME_AT_HAND_M);
    const first = nearby[0];
    const here = atHand.length
      ? atHand
      : (!fromYou || !nearStars.length) && first && first.distanceM !== null && first.distanceM <= NEARBY_RADIUS_M
        ? nearby.filter(s => s.placeId === first.placeId && !starIds.has(s.locationId))
        : [];
    // Ranked by how likely you are to board there: nearer is likelier, and a star is worth a head start of HOME_STAR_HEAD_START_M (more
    // when the fix is too coarse to tell which stop you are at). Standing at a stop beats a starred one a few minutes away; a starred side
    // across the street beats the unstarred one you are nearer to; at home, a starred stop a short walk away beats the nearest one.
    // Away from you the head start is small (HOME_STAR_HEAD_START_AWAY_M): a star just past the stop at the centre still comes first.
    const headStart = fromYou ? Math.max(HOME_STAR_HEAD_START_M, origin.accuracyM ?? 0) : HOME_STAR_HEAD_START_AWAY_M;
    const score = (s: HomeSide) => s.distanceM! - (s.starred ? headStart : 0);
    const ranked = [...nearStars, ...here].sort(
      (a, b) => score(a) - score(b) || a.locationId.localeCompare(b.locationId, 'en', { numeric: true }),
    );
    // A stop the person left is card 0 whatever outranks it (a star beside it); the rest rank around it (its other sides come next).
    const pinned = origin.source === 'stop' && origin.pin ? nearby.find(s => s.locationId === origin.pin) : undefined;
    if (pinned) ranked.splice(0, ranked.length, pinned, ...ranked.filter(s => s.locationId !== pinned.locationId));
    carousel = ranked.slice(0, HOME_CAROUSEL_USUAL);
    // A fourth card only for a star the three left out: one you saved is worth keeping in reach.
    const star = ranked.slice(HOME_CAROUSEL_USUAL).find(s => s.starred);
    if (star && !carousel.some(s => s.starred)) carousel.push(star);
    // Nothing in reach (a visitor, or App Review's test phone far from every indexed stop): the stars are the useful start, in saved order.
    if (!carousel.length && !nearby.length) carousel = starred.slice(0, HOME_CAROUSEL_MAX);
  } else carousel = starred.slice(0, HOME_CAROUSEL_MAX);
  const inCarousel = new Set(carousel.map(s => s.locationId));

  return {
    origin,
    carousel,
    more: nearby.filter(s => !inCarousel.has(s.locationId)),
    nearby,
    starred,
    missingStarred,
    nearbyStatus: result.status,
    radiusM,
    nearestIndexedM: result.nearestIndexedM,
  };
}

const coarse = (accuracyM: number | null) => accuracyM !== null && accuracyM > HOME_COARSE_M;

/**
 * Whether a new device fix should re-rank the sheet. Rows never move under a finger (`holding`), a map-centre origin stays until ◎,
 * and small drifts and coarser fixes are ignored, so the list does not shuffle while the person reads it. A first fix, a good fix after a
 * coarse one, and a real walk (≥ HOME_RERANK_M) do re-rank.
 */
export function shouldRerank(prev: HomeOrigin | null, fix: LatLon & { accuracy: number | null }, holding: boolean): boolean {
  if (!isValidCoordinate(fix.lat, fix.lon)) return false;
  if ((prev && prev.source !== 'you') || holding) return false;
  if (!prev) return true;
  const good = !coarse(fix.accuracy);
  if (coarse(prev.accuracyM) && good) return true;
  return distM(prev.lat, prev.lon, fix.lat, fix.lon) >= HOME_RERANK_M && (good || coarse(prev.accuracyM));
}

/**
 * Where the sheet ranks from once a pan of the person's own has come to rest at `centre` (null: where it does now). The map is the
 * context: a centre HOME_AREA_FOLLOW_M or more from the origin ranks from the centre, or from the person again when the centre is back
 * within that of their fix. A smaller pan leaves the ranking alone, and a camera move of the app's own never gets here.
 */
export function originAfterPan(
  origin: HomeOrigin | null,
  centre: LatLon,
  fix: (LatLon & { accuracy: number | null }) | null,
  zoom = Infinity,
): HomeOrigin | null {
  // Zoomed out to a district, the centre means nothing: rank from the person (if there is a fix), whatever it ranked from before.
  if (zoom < HOME_DETAIL_MIN_ZOOM)
    return fix && isValidCoordinate(fix.lat, fix.lon) && origin?.source !== 'you'
      ? { lat: fix.lat, lon: fix.lon, accuracyM: fix.accuracy, source: 'you' }
      : null;
  if (!isValidCoordinate(centre.lat, centre.lon)) return null;
  if (origin && distM(origin.lat, origin.lon, centre.lat, centre.lon) < HOME_AREA_FOLLOW_M) return null;
  if (fix && isValidCoordinate(fix.lat, fix.lon) && distM(fix.lat, fix.lon, centre.lat, centre.lon) < HOME_AREA_FOLLOW_M)
    return origin?.source === 'you' ? null : { lat: fix.lat, lon: fix.lon, accuracyM: fix.accuracy, source: 'you' };
  return { lat: centre.lat, lon: centre.lon, accuracyM: null, source: 'area' };
}

/**
 * The ground at the middle of the map the person sees: between the search bar (`topPx`) and the sheet (`sheetPx`). The camera's centre is
 * the middle of its framing band, which can sit a little off that (its bottom inset is not the sheet's height at every moment), so the
 * centre is moved by the difference, in metres at this zoom (512 px tiles), turned with the map. A tilted map is left as it is: there a
 * point's ground distance depends on where it is on screen.
 */
export function visibleCentre(
  camera: { center: LatLon; zoom: number; bearing: number; pitch: number },
  band: { padTop: number; padBottom: number; topPx: number; sheetPx: number },
): LatLon {
  const { center, zoom, bearing, pitch } = camera;
  const dyPx = (band.topPx - band.sheetPx - (band.padTop - band.padBottom)) / 2; // + is lower on screen
  if (pitch > 5 || !Number.isFinite(dyPx) || Math.abs(dyPx) < 1) return center;
  const mPerPx = (40075016.686 * Math.cos((center.lat * Math.PI) / 180)) / (512 * 2 ** zoom);
  const down = dyPx * mPerPx,
    b = (bearing * Math.PI) / 180;
  // Screen down is the bearing's opposite: south on a north-up map.
  const north = -down * Math.cos(b),
    east = -down * Math.sin(b);
  return {
    lat: center.lat + north / 111320,
    lon: center.lon + east / (111320 * Math.cos((center.lat * Math.PI) / 180)),
  };
}

/** Whether the origin's fix is too coarse to tell which side of the street is nearest. */
export const originIsCoarse = (o: HomeOrigin | null): boolean => !!o && o.source === 'you' && coarse(o.accuracyM);

/** A 最近 row: a boarding side (shown like the other rows) or a route in one direction. */
export type HomeRecent = { kind: 'stop'; side: HomeSide } | { kind: 'route'; routeId: Id; direction: 0 | 1; name: string; toward: string };

/** Recents the current data still knows, newest first; an id the data dropped is left out (it stays stored). */
export function resolveRecents(
  entries: readonly ({ kind: 'stop'; id: Id } | { kind: 'route'; id: Id; direction: 0 | 1 })[],
  input: { index: StaticIndex; locToPlace: ReadonlyMap<Id, Place>; favorites: readonly Id[]; origin: HomeOrigin | null; lang: Lang },
): HomeRecent[] {
  const { index, locToPlace, origin, lang } = input,
    fav = new Set(input.favorites);
  const out: HomeRecent[] = [];
  for (const e of entries) {
    if (e.kind === 'stop') {
      const p = locToPlace.get(e.id),
        l = index.locations[e.id];
      if (!p || !l) continue;
      const m = origin && isValidCoordinate(l.lat, l.lon) ? distM(origin.lat, origin.lon, l.lat, l.lon) : null;
      out.push({
        kind: 'stop',
        side: {
          locationId: e.id,
          placeId: p.id,
          name: nameFor(lang, l.name, l.nameEn),
          direction: sideDirection(index, e.id, lang),
          distanceM: m !== null && Number.isFinite(m) ? m : null,
          starred: fav.has(e.id),
        },
      });
    } else {
      const r = index.routes[e.id];
      if (!r) continue;
      const toward = e.direction === 0 ? nameFor(lang, r.destination, r.destinationEn) : nameFor(lang, r.departure, r.departureEn);
      out.push({ kind: 'route', routeId: e.id, direction: e.direction, name: routeNameText(lang, r.name, r.nameEn), toward });
    }
  }
  return out;
}

// ---- the carousel's map link: pan only when the card's stop is off-screen or under the sheet (top-down maps; Web Mercator, 512 px tiles).
const RAD = Math.PI / 180;
const worldPx = (zoom: number) => 512 * Math.pow(2, zoom);
const toWorld = (p: LatLon, W: number): [number, number] => {
  const s = Math.sin(Math.max(-85.05, Math.min(85.05, p.lat)) * RAD);
  return [((p.lon + 180) / 360) * W, (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * W];
};
const fromWorld = (x: number, y: number, W: number): LatLon => ({
  lon: (x / W) * 360 - 180,
  lat: (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / W))) * 180) / Math.PI,
});

/** Where `p` sits on a top-down map, in px from the screen centre (x right, y down), for this camera centre, zoom and bearing. */
export function screenOffsetPx(centre: LatLon, zoom: number, bearingDeg: number, p: LatLon): [number, number] {
  const W = worldPx(zoom),
    [cx, cy] = toWorld(centre, W),
    [px, py] = toWorld(p, W),
    dx = px - cx,
    dy = py - cy,
    t = bearingDeg * RAD;
  return [dx * Math.cos(t) + dy * Math.sin(t), -dx * Math.sin(t) + dy * Math.cos(t)];
}

export interface MapBand {
  /** Viewport size (px). */
  w: number;
  h: number;
  /** Covered at the top (search bar) and bottom (the sheet), px. */
  top: number;
  bottom: number;
  /** The map's own camera padding: the camera centre sits in the middle of the padded viewport, not of the screen. */
  padding?: { top?: number; bottom?: number; left?: number; right?: number };
}

/**
 * The camera centre that brings `p` into view between the top bar and the sheet, or null when it is already in view (or the map is
 * tilted, where this flat projection is not good enough to judge). The stop lands in the middle of the uncovered band, centred across.
 */
export function panToShow(
  camera: { center: [number, number]; zoom: number; bearing: number; pitch: number },
  p: LatLon,
  band: MapBand,
  marginPx = 24,
): LatLon | null {
  if (camera.pitch > 5 || !isValidCoordinate(p.lat, p.lon)) return null;
  const { top: pt = 0, bottom: pb = 0, left: pl = 0, right: pr = 0 } = band.padding ?? {},
    cx = pl + (band.w - pl - pr) / 2,
    cy = pt + (band.h - pt - pb) / 2;
  const [ox, oy] = screenOffsetPx({ lon: camera.center[0], lat: camera.center[1] }, camera.zoom, camera.bearing, p),
    x = cx + ox,
    y = cy + oy;
  if (x >= marginPx && x <= band.w - marginPx && y >= band.top + marginPx && y <= band.h - band.bottom - marginPx) return null;
  // Where p should land, relative to the camera centre's screen point; then the world offset of p from the new centre that rotates there.
  const sx = band.w / 2 - cx,
    sy = (band.top + band.h - band.bottom) / 2 - cy,
    t = camera.bearing * RAD,
    W = worldPx(camera.zoom),
    [px, py] = toWorld(p, W);
  const dx = sx * Math.cos(t) - sy * Math.sin(t),
    dy = sx * Math.sin(t) + sy * Math.cos(t);
  return fromWorld(px - dx, py - dy, W);
}

// ---- stop highlights on the map while the sheet is up.
/** Palette index (contract: 0–4) for the side of the carousel card in view, and for starred sides. iOS colours a `relevant` side by it. */
export const MARK_ACTIVE_COLOR = 1;
export const MARK_STARRED_COLOR = 2;

/** The free map's stop highlights: the carousel card in view, and every starred side. Location ids. */
export interface MapMarks {
  active: string | null;
  starred: readonly string[];
}
export const NO_MARKS: MapMarks = { active: null, starred: [] };

/**
 * What the map highlights for the sheet: nothing while it is hidden; the starred sides while it is up; and the side of the card in view
 * while the carousel shows (peek and mid, not full, where the tabs cover the map) and the map is zoomed in enough to show a place
 * (`detail`: HOME_DETAIL_MIN_ZOOM or more; no glow, lanes or chevrons over a district).
 */
export function mapMarks(model: HomeModel | null, activeIndex: number, shown: boolean, full: boolean, detail = true): MapMarks {
  if (!shown || !model) return NO_MARKS;
  return {
    active: full || !detail ? null : (model.carousel[activeIndex]?.locationId ?? null),
    starred: model.starred.map(s => s.locationId),
  };
}
export const sameMarks = (a: MapMarks, b: MapMarks): boolean =>
  a.active === b.active && a.starred.length === b.starred.length && a.starred.every((id, i) => id === b.starred[i]);
