// features/plan/doors: the ways into the trip planner from a place on screen: the search bar's directions button, a stop card's, and the
// ⋯ menu's 規劃路線. The planner never opens empty when the app knows the place: the open stop, station or dropped pin fills one end. Far
// from it (or with no location) it is where the rider is going; within HERE_M it is where they start, and the search for the other end
// opens. Its own chunk, loaded with the stop data (app/bootstrap).
import { distM } from '../../core/geo';
import { nameFor, tr, type Lang } from '../../core/i18n';
import type { PlanEndpoint, PlanPoint } from '../../core/navigation';
import type { Place } from '../../core/types';
import { setButtonName } from '../../ui/button-name';
import type { Here } from './controller';

/** Within this many metres of a place the rider is there: they plan from it, not to it. */
export const HERE_M = 400;

type LatLon = { lat: number; lon: number };

/** Whether the rider is at a place: near any of its `points` (a stop's boarding sides). Not known without a location. */
export function isHere(points: readonly LatLon[], here: Here): boolean {
  return 'lat' in here && points.some(p => distM(here.lat, here.lon, p.lat, p.lon) <= HERE_M);
}

/** A stop as one end of a trip: the stop by its name, whichever side the trip uses. */
export const stopEnd = (p: Place, lang: Lang): PlanPoint => ({
  kind: 'stop',
  name: nameFor(lang, p.name, p.nameEn),
  lat: p.lat,
  lon: p.lon,
  locationId: p.id,
});

export interface PlanDoorsDeps {
  lang(): Lang;
  here(): Here;
  /** The stop on screen. */
  stop(): Place | null;
  /** The open station card's station, and the dropped pin whose card is open. */
  station(): PlanPoint | null;
  pin(): PlanPoint | null;
  placeOf(placeId: string): Place | undefined;
  /** What is over the map goes first (the menu, search, a closing sheet). */
  closeTransient(): void;
  open(to: PlanEndpoint, from: PlanEndpoint): void;
  /** Open the planner with a start, and the search for the destination over it. */
  openFrom(from: PlanEndpoint): void;
  /** The stop card's button. */
  button: HTMLElement;
}

export class PlanDoors {
  constructor(private readonly d: PlanDoorsDeps) {
    this.paint();
  }

  /** The open place (the last to open is on top: a pin or a station's card over a stop), and the points it is reached at. */
  private known(): { end: PlanPoint; points: readonly LatLon[] } | null {
    const { d } = this;
    const card = d.pin() ?? d.station();
    if (card) return { end: card, points: [card] };
    const p = d.stop();
    return p && { end: stopEnd(p, d.lang()), points: p.locations };
  }

  /** The search bar's button, 規劃路線 and the stop card's button. */
  plan(): void {
    const { d } = this;
    const at = this.known(); // before anything closes
    d.closeTransient();
    if (at && !isHere(at.points, d.here())) return d.open(at.end, { kind: 'you' });
    d.openFrom(at?.end ?? { kind: 'you' });
  }

  /** A stop row's directions button in search. */
  toStop(placeId: string): void {
    const p = this.d.placeOf(placeId);
    if (p) this.d.open(stopEnd(p, this.d.lang()), { kind: 'you' });
  }

  /** The stop card's button says which end the stop will be. Called as the stop, the location or the language changes. */
  paint(): void {
    const { d } = this;
    const p = d.stop();
    if (!p) return;
    const name = isHere(p.locations, d.here())
      ? tr(d.lang(), '從這裡出發', 'Plan from here')
      : tr(d.lang(), '到這裡的路線', 'Routes to here');
    if (d.button.title === name) return;
    d.button.title = name;
    setButtonName(d.button, name);
  }
}
