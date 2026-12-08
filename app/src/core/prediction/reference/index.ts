/**
 * The reference predictor (#543 P.6): a small, public, deterministic implementation of the prediction contract, so the app builds and
 * runs without the production predictor. It places each bus on its route by projecting its reports onto the route shape and extrapolates
 * at a constant speed; it learns nothing and carries none of the production tuning. Its own thresholds (marked R below) were chosen
 * independently; product thresholds come from `policy.ts`. It reuses the public fleet view (`view.ts`) and next-bus policy (`next-bus.ts`).
 */
import { ClockSync } from '../../feed-clock';
import { angDiff } from '../../geometry/frame';
import type { RouteShape } from '../../geometry/route-shape';
import { ShapeProvider } from '../../geometry/shape-provider';
import type { Id, StaticIndex } from '../../types';
import type { City } from '../../../ports';
import type {
  BBox,
  FleetView,
  FleetViewOptions,
  NextBusOpts,
  NextBusResult,
  PredictOpts,
  Predictor,
  PredictorEnv,
  PredictorFactory,
  PredictorInit,
  ShapeFactory,
  ShapeSource,
} from '../contract';
import { pickNextBus, type NextBusEvidence } from '../next-bus';
import { LIVE_VIEW, NEXT_BUS } from '../policy';
import { silentPastLimit } from '../scope';
import type {
  Approach,
  ApproachOpts,
  Batch,
  BusFix,
  IngestReport,
  MatchPt,
  PatternKey,
  Prediction,
  Quality,
  RejectReason,
  SourceId,
  TimedArrivalEvidence,
  VehicleKey,
} from '../types';
import { View } from '../view';
import type { ViewHost } from '../view-host';

/** The reference's own thresholds (R): not production's. */
export const REFERENCE = {
  /** A report farther than this from the route is off it (below the 120 m detour the issue186 ride flow drives). */
  offRouteM: 100,
  /** Two reports in a row off the route make the bus off route; one is GPS jitter. */
  offRouteStreak: 2,
  /** A moving bus's reported heading must be within this of the route's direction. */
  headingDeg: 100,
  /** A bus may appear to move back this far along its route (GPS error) and still be the same pass. */
  backtrackM: 30,
  /** A report this far ahead of the source clock is rejected. */
  futureMs: 30_000,
  /** A report this far behind the bus's last place on its route starts a new pass (a new trip); less is GPS error, ignored. */
  newPassM: 500,
  /** A bus not heard from for this long is forgotten. */
  forgetMs: 900_000,
  /** Reports kept per bus. */
  keepFixes: 8,
  /** A newest report older than this is stale (the product's 90 s rule). */
  staleMs: 90_000,
  /** Along-route uncertainty: base and growth per second past the newest report. */
  sigmaBaseM: 20,
  sigmaPerS: 3,
} as const;

type Status = 'unmatched' | 'resolved' | 'offRoute' | 'unresolved';
interface Vehicle {
  key: VehicleKey;
  source: SourceId;
  fixes: BusFix[];
  matches: MatchPt[];
  pattern: PatternKey | null;
  status: Status;
  offStreak: number;
}
const defaultShapes: ShapeFactory = index => new ShapeProvider(index);

export class ReferencePredictor implements Predictor, ViewHost {
  revision = 0;
  lastInBox = 0;
  private vehicles = new Map<VehicleKey, Vehicle>();
  private clocks = new Map<SourceId, ClockSync>();
  private lastHeard = new Map<SourceId, number>();
  private refSource: SourceId | null = null;
  private subs = new Set<(ev: { revision: number; changed: VehicleKey[]; source: SourceId }) => void>();
  private shapes: ShapeSource;
  private shapeFactory: ShapeFactory = defaultShapes;
  private idx: StaticIndex;
  private readonly deviceClock: PredictorInit['clock'];
  constructor(init: PredictorInit) {
    this.deviceClock = init.clock; // not `init`: that would keep the first index alive after a refresh (#167)
    this.idx = init.index;
    this.shapes = this.shapeFactory(init.index);
  }

