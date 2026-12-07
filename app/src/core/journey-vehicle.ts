// Which bus the rider is on (journey mode, #343): the bus of the ride's route and direction whose live reports keep landing where the
// rider was at the same moment, while the rider moves. Once that is clear the journey bar shows its plate (`EAL-2092`); a wrong plate
// would be worse than none, so bunched buses, a rider standing still, or a report that contradicts show nothing. Pure: the caller feeds
// it the rider's fixes and the feed's batches.
//
// A report is compared with the rider's position at the report's own time (interpolated between the rider's fixes, on the device clock
// via the feed's clock offset), never with where the rider is now: the feed lags by up to a minute, and a bus moves far in that time.
import { distM } from './geo';
import { ClockSync } from './feed-clock';
import type { Batch, SourceId, VehicleKey } from './prediction/types';
import type { Direction, Id } from './types';

export const VEHICLE_MATCH = {
  /** A report this close to where the rider was at its time agrees. */
  nearM: 60,
  /** A report this far contradicts (the candidate is dropped; a shown plate after two in a row). */
  farM: 250,
  /** Another bus of the route this close to the rider at the same poll makes it ambiguous (bunched buses): no evidence either way. */
  rivalM: 150,
  /** Agreeing reports before the plate shows, the time they span, and how far the rider moved over them. */
  reports: 3,
  spanMs: 40_000,
  movedM: 200,
  /** Rider fixes this accurate or better are used. */
  riderAccuracyM: 35,
  /** Two rider fixes this close in time place the rider between them; a single fix this close places the rider at it. */
  bracketMs: 8_000,
  nearestMs: 3_000,
  /** Rider fixes kept. */
  keepMs: 240_000,
  /** The feed is worth polling once the rider has moved this far within this window (not while waiting at the stop). */
  movingM: 100,
  movingWindowMs: 60_000,
  /** Polls before giving up on a ride that names no bus (about five minutes of riding at 15 s; each poll is a city's whole feed, ~50 KB). */
  maxPolls: 20,
} as const;

/** The plate as the feed spells it, without the source namespace (`tpe:EAL-2092` → `EAL-2092`). */
export const journeyPlate = (vehicle: VehicleKey): string => vehicle.slice(vehicle.indexOf(':') + 1);

/**
 * The plate kept across a reload or relaunch of the app (the matcher lives in memory). `heldAt`: when the app last held it while running
 * (device clock). Kept per ride, so it never carries over to another one.
 */
export interface SavedJourneyPlate {
  sessionId: string;
  vehicle: VehicleKey;
  heldAt: number;
}

export const PLATE_RESTORE = {
  /** A plate held this recently (a reload, an over-the-air update, a quick relaunch) shows again at once. */
  shownWithinMs: 2 * 60_000,
  /** A held time this far ahead of the clock means the clock moved. */
  clockSlackMs: 60_000,
} as const;

/**
 * How a saved plate comes back for ride `sessionId`: shown at once after a short gap; after a longer one, or with a held time that can't be
 * trusted, only once one fresh report of that bus lands where the rider was (`JourneyVehicleMatcher.restore`). Null for another ride or a
 * malformed value.
 */
export function restoredPlate(saved: unknown, sessionId: string, now: number): { vehicle: VehicleKey; shown: boolean } | null {
  if (!saved || typeof saved !== 'object') return null;
  const s = saved as Partial<SavedJourneyPlate>;
  if (s.sessionId !== sessionId || typeof s.vehicle !== 'string' || !/^(tpe|ntpc):./.test(s.vehicle)) return null;
  const heldAt = typeof s.heldAt === 'number' && Number.isFinite(s.heldAt) ? s.heldAt : null;
  const shown = heldAt !== null && heldAt <= now + PLATE_RESTORE.clockSlackMs && now - heldAt <= PLATE_RESTORE.shownWithinMs;
  return { vehicle: s.vehicle as VehicleKey, shown };
}

interface Point {
  lat: number;
  lon: number;
}
interface Sample extends Point {
  at: number;
}

export class JourneyVehicleMatcher {
  private samples: Sample[] = [];
  private clocks = new Map<SourceId, ClockSync>();
  private seen = new Map<VehicleKey, number>();
  private candidate: { vehicle: VehicleKey; agreed: Sample[] } | null = null;
  private matched: VehicleKey | null = null;
  /** A plate restored after a long gap: one fresh agreeing report names it again (`restore`). */
  private returning: VehicleKey | null = null;
  private misses = 0;
  private polls = 0;

  constructor(
    readonly routeId: Id,
    readonly direction: Direction,
  ) {}

  /** The bus the rider is on, once the evidence is clear. */
  get vehicle(): VehicleKey | null {
    return this.matched;
  }

  /**
   * The bus this ride had named before the app reloaded or relaunched (`restoredPlate`). `shown`: named again at once. Otherwise the rider
   * may have changed buses while nothing watched: it is named again only by one fresh report of it where the rider was, with no other bus
   * of the route near (instead of the usual three), and a report of it far from the rider forgets it.
   */
  restore(vehicle: VehicleKey, shown: boolean): void {
    if (this.matched) return;
    if (shown) this.matched = vehicle;
    else this.returning = vehicle;
  }

