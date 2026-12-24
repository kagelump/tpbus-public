// A long press on the map (trip setup design 2.4b): a dropped pin with 到這裡的路線 / 從這裡出發 (features/plan/pin-card). On the free map and a
// stop only: not while riding, searching or planning (the planner's own map pick is 在地圖上選擇). The GL JS map sends it; the native maps
// do not yet.
import { distM } from '../core/geo';
import { nameFor, tr, type Lang } from '../core/i18n';
import { frameKey, type PlanPoint } from '../core/navigation';
import type { Place } from '../core/types';
import { PinCard } from '../features/plan/pin-card';
import type { Router } from '../shell/router';
import { $ } from '../ui/dom';
import { haptic } from '../ui/haptics';

export interface PinDropDeps {
  readonly lang: () => Lang;
  readonly announce: (text: string) => void;
  readonly routesTo: (p: PlanPoint) => void;
  readonly startFrom: (p: PlanPoint) => void;
  readonly router: Pick<Router, 'mounted' | 'nav' | 'state'>;
  readonly longPress: { on(fn: (coordinate: LngLat, point: Pt, stop?: { placeId: string } | null) => void): unknown };
  readonly freeMove: { on(fn: (camera: unknown, userInitiated?: boolean) => void): unknown };
  /** A ride or a search is in the way. */
  readonly busy: () => boolean;
  readonly placeOf: (placeId: string) => Place | undefined;
  readonly mapPlaces: () => readonly Place[];
  /** Just before the pin's card shows, and just after. */
  readonly dropping: () => void;
  readonly dropped: () => void;
}
type LngLat = readonly [number, number];
type Pt = { readonly x: number; readonly y: number };

/** A map point's name for the planner: the nearest stop within 300 m ("… 附近"), else '' (shown as 地圖上的位置). */
export function mapPointName(places: readonly Place[], lang: Lang, lat: number, lon: number): { name: string; sub: string } {
  let best: { d: number; name: string } | null = null;
  for (const p of places) {
    const d = distM(lat, lon, p.lat, p.lon);
    if (d <= 300 && (!best || d < best.d)) best = { d, name: nameFor(lang, p.name, p.nameEn) };
  }
  return best
    ? { name: tr(lang, `${best.name}附近`, `Near ${best.name}`), sub: tr(lang, '地圖上的位置', 'Point on map') }
    : { name: '', sub: '' };
}

export function wirePinDrop(d: PinDropDeps): PinCard {
  const card = new PinCard($('pin-card'), $('drop-pin'), {
    lang: d.lang,
    haptic: () => haptic(),
    announce: d.announce,
    routesTo: d.routesTo,
    startFrom: d.startFrom,
  });
  // The card belongs to the screen it was dropped on: any navigation (a stop tapped, a ride started, the plan) takes it away.
  const keyOf = (nav: Router['nav']) => `${nav.current.kind}:${frameKey(nav.current)}`;
  let shownOn = keyOf(d.router.nav);
  d.router.state.subscribe(st => {
    const k = keyOf(st.nav);
    if (k !== shownOn) card.hide();
    shownOn = k;
  });
  d.longPress.on((coordinate, point, stop) => {
    if ((d.router.mounted !== 'map' && d.router.mounted !== 'stop') || d.busy()) return;
    const [lon, lat] = coordinate,
      lang = d.lang();
    const place = stop ? d.placeOf(stop.placeId) : undefined;
    const named = place
      ? { name: nameFor(lang, place.name, place.nameEn), sub: tr(lang, '站牌', 'Stop') }
      : mapPointName(d.mapPlaces(), lang, lat, lon);
    const at: PlanPoint = place
      ? { kind: 'stop', name: named.name, lat: place.lat, lon: place.lon, locationId: place.id }
      : { kind: 'pin', name: named.name, lat, lon };
    const r = $('map').getBoundingClientRect();
    d.dropping();
    card.show(at, { x: r.left + point.x, y: r.top + point.y }, named.sub, matchMedia('(prefers-reduced-motion: reduce)').matches);
    d.dropped();
  });
  d.freeMove.on((_c, userInitiated = false) => void (userInitiated && card.mapMoved()));
  return card;
}