  // ---- index, shapes, models ----
  get index(): StaticIndex {
    return this.idx;
  }
  setIndex(index: StaticIndex) {
    this.idx = index;
    this.shapes = this.shapeFactory(index);
    for (const v of this.vehicles.values()) Object.assign(v, { matches: [], pattern: null, status: 'unmatched', offStreak: 0 });
    for (const v of this.vehicles.values()) for (const f of v.fixes) this.match(v, f);
    this.revision++;
  }
  setShapes(factory: ShapeFactory) {
    this.shapeFactory = factory;
    this.setIndex(this.idx);
  }
  shapeFor(pattern: PatternKey): RouteShape | null {
    return this.shapes.get(pattern);
  }
  /** The reference has no models to load. */
  prepare(_cities: readonly City[]) {}

  // ---- clock ----
  private clock(source: SourceId) {
    return this.clocks.get(source) ?? this.clocks.set(source, new ClockSync()).get(source)!;
  }
  sourceNow(source?: SourceId): number {
    return this.sourceAtDevice(this.deviceClock.now(), source);
  }
  sourceAtDevice(deviceMs: number, source: SourceId = this.referenceSource()): number {
    return this.clock(source).toSource(deviceMs);
  }
  clockStatus(source: SourceId = 'tpe'): { offsetMs: number | null } {
    return { offsetMs: this.clock(source).offsetMs() };
  }
  /**
   * The source whose clock the shared playback timeline follows: the current one while it is still heard from (cities differ only by feed
   * latency, so switching would jerk the timeline), else the most recently heard source with a clock.
   */
  private referenceSource(): SourceId {
    const now = this.deviceClock.now(),
      known = (s: SourceId) => this.clock(s).offsetMs() !== null;
    if (this.refSource && known(this.refSource) && now - (this.lastHeard.get(this.refSource) ?? -Infinity) <= 60_000) return this.refSource;
    let best: SourceId | null = null;
    for (const [s, t] of this.lastHeard) if (known(s) && (best === null || t > this.lastHeard.get(best)!)) best = s;
    return (this.refSource = best ?? this.refSource ?? 'tpe');
  }
  /** The reference plays at the source's now: no adaptive delay. */
  delayMs(): number {
    return 0;
  }

