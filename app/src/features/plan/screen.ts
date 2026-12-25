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
import { tripEnd } from '../../core/planner/poles';
import type { PlanSheetView } from './view';
import type { TripController } from '../trip/controller';
import type { TripView } from '../trip/model';
import type { TripSheetView } from '../trip/view';
import { currentBus, remainingLegs, street } from '../../core/trip/trip';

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
  /** Take a replaced trip's screens out of the history. */
  dropTrip(trip: number): void;
  /** Back out of the planner. */
  back(): void;
  /** Show the running trip again: back to it where it is just beneath, else `frame` over what is on screen (Back returns there). */
  openTrip(frame: PlanFrame): void;
  /** The planner with a new plan, over what is on screen (Back returns there). */
  openPlan(frame: Omit<PlanFrame, 'camera'>): void;
}

export class PlanScreen {
  private unsub: (() => void) | null = null;
  /** What this screen shows; null: another screen is up (with the trip's pill over it, while one runs). */
  private showing: 'plan' | 'trip' | null = null;
  /** The last trip started: its number, its plan (the planner may show another one meanwhile) and its frame. */
  private started: { id: number; plan: PlanView; frame: PlanFrame | null } | null = null;
  private shapes = new Map<string, RoadBundle | null>();
  private loading = new Set<string>();
  /** The shape (optionShape) of the option the map was last framed on. */
  private framedKey: string | null = null;
  private tripFramed: string | null = null;
  /** The trip's ends the map was last framed on before there was a plan. */
  private endsKey: string | null = null;

  constructor(private readonly d: PlanScreenDeps) {
    d.tripView.again = () => this.planFromHere();
    d.tripView.open = () => this.openTrip();
  }

  /** Back to the running trip (its pill, a tap on its alert's notification). */
  openTrip(): void {
    if (this.d.trip.active && !this.showsTrip && this.started?.frame) this.d.openTrip(this.started.frame);
  }

  /** The number of the last trip started. */
  get tripId(): number {
    return this.started?.id ?? 0;
  }

  /** The sheet follows the started trip (not a plan). */
  get showsTrip(): boolean {
    return this.showing === 'trip';
  }

  /** Mount `frame`: plan again (the time and live arrivals have moved on), keeping the option it showed; or follow the started trip. */
  apply(frame: PlanFrame): void {
    const d = this.d;
    this.unsub?.();
    this.framedKey = null;
    this.endsKey = null;
    // A frame of an earlier trip in the history shows its plan, not the trip that runs now.
    if (frame.trip !== undefined && frame.trip === this.started?.id && d.trip.active) {
      const focused = d.view.focused;
      this.showTrip(frame.detent);
      if (focused) d.tripView.focus();
      return;
    }
    this.showing = 'plan';
    d.tripView.hidden = true;
    d.view.hidden = false;
    d.showSheet(frame.detent);
    const plan = d.controller.view.subscribe(v => this.render(v));
    const pill = this.pillAway(false, true);
    this.unsub = () => (plan(), pill?.());
    void d.controller.start(tripOf(frame), frame.selectedKey);
    this.render(d.controller.view.get());
  }

