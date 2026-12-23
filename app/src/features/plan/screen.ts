// features/plan/screen: the journey planner as a navigation destination (`plan` frames). Tapping a place opens it (Ryan's design of
// 2026-12-11): the sheet at about half height with the route options, and the options' lines on the map, the one shown strong and the
// others faint. The session is the headless PlanController; the page's sheet chrome, camera and road shapes come in through Deps.
import type { RoadBundle } from '../../core/geometry/roadshapes';
import type { Lang } from '../../core/i18n';
import type { Detent, PlanEndpoint, PlanFrame } from '../../core/navigation';
import type { StaticIndex } from '../../core/types';
import type { SemanticHighlight } from '../../renderer-api';
import type { PlanController, PlanTrip, PlanView } from './controller';
import { endMarks, farYouEnd, optionLines, optionMarks, optionShape } from './model';
import { stationEnd } from '../../core/planner/router';
import type { PlanSheetView } from './view';
import type { TripController } from '../trip/controller';
import type { TripView } from '../trip/model';
import type { TripSheetView } from '../trip/view';
import { remainingLegs } from '../../core/trip/trip';

export interface PlanScreenDeps {
  controller: PlanController;
  view: PlanSheetView;
  /** The active trip (features/trip): Start hands the shown option to it, and the sheet follows the trip. */
  trip: TripController;
  tripView: TripSheetView;
  lang(): Lang;
  index(): StaticIndex;
  /** A source's road shapes (services/geo-bundles `cityShapes`). */
  shapes(source: string): Promise<RoadBundle | null>;
  /** The trip on the map: the options' lines, and the marks of the shown one's stops and of the trip's ends. */
  writeLegs(legs: readonly SemanticHighlight[]): void;
  /** Show the sheet with the planner in it, at `detent`. */
  showSheet(detent: Detent): void;
  /** Frame these lon/lat points in the map above the sheet (`maxZoom`: no closer than this, for a single point). */
  frame(points: readonly (readonly [number, number])[], detent: Detent, maxZoom?: number): void;
  /** Record the shown option in the current frame (no history). */
  updateFrame(fn: (f: PlanFrame) => PlanFrame): void;
  /**
   * The detent to fit for: the one the planner's sheet rests at, is moving to, or comes back to when the trip-end picker closes (a fit for
   * the height it is passing through leaves the trip under the sheet). Half for the full sheet, which leaves no map to fit in.
   */
  detent(): Detent;
  /** Back out of the planner. */
  back(): void;
}

export class PlanScreen {
  private unsub: (() => void) | null = null;
  private shapes = new Map<string, RoadBundle | null>();
  private loading = new Set<string>();
  /** The shape (optionShape) of the option the map was last framed on. */
  private framedKey: string | null = null;
  private tripFramed: string | null = null;
  /** The trip's ends the map was last framed on before there was a plan. */
  private endsKey: string | null = null;

  constructor(private readonly d: PlanScreenDeps) {
    d.tripView.again = () => this.planFromHere();
  }

  /** Mount `frame`: plan again (the time and live arrivals have moved on), keeping the option it showed; or follow the started trip. */
  apply(frame: PlanFrame): void {
    const d = this.d;
    this.unsub?.();
    this.framedKey = null;
    this.endsKey = null;
    if (frame.trip && d.trip.active) return this.showTrip(frame.detent);
    d.tripView.hidden = true;
    d.view.hidden = false;
    d.showSheet(frame.detent);
    this.unsub = d.controller.view.subscribe(v => this.render(v));
    void d.controller.start(tripOf(frame), frame.selectedKey);
    this.render(d.controller.view.get());
  }

  /** Change the trip in place (no history: Back still leaves the planner) and plan it. */
  private replanWith(trip: PlanTrip): void {
    this.framedKey = null;
    this.endsKey = null;
    this.d.updateFrame(f => ({ ...f, origin: trip.from, destination: trip.to, departAt: trip.departAt, selectedKey: null }));
    void this.d.controller.start(trip);
  }

  /** Set one end of the trip (the picker, a dropped pin). */
  setEnd(end: 'from' | 'to', e: PlanEndpoint): void {
    const t = this.d.controller.view.get().trip;
    this.replanWith(end === 'from' ? { ...t, from: e } : { ...t, to: e });
  }

  swap(): void {
    const t = this.d.controller.swapped();
    if (t) this.replanWith(t);
  }

  setDepartAt(ms: number | null): void {
    this.replanWith({ ...this.d.controller.view.get().trip, departAt: ms });
  }

  /** Plan the same trip again (重新規劃, a new fix after 開啟定位). */
  replan(): void {
    this.replanWith(this.d.controller.view.get().trip);
  }