  // ---- ingest ----
  subscribe(fn: (ev: { revision: number; changed: VehicleKey[]; source: SourceId }) => void): () => void {
    this.subs.add(fn);
    return () => void this.subs.delete(fn);
  }
  ingest(batch: Batch): IngestReport {
    const clk = this.clock(batch.source);
    const anchor = batch.publishedAt ?? (batch.fixes.length ? Math.max(...batch.fixes.map(f => f.t)) : null);
    if (anchor !== null) {
      clk.observe(anchor, batch.receivedAt);
      this.lastHeard.set(batch.source, batch.receivedAt);
      this.referenceSource(); // the first city heard leads until it goes quiet
    }
    const now = clk.toSource(batch.receivedAt);
    const rejected: Record<RejectReason, number> = { duplicate: 0, future: 0, late: 0, jump: 0, badCoords: 0 };
    const changed = new Set<VehicleKey>();
    let accepted = 0;
    for (const f of batch.fixes) {
      const v: Vehicle = this.vehicles.get(f.vehicle) ?? {
        key: f.vehicle,
        source: f.source,
        fixes: [],
        matches: [],
        pattern: null,
        status: 'unmatched',
        offStreak: 0,
      };
      const why = gate(v, f, now);
      if (why) {
        rejected[why]++;
        continue;
      }
      this.vehicles.set(f.vehicle, v); // a bus is known by its first accepted report
      v.fixes.push(f);
      if (v.fixes.length > REFERENCE.keepFixes) v.fixes.shift();
      this.match(v, f);
      accepted++;
      changed.add(f.vehicle);
    }
    for (const [k, v] of this.vehicles)
      if (v.source === batch.source && now - v.fixes.at(-1)!.t > REFERENCE.forgetMs) this.vehicles.delete(k);
    const keys = [...changed];
    if (keys.length) {
      this.revision++;
      for (const fn of this.subs) fn({ revision: this.revision, changed: keys, source: batch.source });
    }
    return { accepted, rejected, changed: keys, offsetMs: clk.offsetMs() };
  }
  /** Places a newly accepted report on its route. */
  private match(v: Vehicle, f: BusFix) {
    const pattern: PatternKey | null = f.routeId && f.dir !== null ? `${f.routeId}:${f.dir}` : null;
    const shape = pattern && this.idx.sequences[pattern] ? this.shapeFor(pattern) : null;
    if (pattern !== v.pattern) Object.assign(v, { pattern, matches: [], offStreak: 0, status: 'unmatched' });
    if (!pattern || !shape) {
      v.status = 'unresolved';
      return;
    }
    const prev = v.matches.at(-1);
    let near = shape.project(f.lat, f.lon).filter(c => c.lateralM <= REFERENCE.offRouteM);
    if (f.azDeg !== null && (f.speedMps ?? 0) > 1)
      near = near.filter(c => Math.abs(angDiff(c.segHeading, f.azDeg!)) <= REFERENCE.headingDeg);
    if (!near.length) {
      if (++v.offStreak >= REFERENCE.offRouteStreak) v.status = 'offRoute';
      return;
    }
    v.offStreak = 0;
    let pick;
    if (prev) {
      const ahead = near.filter(c => c.s >= prev.s - REFERENCE.backtrackM);
      pick = ahead.length ? ahead.reduce((a, b) => (Math.abs(b.s - prev.s) < Math.abs(a.s - prev.s) ? b : a)) : undefined;
      if (!pick) {
        const nearest = near.reduce((a, b) => (b.lateralM < a.lateralM ? b : a));
        if (prev.s - nearest.s < REFERENCE.newPassM) return; // a little behind: GPS error, keep its place
        v.matches = []; // far behind: a new pass (or a new trip)
        pick = nearest;
      }
    } else {
      const best = near.reduce((a, b) => (b.lateralM < a.lateralM ? b : a));
      // on a route that runs both ways past this point, two passes as close as each other cannot be told apart yet
      if (near.some(c => c !== best && Math.abs(c.lateralM - best.lateralM) < 5 && Math.abs(c.s - best.s) > 200)) {
        v.status = 'unresolved';
        return;
      }
      pick = best;
    }
    const s = prev && pick.s < prev.s && v.matches.length ? prev.s : pick.s; // never backwards within a pass
    v.matches.push({ t: f.t, s, ex: pick.dx, ey: pick.dy, v: f.speedMps });
    if (v.matches.length > REFERENCE.keepFixes) v.matches.shift();
    v.status = 'resolved';
  }