  /** One of the rider's own fixes (device clock). Inaccurate or out-of-order fixes are ignored. */
  rider(fix: { lat: number; lon: number; at: number; accuracy?: number | null }): void {
    if (!Number.isFinite(fix.lat) || !Number.isFinite(fix.lon) || !Number.isFinite(fix.at)) return;
    if (fix.accuracy != null && !(fix.accuracy <= VEHICLE_MATCH.riderAccuracyM)) return;
    const last = this.samples.at(-1);
    if (last && fix.at <= last.at) return;
    this.samples.push({ lat: fix.lat, lon: fix.lon, at: fix.at });
    while (this.samples.length && fix.at - this.samples[0]!.at > VEHICLE_MATCH.keepMs) this.samples.shift();
  }

  /**
   * Worth fetching the feed: no plate yet, the rider has been moving (a bus waiting at the stop beside the rider proves nothing), and the
   * ride has not used up its polls.
   */
  wantsReports(now: number): boolean {
    if (this.matched || this.polls >= VEHICLE_MATCH.maxPolls) return false;
    const recent = this.samples.filter(s => now - s.at <= VEHICLE_MATCH.movingWindowMs && s.at <= now + 1000);
    if (recent.length < 2) return false;
    const a = recent[0]!,
      b = recent.at(-1)!;
    return distM(a.lat, a.lon, b.lat, b.lon) >= VEHICLE_MATCH.movingM;
  }

  /** One poll of the live feed. Returns whether the matched bus changed. */
  batch(b: Batch): boolean {
    if (!this.matched) this.polls++;
    const clock = this.clocks.get(b.source) ?? this.clocks.set(b.source, new ClockSync()).get(b.source)!;
    if (b.publishedAt !== null) clock.observe(b.publishedAt, b.receivedAt);
    const offset = clock.offsetMs() ?? 0;
    const before = this.matched;
    const placed: { vehicle: VehicleKey; d: number; rider: Sample; fresh: boolean }[] = [];
    for (const f of b.fixes) {
      if (f.routeId !== this.routeId || f.dir !== this.direction || f.status === 'endingDuty') continue;
      const at = f.t + offset; // the report's time on the device clock
      const rider = this.riderAt(at);
      const fresh = this.seen.get(f.vehicle) !== f.t;
      this.seen.set(f.vehicle, f.t);
      if (rider) placed.push({ vehicle: f.vehicle, d: distM(rider.lat, rider.lon, f.lat, f.lon), rider, fresh });
    }
    for (const p of placed) {
      if (!p.fresh || p.d <= VEHICLE_MATCH.farM) continue;
      if (p.vehicle === this.candidate?.vehicle) this.candidate = null;
      if (p.vehicle === this.returning) this.returning = null;
      if (p.vehicle === this.matched && ++this.misses >= 2) {
        this.matched = null;
        this.misses = 0;
      }
    }
    const near = placed.filter(p => p.d <= VEHICLE_MATCH.nearM);
    const rivals = placed.filter(p => p.d <= VEHICLE_MATCH.rivalM);
    const only = near.length === 1 && rivals.length === 1 ? near[0]! : null;
    if (only?.fresh) {
      if (only.vehicle === this.matched) this.misses = 0;
      if (this.candidate?.vehicle !== only.vehicle) this.candidate = { vehicle: only.vehicle, agreed: [] };
      this.candidate.agreed.push(only.rider);
      if (!this.matched && (only.vehicle === this.returning || this.convincing(this.candidate.agreed))) {
        this.matched = only.vehicle;
        this.returning = null;
        this.misses = 0;
      }
    }
    return this.matched !== before;
  }

  private convincing(agreed: Sample[]): boolean {
    if (agreed.length < VEHICLE_MATCH.reports) return false;
    const a = agreed[0]!,
      b = agreed.at(-1)!;
    return b.at - a.at >= VEHICLE_MATCH.spanMs && distM(a.lat, a.lon, b.lat, b.lon) >= VEHICLE_MATCH.movedM;
  }

  /** Where the rider was at device time `at`: between the two fixes around it, or at a fix right beside it; null when unknown. */
  private riderAt(at: number): Sample | null {
    const s = this.samples;
    let i = 0;
    while (i < s.length && s[i]!.at < at) i++;
    const after = s[i],
      before = i > 0 ? s[i - 1] : undefined;
    if (after && after.at === at) return after;
    if (before && after && after.at - before.at <= VEHICLE_MATCH.bracketMs) {
      const k = (at - before.at) / (after.at - before.at);
      return { lat: before.lat + (after.lat - before.lat) * k, lon: before.lon + (after.lon - before.lon) * k, at };
    }
    if (before && at - before.at <= VEHICLE_MATCH.nearestMs) return { ...before, at };
    if (after && after.at - at <= VEHICLE_MATCH.nearestMs) return { ...after, at };
    return null;
  }
}