  /** A new fix: say so if the rider has moved off a plan from "your location"; plan if the planner was waiting for one. */
  fixChanged(fix: { lat: number; lon: number }): void {
    const v = this.d.controller.view.get();
    if (v.status === 'blocked' && (v.problem === 'noLocation' || v.problem === 'locationDenied')) return this.replan();
    if (this.d.controller.movedFrom(fix) && v.notice?.kind !== 'moved') this.d.controller.notify({ kind: 'moved' });
  }

  /** The app is visible again (back from the maps app): refresh an old plan, keeping the option shown. */
  resume(): void {
    void this.d.controller.refresh();
  }

  /**
   * Start: the shown option becomes the trip, and the sheet follows it (Ryan's v2 design: only "now"). Always accepted: a trip from the
   * rider's own location, leaving now, is guided at once; one from somewhere else or for later is armed (its detail, with the first
   * ride's live times) and starts guiding by itself once the rider is in position. False only with no option to start.
   */
  startTrip(): boolean {
    const d = this.d;
    const v = d.controller.view.get();
    const sel = d.controller.selected();
    // Start commits to the option shown: it becomes the rider's choice, and Back from the trip comes back to it.
    if (sel) this.select(sel.row.key);
    if (!sel || !v.to) return false;
    const now = v.from?.you && v.trip.departAt === null;
    const it = sel.itinerary;
    d.trip.start({ name: v.to.name, lat: v.to.lat, lon: v.to.lon, ...stationEnd(v.trip.to) }, it, {
      steps: (itinerary, lang, fromYou) => d.controller.stepsOf(itinerary, lang, undefined, fromYou),
      ...(now ? {} : { arm: { origin: v.from ? { lat: v.from.lat, lon: v.from.lon } : null, departAt: v.trip.departAt } }),
    });
    d.updateFrame(f => ({ ...f, trip: true, selectedKey: sel.row.key }));
    this.unsub?.();
    this.showTrip('half');
    return true;
  }

  /** "Start now" on an armed trip. */
  startNow(): void {
    this.d.trip.startNow();
  }

  /**
   * The trip ended by itself (arrived) or by ✕: the planner's sheet comes back (in case Back only closes something on top, such as a
   * card), then Back leaves the planner.
   */
  endTrip(): void {
    this.leaveTrip();
    this.render(this.d.controller.view.get());
    this.d.back();
  }

  /** The trip's last train or bus is missed: end it, and plan to the same place from where the rider is, leaving now. */
  private planFromHere(): void {
    this.leaveTrip();
    this.replanWith({ from: { kind: 'you' }, to: this.d.controller.view.get().trip.to, departAt: null });
  }

  private leaveTrip(): void {
    const d = this.d;
    d.trip.end();
    d.updateFrame(f => ({ ...f, trip: false }));
    this.unsub?.();
    d.tripView.hidden = true;
    d.view.hidden = false;
    this.unsub = d.controller.view.subscribe(v => this.render(v));
  }

  private showTrip(detent: Detent): void {
    const d = this.d;
    this.tripFramed = null;
    d.view.hidden = true;
    d.tripView.hidden = false;
    d.showSheet(detent);
    this.unsub = d.trip.view.subscribe(v => this.renderTrip(v));
    this.renderTrip(d.trip.view.get());
  }

  private renderTrip(v: TripView | null): void {
    const d = this.d;
    d.tripView.render(v, d.lang());
    const s = d.trip.trip;
    if (!v || !s) return d.writeLegs([]);
    const rest = { ...s.itinerary, legs: remainingLegs(s) };
    const lines = optionLines(rest, d.index(), key => this.lookup(key), true).map(h => ({ ...h, id: `trip-${h.id}` }));
    // The start only until it is behind the rider: with the first leg gone, its ring would stand alone.
    const plan = d.controller.view.get(),
      atStart = rest.legs.length === s.itinerary.legs.length && s.stage !== 'ride' && s.stage !== 'getOff';
    d.writeLegs([...lines, ...optionMarks(rest, d.index(), d.lang()), ...endMarks(atStart ? plan.from : null, s.destination)]);
    // Frame "now" once per stage: the walk and the start of the ride while walking or waiting, the ride while riding.
    const key = `${s.stage}:${s.bus}`;
    if (this.tripFramed !== key && lines.length) {
      this.tripFramed = key;
      const riding = s.stage === 'ride' || s.stage === 'getOff';
      const pts = riding ? lines[0]!.points : lines.slice(0, 2).flatMap((l, i) => (i === 0 ? l.points : l.points.slice(0, 12)));
      // Armed: the trip's start, not the rider (who may be anywhere, even in another city).
      const here = s.last && s.stage !== 'armed' ? [[s.last.lon, s.last.lat] as const] : [];
      d.frame([...pts, ...here], d.detent());
    }
  }

