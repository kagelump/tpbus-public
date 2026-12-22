// The follow-a-bus view's banner words (app/docs/bus-follow-view-design.md): pure, so every state of the banner is tested without a map.
// The first line names the next stop with a coarse distance (and says when it is the rider's); the second the rider's selected stop
// further on, or a state cue (GPS quiet, stopped reporting, paused). Nothing here is derived from position that the route model cannot back: off the modelled route the banner names
// no next stop, no count and no time.
import { FRESHNESS } from './freshness';
import { tr, type Lang } from './i18n';
import { nextBusText } from './next-bus';
import { rideDistanceText } from './ride';
import type { PatternKey, Quality } from './prediction/types';

/** Past this many seconds without a fix the banner says the GPS is quiet (and the web map's Smart Follow camera holds). */
export const RIDE_STALE_S = FRESHNESS.rideBannerQuietMs / 1000;
/** Under this many metres to the next stop the banner says "approaching" instead of a distance. */
export const RIDE_APPROACH_M = 200;

/** What the banner reads of the followed bus. */
export interface RideBannerBus {
  quality: Quality;
  displayS: number | null;
  /** The pattern it is matched to (null when it is not). */
  pattern?: PatternKey | null;
  liveAgeS: number;
  /** Its hide limit (`DrawnBus.hideAfterS`): the ridden bus stays drawn past it, but the banner then says it stopped reporting. */
  hideAfterS?: number;
}
/** What the banner reads of the direction's route shape: where its stops are along it. */
export interface RideBannerShape {
  readonly stopS: ArrayLike<number>;
  stopIndexAt(s: number): number;
}

/**
 * Still on another pattern of the route: the follow button is offered for the next bus to the selected stop, and that can be one finishing
 * the earlier leg, to turn back into this direction. Its `displayS` is along its own pattern, so it has no progress along this one yet.
 */
export const rideOtherLeg = (bus: { pattern?: PatternKey | null }, pattern: PatternKey): boolean =>
  !!bus.pattern && bus.pattern !== pattern;
/** Off its modelled route: the predictor places it by raw GPS and it has no progress along the shape. */
export const rideOffRoute = (bus: { quality: Quality }) => bus.quality === 'offRoute';
/**
 * The bus's progress along the route (metres), or null when it is unknown: off route, matched to the route but not yet to one leg of it
 * (`unresolved`: its GPS fits more than one place on the route), or not matched to the shape at all.
 */
export const rideProgressS = (bus: { quality: Quality; displayS: number | null }): number | null =>
  rideOffRoute(bus) || bus.quality === 'unresolved' ? null : bus.displayS;
/**
 * The ride's off-route verdict, kept until the bus is back on the route: an off-route bus that goes quiet turns `stale` (and an unmatched
 * one `held` or `interpolated`) with still no progress, and that says nothing new about where it is relative to the route.
 */
export function rideOffRouteVerdict(prev: boolean, bus: { quality: Quality; displayS: number | null } | null): boolean {
  if (!bus) return prev;
  if (rideOffRoute(bus)) return true;
  return rideProgressS(bus) === null ? prev : false;
}

export interface RideBannerInput {
  lang: Lang;
  /** The followed bus as drawn this step; null once it has gone from the view. */
  bus: RideBannerBus | null;
  /** The ride's last copy of the bus, which the first line keeps describing once it has gone. */
  last: RideBannerBus | null;
  shape: RideBannerShape | null;
  /** The ride's direction (`routeId:direction`): a bus still on another pattern is on its earlier leg (`rideOtherLeg`). */
  pattern: PatternKey;
  /**
   * The ride has seen the bus on `pattern`: on another pattern after that, it has finished this trip (end of trip); before, it is still
   * finishing its previous one.
   */
  seenOnPattern: boolean;
  /** Stop names of this direction, in the shape's stop order; '' for a point the bus only drives past (core/pass-by), never named. */
  names: readonly string[];
  /** The rider's selected stop (an index into `names`), or null. */
  selected: number | null;
  /**
   * The off-route verdict kept by the ride (`rideOffRouteVerdict`): the bus was last seen off its route and not on it since. The bus's
   * own quality being `offRoute` counts too; `unresolved` does not (its GPS is on the route, at a place that is not yet clear).
   */
  offRoute: boolean;
  /**
   * The first stop known to be still ahead of the bus: the next stop from its progress when it was last known, or, before that, the
   * stop the ride started for (the follow button is offered only for the bus the next-bus logic places before the selected stop). While
   * the progress is unknown, the selected stop is named only from here on.
   */
  aheadFrom: number;
  paused: boolean;
  /** The next bus to the selected stop, only when it is this bus; read only when the line needs it (it costs a next-bus lookup). */
  nextBus: () => { stopsAway: number; distanceM: number } | null;
}
export interface RideBanner {
  title: string;
  sub: string;
  /** The second line is a warning (GPS quiet, stopped reporting). */
  warn: boolean;
  /** The next stop's index from the bus's progress (`names.length` past the last stop), or null while the progress is unknown. */
  next: number | null;
  /** The bus is off its modelled route (`offRoute`), now or when last seen with no progress since; `unresolved` alone is not. */
  offRoute: boolean;
}