  // ---- prediction ----
  predict(vehicle: VehicleKey, t?: number, o: PredictOpts = {}): Prediction | null {
    const v = this.vehicles.get(vehicle),
      n = v?.fixes.at(-1);
    if (!v || !n) return null;
    const at = t ?? this.sourceNow(v.source),
      ageMs = at - n.t;
    const shape = v.pattern ? this.shapeFor(v.pattern) : null;
    const last = v.matches.at(-1);
    const base = {
      vehicle,
      routeId: n.routeId,
      pathId: n.pathId,
      dir: n.dir,
      t: at,
      newestFixT: n.t,
      ageS: ageMs / 1000,
    };
    if (v.status !== 'resolved' || !shape || !last) {
      const quality: Quality = ageMs > REFERENCE.staleMs ? 'stale' : v.status === 'offRoute' ? 'offRoute' : 'unresolved';
      return {
        ...base,
        pattern: v.status === 'offRoute' ? v.pattern : null,
        lat: n.lat,
        lon: n.lon,
        headingDeg: n.azDeg ?? 0,
        s: null,
        offset: { x: 0, y: 0 },
        lateralM: 0,
        stopIndex: null,
        speedMps: n.speedMps ?? 0,
        sigmaM: REFERENCE.sigmaBaseM,
        quality,
      };
    }
    const horizonMs = o.horizonMs ?? LIVE_VIEW.guessAheadMs;
    const speed = speedOf(v.matches);
    let s: number, quality: Quality;
    if (at <= last.t) {
      // in the past of the newest match: between the two matches around it (clamped to the first)
      const i = v.matches.findIndex(m => m.t >= at);
      const b = v.matches[Math.max(0, i)]!,
        a = v.matches[Math.max(0, i - 1)]!;
      s = b.t > a.t ? a.s + ((b.s - a.s) * (at - a.t)) / (b.t - a.t) : b.s;
      if (o.clampPast && i <= 0) s = v.matches[0]!.s;
      quality = 'interpolated';
    } else {
      const dt = Math.min(at - last.t, horizonMs);
      s = last.s + (speed * dt) / 1000;
      quality = at - last.t > horizonMs ? 'held' : 'extrapolated';
    }
    s = Math.max(0, Math.min(shape.length, s));
    if (ageMs > REFERENCE.staleMs) quality = 'stale';
    const pt = shape.pointAt(s);
    return {
      ...base,
      pattern: v.pattern,
      lat: shape.frame.lat(pt.y),
      lon: shape.frame.lon(pt.x),
      headingDeg: pt.heading,
      s,
      offset: { x: 0, y: 0 },
      lateralM: 0,
      stopIndex: shape.stopIndexAt(s),
      speedMps: speed,
      sigmaM: REFERENCE.sigmaBaseM + (REFERENCE.sigmaPerS * Math.max(0, at - last.t)) / 1000,
      quality,
    };
  }
  positionAt(pattern: PatternKey, s: number, offset: { x: number; y: number }): { lat: number; lon: number; heading: number } | null {
    const sh = this.shapeFor(pattern);
    if (!sh) return null;
    const p = sh.pointAt(s);
    return { lat: sh.frame.lat(p.y + offset.y), lon: sh.frame.lon(p.x + offset.x), heading: p.heading };
  }
  rawFixes(vehicle: VehicleKey): readonly BusFix[] {
    return this.vehicles.get(vehicle)?.fixes ?? [];
  }
  /** Every bus it knows (diagnostics: the e2e flows). */
  vehicleKeys(): VehicleKey[] {
    return [...this.vehicles.keys()];
  }
  matchPts(vehicle: VehicleKey): readonly MatchPt[] {
    return this.vehicles.get(vehicle)?.matches ?? [];
  }