  private lookup(key: string) {
    const source = key.slice(0, key.indexOf(':'));
    const bundle = this.shapes.get(source);
    if (bundle === undefined) this.loadShapes(source);
    return bundle?.patterns[key];
  }

  select(key: string): void {
    this.d.controller.select(key);
    this.d.updateFrame(f => ({ ...f, selectedKey: key }));
  }

  /** The language changed. */
  relabel(): void {
    this.d.controller.relabel();
    this.d.trip.relabel();
  }

  release(): void {
    this.unsub?.();
    this.unsub = null;
    this.d.controller.release();
    this.d.view.reset();
    // The trip lives on this screen until it has a surface of its own elsewhere (the journey bar, the lock screen): leaving it ends it.
    if (this.d.trip.active) this.d.trip.end();
    this.d.writeLegs([]);
    this.d.view.hidden = true;
    this.d.tripView.hidden = true;
  }

  private render(v: PlanView): void {
    const d = this.d;
    d.view.render(v, d.lang());
    // A chosen time that passed became now: keep the frame in step, so Back returns to the same trip.
    if (v.status !== 'idle') d.updateFrame(f => (f.departAt === v.trip.departAt ? f : { ...f, departAt: v.trip.departAt }));
    if (!v.plan) {
      d.writeLegs(endMarks(v.from, v.to));
      return this.frameEnds(v);
    }
    const index = d.index();
    const lookup = (key: string) => this.lookup(key);
    const legs: SemanticHighlight[] = [];
    let selectedPoints: (readonly [number, number])[] = [];
    v.itineraries.forEach((it, i) => {
      const selected = v.rows[i]?.key === v.selectedKey;
      const lines = optionLines(it, index, lookup, selected).map(h => ({ ...h, id: `plan-${i}-${h.id}` }));
      if (selected) selectedPoints = lines.flatMap(l => l.points);
      // The one shown last, so it draws over the others.
      if (selected) legs.push(...lines);
      else legs.unshift(...lines);
    });
    const shown = v.itineraries.find((_, i) => v.rows[i]?.key === v.selectedKey);
    d.writeLegs([...legs, ...(shown ? optionMarks(shown, index, d.lang()) : []), ...endMarks(v.from, v.to)]);
    // Frame the shown option once per option (not on the live pass's redraw, which would move the map under the rider's thumb).
    if (v.selectedKey && optionShape(v.selectedKey) !== this.framedKey && v.from && v.to) {
      this.framedKey = optionShape(v.selectedKey);
      d.frame([...selectedPoints, [v.from.lon, v.from.lat], [v.to.lon, v.to.lat]], d.detent());
    }
  }

  /**
   * No plan yet: one end set (a just-placed pin, a chosen place), the map goes to it at street zoom, so it stays in view; both set
   * while planning, the map fits the two. Once per change of the ends, so the rider can move the map meanwhile; never after an option
   * was framed (a refresh plans again with the same ends, and must not move the map under the rider's thumb).
   */
  private frameEnds(v: PlanView): void {
    if (this.framedKey !== null) return;
    // The resolved ends (your location included) once both are known; before that, the trip's ends that have a point of their own.
    // With your location far outside the area: the other end alone (both together framed whatever lies between, an unrelated place).
    const far = farYouEnd(v.from, v.to);
    const ends =
      v.from && v.to
        ? far
          ? [far === 'from' ? v.to : v.from]
          : [v.from, v.to]
        : [v.trip.from, v.trip.to].flatMap(e => (e && e.kind !== 'you' ? [e] : []));
    const key = ends.map(e => `${e.lat.toFixed(5)},${e.lon.toFixed(5)}`).join('|');
    if (!ends.length || key === this.endsKey) return;
    this.endsKey = key;
    this.d.frame(
      ends.map(e => [e.lon, e.lat] as const),
      this.d.detent(),
      ends.length === 1 ? END_ZOOM : undefined,
    );
  }

  private loadShapes(source: string): void {
    if (this.loading.has(source)) return;
    this.loading.add(source);
    void this.d.shapes(source).then(
      b => {
        this.shapes.set(source, b);
        this.loading.delete(source);
        if (!this.unsub) return;
        if (this.d.trip.active) this.renderTrip(this.d.trip.view.get());
        else this.render(this.d.controller.view.get());
      },
      () => {
        this.shapes.set(source, null);
        this.loading.delete(source);
      },
    );
  }
}

/** A single end of the trip: close enough to read the streets around it (z15–16). */
const END_ZOOM = 15.5;

const tripOf = (f: PlanFrame): PlanTrip => ({ from: f.origin, to: f.destination, departAt: f.departAt });
