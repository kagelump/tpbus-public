// The renderer contract's transit context as GlScene's channels (step 3.6b): GlJsRenderer gets the scene the native renderers get
// (renderer-api `TransitContext`), and GlScene draws the scene channels MapAdapter builds from its inputs (presentation/scene-channels.ts).
// This turns the one into the other, keeping a part's identity while it is unchanged (GlScene redraws a channel only when it is a new
// object), and derives the extras GlScene reads beside them: the stop layer's dot contexts, the selected side, the lanes' headings.
//
// The wire leaves out some facts MapAdapter drew from (step 3.4h kept them off it, so the native payload was unchanged; since then the
// contract's `branch` flag, the stretches that may mix branches and get no casing, is sent (step 3.6d), and `isLoop`, a circular route's
// shared end, drawn square): the casing's route order, the loop markers (the host resolves a tap on one), the hidden focus stops (the
// host absorbs a tap on one), and the visits a pill opens (the host resolves them). Here a route's terminals are its direction's first and
// last markers, its loop markers the ones in the other direction, its casing in the routes' order. The last two stay empty and GlScene
// reads neither: what a tap means there is the host's on every renderer (presentation/context-channels.ts `resolveRouteStopTap`), so the
// GL map draws and reports exactly what the native maps do (#637 item 6).
import { palOf } from '../../core/theme';
import { sameData } from '../../core/same-data';
import { memoLast, type RouteChannel, type SceneChannels } from '../../presentation/scene-channels';
import type { PillVisits } from '../../presentation/context-channels';
import { routeStopKey } from '../../presentation/tap-policy';
import {
  isPlanHighlight,
  type RouteGeometry,
  type SemanticHighlight,
  type StopPresentation,
  type TransitContext,
} from '../../renderer-api';
import { NO_PLACE_STOP_STATES, type PlaceStopStates } from './context-draw';
import type { ContextExtras } from './gl-scene';

type Point = [number, number];

const keyOf = (s: StopPresentation) =>
  s.routeOccurrence ? routeStopKey(s.routeOccurrence.direction, s.routeOccurrence.occurrence, s.locationId) : '';

/** A route channel from the wire's route lines and route stops (see the file comment for what it cannot carry). */
export function wireRoute(routes: readonly RouteGeometry[], stops: readonly StopPresentation[]): RouteChannel | null {
  if (!routes.length && !stops.length) return null;
  const main = stops[0]?.routeOccurrence?.direction,
    own = stops.filter(s => s.routeOccurrence?.direction === main),
    ends = [own[0], own.at(-1)].flatMap(s => (s ? [keyOf(s)] : []));
  return {
    routes: routes as RouteGeometry[], // the wire's own array: WireContext keeps the channel while it is the same
    stops: [...stops],
    approximate: routes.some(r => r.approximate),
    loops: new Set(stops.filter(s => s.routeOccurrence?.direction !== main).map(keyOf)),
    terminals: new Set(ends),
    sharedEnds: new Set(stops.filter(s => s.routeOccurrence?.isLoop).map(keyOf)),
    branches: new Set(routes.filter(r => r.branch).map(r => r.id)),
    routeOrder: routes.map(r => r.id),
    pillVisits: new Map<string, PillVisits>(),
  };
}

/**
 * The stop layer's dot contexts from the wire's place stops (context-draw.ts `placeStopStates`' rule): with a side selected, the open
 * place's sides (the selected one 6, the others with a colour 5); otherwise the zero-state sheet's highlights (the card in view's side 8,
 * it glows; the starred ones 7). An open place with no side selected is drawn as highlights (the wire cannot tell them apart).
 */
export function wireStopStates(stops: readonly StopPresentation[]): PlaceStopStates {
  const states = new Map<string, { ctx: number; col: string }>();
  const selected = stops.find(s => s.selected);
  if (selected) {
    for (const s of stops)
      if (s.colorIndex !== undefined && s.placeId === selected.placeId)
        states.set(s.locationId, { ctx: s === selected ? 6 : 5, col: palOf(s.colorIndex).c });
    return { states, openPid: selected.placeId, activePid: null, starredPids: new Set() };
  }
  let activePid: string | null = null;
  const starredPids = new Set<string>();
  for (const s of stops) {
    if (s.colorIndex === undefined) continue;
    states.set(s.locationId, { ctx: s.glow ? 8 : 7, col: palOf(s.colorIndex).c });
    if (s.glow) activePid = s.placeId;
    else starredPids.add(s.placeId);
  }
  return states.size ? { states, openPid: null, activePid, starredPids } : NO_PLACE_STOP_STATES;
}