/**
 * The banner's two lines. On the route: the next stop and a coarse distance, and below it the selected stop's next-bus text or the stops
 * left to it. Off the route: "Off its usual route", and the selected stop by name alone (unless the bus had already passed it). With the
 * progress unknown for another reason (never matched to the route, matched to more than one place on it, or no shape): "Position on the
 * route unknown", and the stop the same way. On another pattern (`rideOtherLeg`): before the ride has seen it on this
 * direction it is finishing its previous trip (said so, the stop the same way); after, it has reached the last stop. The second line instead says when the bus stopped reporting, its GPS has gone quiet, or the
 * ride is paused, in that order.
 */
export function rideBanner(i: RideBannerInput): RideBanner {
  const { lang, bus, names, selected: sel, shape } = i,
    b = bus ?? i.last;
  let title = '',
    sub = '',
    next: number | null = null,
    mine = false;
  const otherLeg = !!b && rideOtherLeg(b, i.pattern),
    s = b && !otherLeg ? rideProgressS(b) : null,
    offRoute = !!b && !otherLeg && (rideOffRoute(b) || (i.offRoute && s === null));
  if (otherLeg && i.seenOnPattern) {
    title = tr(lang, '已到終點', 'Reached the last stop');
    next = names.length;
  } else if (b && shape && s !== null) {
    let n = shape.stopIndexAt(s) + 1;
    while (names[n] === '') n++;
    next = n;
    if (n >= names.length || n >= shape.stopS.length) title = tr(lang, '已到終點', 'Reached the last stop');
    else {
      const d = shape.stopS[n]! - s,
        far =
          d < RIDE_APPROACH_M ? tr(lang, '即將到站', 'Approaching') : tr(lang, `約 ${rideDistanceText(d)}`, `About ${rideDistanceText(d)}`);
      // The next stop is the rider's: one line, one distance (a second line would repeat it, rounded another way).
      mine = sel === n;
      title = mine
        ? tr(lang, `下一站下車：${names[n]} · ${far}`, `Next stop is yours: ${names[n]} · ${far}`)
        : tr(lang, `下一站 ${names[n]} · ${far}`, `Next: ${names[n]} · ${far}`);
    }
    if (sel !== null && sel >= n && !mine && sel < names.length) {
      const more = names.slice(n, sel + 1).filter(x => x !== '').length;
      const nb = i.nextBus();
      // the rider is on a bus already: its distance to the stop, not what kind of bus it is
      const far = nb && nextBusText({ stopsAway: nb.stopsAway, distanceM: nb.distanceM }, lang);
      sub = far
        ? tr(lang, `你的站 ${names[sel]}：${far}`, `Your stop ${names[sel]}: ${far}`)
        : tr(lang, `你的站 ${names[sel]}：還有 ${more} 站`, `Your stop ${names[sel]}: ${more} more`);
    }
  } else if (b) {
    title = otherLeg // still finishing its previous trip
      ? tr(lang, '還在跑前一趟，折返後開往這個方向', 'Finishing its previous trip, then coming this way')
      : offRoute
        ? tr(lang, '未依路線行駛', 'Off its usual route')
        : tr(lang, '路線上的位置不明', 'Position on the route unknown');
    // Where the bus is along the route is unknown: the stop by name alone, no count and no time, and only a stop known to be still
    // ahead of it.
    if (sel !== null && sel < names.length && sel >= i.aheadFrom) sub = tr(lang, `你的站 ${names[sel]}`, `Your stop ${names[sel]}`);
  }
  const age = b ? Math.max(0, Math.round(b.liveAgeS)) : 0,
    gone = !bus || (bus.hideAfterS !== undefined && bus.liveAgeS > bus.hideAfterS),
    quiet = gone || age > RIDE_STALE_S || bus.quality === 'stale';
  let warn = false;
  if (gone) {
    sub = tr(lang, '這班車已停止回報', 'This bus stopped reporting');
    warn = true;
  } else if (quiet) {
    sub = tr(lang, `GPS ${age} 秒未更新`, `No GPS for ${age} s`);
    warn = true;
  } else if (i.paused) sub = tr(lang, '已暫停跟車 · 點右下按鈕繼續', 'Paused · tap the button below to resume');
  return { title, sub, warn, next, offRoute };
}