  // ---- queries ----
  private onPattern(pattern: PatternKey): Vehicle[] {
    return [...this.vehicles.values()].filter(v => v.pattern === pattern);
  }
  routeBuses(pattern: PatternKey, t?: number, o: PredictOpts = {}): Prediction[] {
    const out: Prediction[] = [];
    for (const v of this.onPattern(pattern)) {
      if (silentPastLimit(v.fixes, v.fixes.at(-1)!.t, this.sourceNow(v.source))) continue; // hidden: never shown, never picked
      const p = this.predict(v.key, t, { ...o, clampPast: true });
      if (p?.pattern === pattern) out.push(p);
    }
    return out;
  }
  busesOnPattern(pattern: PatternKey, t?: number, o: PredictOpts = {}): Prediction[] {
    return this.onPattern(pattern)
      .filter(v => v.status === 'resolved')
      .map(v => this.predict(v.key, t, o))
      .filter((p): p is Prediction => !!p && p.s !== null);
  }
  busesApproaching(locationId: Id, t?: number, o: ApproachOpts & PredictOpts = {}): Approach[] {
    const maxStops = o.maxStops ?? 8,
      maxM = o.maxMetres ?? 3000,
      passedM = o.includePassedM ?? NEXT_BUS.atStopM,
      out: Approach[] = [];
    for (const visit of this.idx.visitsByLocation[locationId] ?? []) {
      const pattern: PatternKey = `${visit.routeId}:${visit.direction}`,
        seq = this.idx.sequences[pattern],
        sh = this.shapeFor(pattern);
      if (!seq || !sh) continue;
      const stopIndex = seq.findIndex(s => s.seq === visit.seq && s.locationId === locationId);
      if (stopIndex < 0) continue;
      for (const p of this.busesOnPattern(pattern, t, o)) {
        const metresAway = sh.stopS[stopIndex]! - p.s!,
          stopsAway = stopIndex - p.stopIndex!;
        if (metresAway < -passedM || metresAway > maxM || stopsAway > maxStops) continue;
        const m = Math.max(0, metresAway);
        out.push({
          prediction: p,
          pattern,
          stopIndex,
          stopsAway,
          metresAway,
          etaFromPositionS: { lo: m / NEXT_BUS.maxMps, mid: m / 7, hi: m / 3.5 },
        });
      }
    }
    return out.sort((a, b) => a.metresAway - b.metresAway);
  }
  busesInBBox(
    b: BBox,
    t?: number,
    o: PredictOpts & { includeUnmatched?: boolean; limit?: { max: number; lat: number; lon: number } } = {},
  ): Prediction[] {
    let inBox = [...this.vehicles.values()].filter(v => {
      const n = v.fixes.at(-1)!;
      return n.lat >= b.south && n.lat <= b.north && n.lon >= b.west && n.lon <= b.east;
    });
    this.lastInBox = inBox.length;
    const lim = o.limit,
      now = t ?? this.sourceNow();
    // only buses that could be drawn compete for the cap
    if (lim && !o.includeUnmatched) inBox = inBox.filter(v => v.status === 'resolved' && !silentPastLimit(v.fixes, v.fixes.at(-1)!.t, now));
    if (lim && inBox.length > lim.max) {
      const k = Math.cos((lim.lat * Math.PI) / 180),
        d2 = (v: Vehicle) => (v.fixes.at(-1)!.lat - lim.lat) ** 2 + ((v.fixes.at(-1)!.lon - lim.lon) * k) ** 2;
      inBox = inBox.sort((x, y) => d2(x) - d2(y)).slice(0, lim.max);
    }
    return inBox.map(v => this.predict(v.key, t, o)).filter((p): p is Prediction => !!p && (p.s !== null || !!o.includeUnmatched));
  }
  nextBusToStop(pattern: PatternKey, occurrence: number, eta: TimedArrivalEvidence | null, t?: number, o: NextBusOpts = {}): NextBusResult {
    return pickNextBus(this.evidence, pattern, occurrence, eta, t, o);
  }
  private readonly evidence: NextBusEvidence = (pr => ({
    get index() {
      return pr.idx;
    },
    shapeFor: p => pr.shapeFor(p),
    sourceNow: src => pr.sourceNow(src),
    routeBuses: (p, t, o) => pr.routeBuses(p, t, o),
    reports: vehicle => {
      const v = pr.vehicles.get(vehicle),
        newest = v?.fixes.at(-1),
        m = v?.matches.at(-1);
      return v && newest ? { newest, pattern: v.pattern, lastMatch: m && { t: m.t, s: m.s } } : undefined;
    },
  }))(this);

  // ---- views ----
  view(opts: FleetViewOptions): FleetView {
    return new View(this, opts);
  }
  /** The reference has no simulator. */
  simulateFor(_owner: object, _keys: VehicleKey[] | null) {}
  feedSim(): number {
    return 0;
  }
}

/** Why a report is rejected, or null to accept it. */
function gate(v: Vehicle, f: BusFix, sourceNow: number): RejectReason | null {
  if (!Number.isFinite(f.lat) || !Number.isFinite(f.lon) || Math.abs(f.lat) > 90 || Math.abs(f.lon) > 180 || (f.lat === 0 && f.lon === 0))
    return 'badCoords';
  if (f.t > sourceNow + REFERENCE.futureMs) return 'future';
  const newest = v.fixes.at(-1);
  if (newest && f.t === newest.t) return 'duplicate';
  if (newest && f.t < newest.t) return 'late';
  return null;
}

/** Speed along the route: the newest reported speed, else over the last two matches; within [0, maxMps]. */
function speedOf(m: readonly MatchPt[]): number {
  const a = m.at(-2),
    b = m.at(-1)!;
  const v = b.v ?? (a && b.t > a.t ? ((b.s - a.s) * 1000) / (b.t - a.t) : 0);
  return Math.max(0, Math.min(NEXT_BUS.maxMps, v));
}

/** `@tpbus/predictor`'s entry: the same signature in every implementation. The reference ignores the simulator flag. */
export function createPredictor(_env: PredictorEnv): PredictorFactory {
  return { id: 'reference', create: init => new ReferencePredictor(init) };
}