/**
 * Each side's direction of travel for its pill (context-draw.ts `laneHeadings`' rule), from the lanes channel's lanes (`lane:<side>:<n>`):
 * along its first departure, else along its first approach reversed.
 */
export function wireLaneHeadings(lanes: readonly SemanticHighlight[]): Map<string, [Point, Point]> {
  const out = new Map<string, SemanticHighlight>(),
    inbound = new Map<string, SemanticHighlight>();
  for (const h of lanes) {
    if (h.kind !== 'lane' || h.points.length < 2 || !h.id.startsWith('lane:')) continue;
    const side = h.id.slice('lane:'.length, h.id.lastIndexOf(':')),
      first = h.towardStart ? inbound : out;
    if (!first.has(side)) first.set(side, h);
  }
  const hd = new Map<string, [Point, Point]>();
  for (const side of new Set([...out.keys(), ...inbound.keys()])) {
    const h = out.get(side) ?? inbound.get(side)!,
      k = Math.min(3, h.points.length) - 1,
      a: Point = [h.points[0]![0], h.points[0]![1]],
      b: Point = [h.points[k]![0], h.points[k]![1]];
    hd.set(side, out.has(side) ? [a, b] : [b, a]);
  }
  return hd;
}

const isLane = (h: SemanticHighlight) => h.kind === 'lane' || h.kind === 'bay';

/** The wire's transit context as GlScene's channels and extras, each part kept while it is unchanged. */
export class WireContext {
  private last: SceneChannels | null = null;
  /** The wire's place stops: the last list while it holds the same sides (a route-stop tap sends new stops, the open place's unchanged). */
  private readonly baseOf = memoLast((stops: readonly StopPresentation[]) => {
    const next = stops.filter(s => !s.routeOccurrence),
      prev = this.last?.placeStops;
    return prev && prev.length === next.length && next.every((s, i) => s === prev[i]) ? prev : next;
  });
  private readonly routeStopsOf = memoLast((stops: readonly StopPresentation[]) => stops.filter(s => !!s.routeOccurrence));
  private readonly statesOf = memoLast(wireStopStates);
  private readonly headingsOf = memoLast(wireLaneHeadings);

  /** The route lines last read, and the ones GlScene could not draw (`dropRoute`), drawn as no route until the host sends others. */
  private lastRoutes: readonly RouteGeometry[] | null = null;
  private dropped: readonly RouteGeometry[] | null = null;

  /** GlScene could not draw the route: forget it (as MapAdapter does), so it is not retried on every update, only on new lines. */
  dropRoute(): void {
    this.dropped = this.lastRoutes;
    if (this.last) this.last = { ...this.last, route: null };
  }

  /** The channels for `ctx` (a part equal to the last one keeps its object) and the extras GlScene reads beside them. */
  channels(ctx: TransitContext): { channels: SceneChannels; extras: ContextExtras } {
    const was = this.last,
      keep = <T>(prev: T | undefined, next: T): T => (prev !== undefined && sameData(prev, next) ? prev : next),
      part = (f: (h: SemanticHighlight) => boolean) => ctx.highlights.filter(f);
    const placeStops = this.baseOf(ctx.stops),
      routeStops = keep(was?.routeStops, this.routeStopsOf(ctx.routeStops ?? []));
    if (this.dropped !== ctx.routes) this.dropped = null;
    const route = this.dropped
      ? null
      : was && was.routeStops === routeStops && was.route?.routes === ctx.routes
        ? was.route
        : wireRoute(ctx.routes, routeStops);
    this.lastRoutes = ctx.routes;
    const channels: SceneChannels = {
      placeStops,
      route,
      routeStops,
      hiddenFocus: was?.hiddenFocus ?? [],
      lanes: keep(was?.lanes, part(isLane)),
      islands: keep(
        was?.islands,
        part(h => h.kind === 'island'),
      ),
      crossings: keep(
        was?.crossings,
        part(h => h.kind === 'crossing'),
      ),
      callouts: keep(was?.callouts, ctx.callouts ?? []),
      rideAhead: keep(
        was?.rideAhead,
        part(h => h.id === 'ride-ahead'),
      ),
      nextBus: keep(
        was?.nextBus,
        part(h => h.id === 'next-bus'),
      ),
      planLegs: keep(was?.planLegs, part(isPlanHighlight)),
    };
    this.last = channels;
    const selectedSide = placeStops.find(s => s.selected)?.locationId ?? null;
    return {
      channels,
      extras: {
        stopStates: () => this.statesOf(placeStops),
        selectedSide,
        laneHeadings: () => this.headingsOf(channels.lanes),
      },
    };
  }
}