  /** Change the trip in place (no history: Back still leaves the planner) and plan it. */
  private replanWith(trip: PlanTrip): void {
    this.framedKey = null;
    this.endsKey = null;
    this.d.updateFrame(f => ({
      ...f,
      origin: trip.from,
      destination: trip.to,
      departAt: trip.departAt,
      arrive: trip.arrive,
      selectedKey: null,
    }));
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

  /** Leave at `ms`, or with `arrive` be there by then; null: leave now. */
  setDepartAt(ms: number | null, arrive = false): void {
    this.replanWith({ ...this.d.controller.view.get().trip, departAt: ms, arrive: arrive && ms !== null ? true : undefined });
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
    this.unsub?.();
    if (this.started) d.dropTrip(this.started.id);
    const started = (this.started = { id: (this.started?.id ?? 0) + 1, plan: v, frame: null as PlanFrame | null });
    this.showing = 'trip';
    const to = v.trip.to;
    const place = to?.kind === 'place' && to.poiId ? { place: true } : {}; // not an address: its point is the door
    d.trip.start({ name: v.to.name, lat: v.to.lat, lon: v.to.lon, ...tripEnd(d.index(), to), ...place }, it, {
      steps: (itinerary, lang, fromYou) => d.controller.stepsOf(itinerary, lang, this.tripPlan(started.plan), fromYou),
      ...(now
        ? {}
        : {
            arm: { origin: v.from ? { lat: v.from.lat, lon: v.from.lon } : null, departAt: v.trip.arrive ? it.departAt : v.trip.departAt },
          }),
    });
    d.updateFrame(f => (started.frame = { ...f, trip: started.id, selectedKey: sel.row.key, detent: 'half' }));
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
    const plan = this.tripPlan();
    this.leaveTrip();
    this.render(this.d.controller.view.get());
    this.d.back();
    // Still here after a visit elsewhere, which dropped the plan: plan it again.
    if (this.showing && this.d.controller.view.get().status === 'idle') void this.d.controller.start(plan.trip);
  }

  /** The trip ended by itself: away from it, only its pill goes. */
  tripEnded(): void {
    if (this.showsTrip) this.endTrip();
  }

  /** The plan the trip was started from: the planner's own while it still has it. */
  private tripPlan(plan = this.started!.plan): PlanView {
    const now = this.d.controller.view.get();
    return now.trip === plan.trip ? now : this.d.controller.renamed(plan);
  }

  /**
   * Plan to the trip's place from where the rider is, leaving now. While its last bus or train may still come, the trip goes on under
   * the new plan (Back or its pill returns to it) until another one is started; once that is missed, the trip is over.
   */
  private planFromHere(): void {
    const { to } = this.tripPlan().trip;
    if (this.d.trip.view.get()?.now.kind !== 'missed')
      return this.d.openPlan({ kind: 'plan', origin: { kind: 'you' }, destination: to, departAt: null, selectedKey: null, detent: 'half' });
    const focused = this.d.tripView.focused;
    this.leaveTrip();
    this.replanWith({ from: { kind: 'you' }, to, departAt: null });
    if (focused) this.d.view.focusEnd('from');
  }

  private leaveTrip(): void {
    const d = this.d;
    d.trip.end();
    d.updateFrame(({ trip: _, ...f }) => f);
    this.unsub?.();
    this.showing = 'plan';
    d.tripView.hidden = true;
    d.view.hidden = false;
    this.unsub = d.controller.view.subscribe(v => this.render(v));
  }

  private showTrip(detent: Detent): void {
    const d = this.d;
    this.showing = 'trip';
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
    const plan = this.tripPlan(),
      atStart = rest.legs.length === s.itinerary.legs.length && s.stage !== 'ride' && s.stage !== 'getOff';
    d.writeLegs([...lines, ...optionMarks(rest, d.index(), d.lang()), ...endMarks(atStart ? plan.from : null, s.destination)]);
    // Frame "now" once per stage: the walk and the start of the ride while walking or waiting, the ride while riding.
    const key = `${s.stage}:${s.bus}`;
    if (this.tripFramed !== key && lines.length) {
      this.tripFramed = key;
      const riding = s.stage === 'ride' || s.stage === 'getOff';
      const board = s.stage === 'walk' && s.last ? currentBus(s) : null;
      // To the stop: the rider and the stop (a station: its exit too), close enough to see which side of the road it is.
      if (board) {
        const at = street(board.from);
        d.frame(
          [s.last!, at, board.from].map(p => [p.lon, p.lat] as const),
          d.detent(),
          WALK_ZOOM,
        );
        return;
      }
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

  /** Another screen is shown. A running trip goes on: its pill, over that screen, is the way back to it. Its ✕, another Start, arriving or its time limit ends it. */
  release(): void {
    const d = this.d;
    this.unsub?.();
    this.unsub = null;
    this.showing = null;
    d.controller.release();
    d.view.reset();
    d.writeLegs([]);
    d.view.hidden = true;
    const focused = d.tripView.focused;
    d.tripView.hidden = true;
    this.unsub = this.pillAway(focused);
  }

  /** The running trip's pill over another screen, or over a plan, kept up to date until the function it gives is called; null with no trip. */
  private pillAway(focused = false, overPlan = false): (() => void) | null {
    const d = this.d;
    if (!d.trip.active) return null;
    const stop = d.trip.view.subscribe(v => d.tripView.away(v, d.lang(), false, overPlan));
    d.tripView.away(d.trip.view.get(), d.lang(), focused, overPlan);
    return stop;
  }

  private render(v: PlanView): void {
    const d = this.d;
    d.view.render(v, d.lang());
    // A chosen time that passed became now: keep the frame in step, so Back returns to the same trip.
    if (v.status !== 'idle')
      d.updateFrame(f =>
        f.departAt === v.trip.departAt && f.arrive === v.trip.arrive ? f : { ...f, departAt: v.trip.departAt, arrive: v.trip.arrive },
      );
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
        if (this.showsTrip) this.renderTrip(this.d.trip.view.get());
        else if (this.showing) this.render(this.d.controller.view.get());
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
/** Walking to a stop: no closer than this, however near it is. */
const WALK_ZOOM = 17;

const tripOf = (f: PlanFrame): PlanTrip => ({
  from: f.origin,
  to: f.destination,
  departAt: f.departAt,
  ...(f.arrive ? { arrive: f.arrive } : {}),
});
