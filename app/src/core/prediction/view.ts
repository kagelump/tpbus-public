// What a renderer draws: one shared playback clock for every bus in view, plus per-bus smoothing so a revised prediction never makes a bus
// jump or reverse. A renderer calls `frame()` on its own animation tick; the predictor itself has no timers.
import { angDiff, clamp } from '../geometry/frame';
import { CONVOY, capAlong, mergeOrder, reorder, type ConvoyIn, type ConvoyState } from './convoy';
import type { ViewHost } from './view-host';
import { hideLimitS, liveNowOf, Scope, type ScopeSpec } from './scope';
import type { Id } from '../types';
import type { PatternKey, Prediction, VehicleKey } from './types';
import type { RouteShape } from '../geometry/route-shape';

export type { FleetViewOptions as ViewOptions } from './contract';
export type { DrawnBus } from './contract';
import type { DrawnBus, FleetView, FleetViewOptions as ViewOptions } from './contract';
export const VIEW = {
  /** Membership is re-judged at least this often even with no new data, so buses whose feed went quiet still go stale and leave. */ rescopeMs: 1000,
  tauMs: 1500,
  snapM: 150,
  fadeMs: 600,
  /** A bus hidden for its silence (past its hide limit, scope.ts) fades out this fast, and in again this fast if it reports again. */ hideFadeMs: 250,
  /** How long a hidden bus is remembered for that quick fade in. */ hiddenMemoryMs: 600_000,
  gapMs: 2000,
  turnDegPerS: 120,
  /** Fastest a bus may visibly move while absorbing a correction, on top of its own speed. */ catchUpMps: 12,
};

interface St {
  prevS: number | null;
  dispS: number | null;
  off: { x: number; y: number } | null;
  hdg: number | null;
  fade: number;
  leaving: boolean;
  /** Fading at VIEW.hideFadeMs: out for its silence, or back in after it. */
  quick: boolean;
  last: DrawnBus | null;
}

export class View implements FleetView {
  private scope: Scope;
  private st = new Map<VehicleKey, St>();
  private convoys = new Map<string, ConvoyState>();
  private tPlay: number | null = null;
  private lastDev: number | null = null;
  private lastPredRev = -1;
  private lastScopeAt = -Infinity;
  private memberKey = '';
  private members: { vehicle: VehicleKey; locationId: Id | '' }[] = [];
  /** Buses hidden for their silence, by when (device ms): one that reports again fades back in quickly. */
  private hidden = new Map<VehicleKey, number>();
  /** Bumps whenever new data arrived or the set of buses changed: renderers rebuild trails and labels only then. */
  revision = 0;
  /** How many times a bus has been re-placed (faded out and in) because a correction was too big to glide; a measure of visible popping. */
  snaps = 0;
  constructor(
    private p: ViewHost,
    private o: ViewOptions,
  ) {
    this.scope = new Scope(p, o.scope);
    // Before the first scope query: that query turns patterns hot, which replays their buses' stored reports, and with the default (every
    // bus simulated) the whole replay would go through the simulator in one frame. The members are added once they are known.
    p.simulateFor(this, []);
  }
  /** The bus this view never hides for its silence (the ridden one), or null. */
  pin(vehicle: VehicleKey | null) {
    if (this.scope.pinned === vehicle) return;
    this.scope.pinned = vehicle;
    this.invalidateScope();
  }
  /** Change the delay policy while running ('adaptive', or a fixed delay in ms). */
  setDelay(d: 'adaptive' | number) {
    this.o = { ...this.o, delay: d };
  }
  /** Cost of the last membership query (pattern matching + prediction for the box), ms: diagnostics for the HUD. */
  scopeMs = 0;
  /** Re-judge membership on the next frame (the camera moved: the box changed under a cached member list). */
  invalidateScope() {
    this.lastScopeAt = -Infinity;
  }
  /** Buses the last viewport query found before the cap (diagnostics). */
  get inBox(): number {
    return this.p.lastInBox;
  }
  /** The source-clock instant currently being drawn. */
  get playTime(): number | null {
    return this.tPlay;
  }
  /**
   * For a renderer that moves the buses itself (the native bus overlay, ui/native-map/native-buses): where `vehicle` is along its pattern
   * at source time `t`, with this view's horizon, as the predictor answers it (no smoothing, no convoy cap: the renderer smooths). Null when
   * the bus is not route-matched.
   */
  along(vehicle: VehicleKey, t: number): { s: number; v: number; pattern: PatternKey } | null {
    const pr = this.p.predict(vehicle, t, { horizonMs: this.o.horizonMs ?? 5000, clampPast: true });
    return pr && pr.s !== null && pr.pattern ? { s: pr.s, v: pr.speedMps, pattern: pr.pattern } : null;
  }
  /** The shape a pattern's buses are matched to (null until the predictor has it). */
  shapeFor(pattern: PatternKey): RouteShape | null {
    return this.p.shapeFor(pattern);
  }

  frame(deviceNow: number): DrawnBus[] {
    const p = this.p,
      delay = this.o.delay === 'adaptive' ? p.delayMs() : this.o.delay,
      srcNow = p.sourceAtDevice(deviceNow);
    const target = srcNow - delay;
    let dt = this.lastDev === null ? 0 : deviceNow - this.lastDev;
    if (this.tPlay === null || dt > VIEW.gapMs || dt < 0) {
      // first frame, or the app was in the background: re-anchor, never replay the gap
      this.tPlay = target;
      if (dt > VIEW.gapMs || dt < 0)
        for (const s of this.st.values()) {
          s.dispS = null;
          s.off = null;
          s.hdg = null;
        }
      dt = 0;
    } else if (delay === 0)
      this.tPlay = srcNow; // estimate the current position; smooth corrections to positions below
    else this.tPlay = Math.min(this.tPlay + dt * clamp(1 + (target - this.tPlay) / 10_000, 0.8, 1.25), target + 2000); // forward only, within a bounded rate
    this.lastDev = deviceNow;
    const tPlay = this.tPlay;
    if (
      p.revision !== this.lastPredRev ||
      !this.memberKey ||
      deviceNow - this.lastScopeAt >= VIEW.rescopeMs ||
      deviceNow < this.lastScopeAt
    ) {
      const dataChanged = p.revision !== this.lastPredRev;
      this.lastPredRev = p.revision;
      this.lastScopeAt = deviceNow;
      const ts0 = performance.now();
      this.members = this.scope.evaluate(tPlay, deviceNow).map(m => ({ vehicle: m.vehicle, locationId: m.locationId }));
      this.scopeMs = performance.now() - ts0;
      const key = this.members.map(m => m.vehicle + '>' + m.locationId).join('|') || ' ';
      if (dataChanged || key !== this.memberKey) this.revision++;
      this.memberKey = key;
      this.updateSimulated(tPlay);
      for (const [k, at] of this.hidden) if (deviceNow - at > VIEW.hiddenMemoryMs || deviceNow < at) this.hidden.delete(k);
    }
    p.feedSim(); // a few newly relevant buses a frame, never a whole view's backlog at once
    const inScope = new Set<VehicleKey>(),
      out: DrawnBus[] = [],
      horizonMs = this.o.horizonMs ?? 5000,
      turn = this.o.maxTurnDegPerS ?? VIEW.turnDegPerS;
    const items: { m: { vehicle: VehicleKey; locationId: Id | '' }; pr: Prediction; st: St; sPred: number | null }[] = [];
    const hideAfter = new Map<VehicleKey, { limitS: number; liveNow: number }>();
    for (const m of this.members) {
      const pr = p.predict(m.vehicle, tPlay, { horizonMs, clampPast: true });
      if (!pr) {
        inScope.add(m.vehicle);
        continue;
      }
      // Hidden the moment it is silent past its limit, between two scope queries too: never drawn, or guessed along, beyond it.
      // Judged on the bus's own source clock, as the predictor's queries judge it.
      const limitS = hideLimitS(p.rawFixes(m.vehicle)),
        liveNow = liveNowOf(p, m.vehicle, deviceNow);
      if (m.vehicle !== this.scope.pinned && liveNow - pr.newestFixT > limitS * 1000) continue;
      inScope.add(m.vehicle);
      hideAfter.set(m.vehicle, { limitS, liveNow });
      let st = this.st.get(m.vehicle);
      if (!st) {
        st = { prevS: null, dispS: null, off: null, hdg: null, fade: 0, leaving: false, quick: this.hidden.delete(m.vehicle), last: null };
        this.st.set(m.vehicle, st);
      }
      // back before its silent fade-out ended: `quick` still holds, so it fades back in as quickly
      st.leaving = false;
      st.fade = clamp(st.fade + dt / (st.quick ? VIEW.hideFadeMs : VIEW.fadeMs), 0, 1);
      if (st.fade >= 1) st.quick = false;
      items.push({ m, pr, st, sPred: pr.s });
    }
    const groups = this.o.convoy ? this.convoyGroups(items, tPlay) : null;
    this.dropMoved(items);
    if (groups)
      for (const g of groups) {
        const capped = capAlong(g.ins, this.o.convoy!.gapM);
        g.idx.forEach((i, j) => {
          items[i]!.sPred = capped[j]!;
        });
      } // guessed positions stay behind the bus ahead
    for (const { pr, st, sPred } of items) {
      if (sPred !== null && pr.pattern) {
        // Smooth in route distance: ease out any correction, and never move backwards along the route.
        st.prevS = st.dispS;
        if (st.dispS === null || Math.abs(st.dispS - sPred) > (this.o.snapM ?? VIEW.snapM)) {
          if (st.dispS !== null) {
            st.fade = 0;
            this.snaps++;
          }
          st.dispS = sPred;
          st.off = null;
        } else {
          // In the live view, carry normal motion forward and ease only the remaining position error.
          const carried = delay === 0 ? Math.min(sPred, st.dispS + (pr.speedMps * dt) / 1000) : st.dispS,
            delta = (carried - sPred) * Math.exp(-dt / VIEW.tauMs),
            want = Math.max(st.dispS, sPred + delta);
          st.dispS = Math.min(want, st.dispS + ((pr.speedMps + VIEW.catchUpMps) * dt) / 1000); // a correction is absorbed at a bounded speed, not in a lurch
        }
      } else {
        st.dispS = null;
        st.off = null;
        st.prevS = null;
      }
    }
    if (groups)
      for (const g of groups) {
        // the drawn bus (which eases and never reverses) also stays behind the drawn bus ahead; a bus that was in front is never pushed back
        let ahead = Infinity,
          lead: { st: St; sPred: number } | null = null;
        const gap = this.o.convoy!.gapM;
        for (let j = g.idx.length - 1; j >= 0; j--) {
          const it = items[g.idx[j]!]!,
            st = it.st;
          if (st.dispS === null) continue;
          let limit = ahead - gap;
          if (st.dispS > limit) {
            const prev = st.prevS ?? -Infinity;
            if (prev <= limit + 0.5)
              st.dispS = Math.max(limit, st.prevS ?? limit); // normal: advanced into the cap, hold at the gap
            else if (lead && lead.sPred - gap >= prev - 0.5) {
              // an evidence-backed order swap: the NEW leader's drawn position still lags its confirmed one, so catch it up (fade-replace), never push the bus that was in front back
              lead.st.dispS = lead.sPred;
              lead.st.off = null;
              lead.st.fade = 0;
              this.snaps++;
              ahead = lead.st.dispS;
              limit = ahead - gap;
              st.dispS = Math.min(st.dispS, limit);
            } else if (prev - limit <= gap)
              st.dispS = Math.max(limit, prev - (VIEW.catchUpMps * dt) / 1000); // a small violation (closer than the gap) is eased out, not kept forever
            else {
              st.dispS = limit;
              st.off = null;
              st.fade = 0;
              this.snaps++;
            } // a large one that was already on screen (e.g. the bus ahead only just entered the scope): re-place the follower, never the leader
          }
          ahead = st.dispS;
          lead = { st, sPred: it.sPred! };
        }
      }
    for (const { m, pr, st, sPred } of items) {
      let lat = pr.lat,
        lon = pr.lon,
        heading = pr.headingDeg;
      if (sPred !== null && pr.pattern && st.dispS !== null) {
        // The sideways offset is revised by every new report too: ease it the same way (bounded speed) so it cannot lurch either.
        if (!st.off) st.off = { ...pr.offset };
        const dx = pr.offset.x - st.off.x,
          dy = pr.offset.y - st.off.y,
          len = Math.hypot(dx, dy),
          maxStep = (VIEW.catchUpMps * dt) / 1000;
        if (len > 0) {
          const k = Math.min(len, Math.max(len * (1 - Math.exp(-dt / VIEW.tauMs)), 0), maxStep) / len;
          st.off = { x: st.off.x + dx * k, y: st.off.y + dy * k };
        }
        const at = p.positionAt(pr.pattern, st.dispS, st.off);
        if (at) {
          lat = at.lat;
          lon = at.lon;
          heading = at.heading;
        }
      }
      const step = (turn * dt) / 1000;
      st.hdg = st.hdg === null ? heading : (st.hdg + clamp(angDiff(st.hdg, heading), -step, step) + 360) % 360;
      const d: DrawnBus = {
        ...pr,
        locationId: m.locationId,
        displayLat: lat,
        displayLon: lon,
        displayHeading: st.hdg,
        displayS: st.dispS,
        fade: st.fade,
        liveAgeS: (hideAfter.get(m.vehicle)!.liveNow - pr.newestFixT) / 1000,
        hideAfterS: hideAfter.get(m.vehicle)!.limitS,
      };
      st.last = d;
      out.push(d);
    }
    for (const [k, st] of this.st)
      if (!inScope.has(k)) {
        // left the scope: fade out where it was instead of vanishing (quickly when it went silent past its hide limit)
        if (!st.leaving)
          st.quick = !!st.last && k !== this.scope.pinned && liveNowOf(p, k, deviceNow) - st.last.newestFixT > st.last.hideAfterS * 1000;
        st.leaving = true;
        st.fade -= dt / (st.quick ? VIEW.hideFadeMs : VIEW.fadeMs);
        if (st.fade <= 0 || !st.last) {
          this.st.delete(k);
          if (st.quick) this.hidden.set(k, deviceNow);
        } else out.push({ ...st.last, fade: st.fade });
      }
    return out;
  }
  /** Queued buses per pattern, back to front, as indices into `items`. Only live, route-matched buses away from the terminals take part: a quiet (held/stale) or off-route bus never blocks the ones behind it. The remembered order survives a bus leaving the scope or a terminal for up to `CONVOY.memoryMs`. */
  private convoyGroups(items: { pr: Prediction; sPred: number | null }[], t: number): { idx: number[]; ins: ConvoyIn[] }[] {
    const byPat = new Map<string, number[]>();
    items.forEach((it, i) => {
      const pr = it.pr;
      if (it.sPred === null || !pr.pattern || (pr.quality !== 'interpolated' && pr.quality !== 'extrapolated')) return;
      (byPat.get(pr.pattern) ?? byPat.set(pr.pattern, []).get(pr.pattern)!).push(i);
    });
    const visible = new Map<string, VehicleKey[]>();
    for (const it of items)
      if (it.pr.pattern) (visible.get(it.pr.pattern) ?? visible.set(it.pr.pattern, []).get(it.pr.pattern)!).push(it.pr.vehicle); // everything on screen counts as seen, eligible for the cap or not
    const groups: { idx: number[]; ins: ConvoyIn[] }[] = [];
    for (const [pat, idxs] of byPat) {
      const sh = this.p.shapeFor(pat as never),
        end = sh ? (sh.stopS[sh.stopS.length - 1] ?? Infinity) : Infinity;
      const ins = idxs
        .filter(i => {
          const s = items[i]!.sPred!;
          return s >= CONVOY.terminalM && s <= end - CONVOY.terminalM;
        })
        .map(i => ({ i, c: { key: items[i]!.pr.vehicle, sPred: items[i]!.sPred!, m: this.p.matchPts(items[i]!.pr.vehicle) } as ConvoyIn }));
      const st = this.convoys.get(pat);
      if (ins.length < 2) {
        this.convoys.set(
          pat,
          mergeOrder(
            st,
            ins.map(x => x.c.key),
            t,
            visible.get(pat),
          ),
        );
        continue;
      } // terminals / a lone bus suspend the cap; the remembered order stays and what is visible stays 'seen'
      const order = reorder(
          st?.order ?? [],
          ins.map(x => x.c),
          t,
        ),
        at = new Map(ins.map(x => [x.c.key, x] as const));
      this.convoys.set(pat, mergeOrder(st, order, t, visible.get(pat)));
      groups.push({ idx: order.map(k => at.get(k)!.i), ins: order.map(k => at.get(k)!.c) });
    }
    for (const [pat, st] of this.convoys)
      if (!byPat.has(pat)) {
        const m = mergeOrder(st, [], t, visible.get(pat));
        if (m.order.length) this.convoys.set(pat, m);
        else this.convoys.delete(pat);
      }
    return groups;
  }
  /** A bus reassigned to another route or direction leaves its old queue at once. */
  private dropMoved(items: { pr: Prediction }[]) {
    for (const { pr } of items)
      for (const [pat, st] of this.convoys)
        if (pat !== pr.pattern && st.seen.has(pr.vehicle))
          this.convoys.set(pat, {
            order: st.order.filter(k => k !== pr.vehicle),
            seen: new Map([...st.seen].filter(([k]) => k !== pr.vehicle)),
          });
  }
  /** The remembered queue of a pattern, back to front (diagnostics and tests). */
  convoyOrder(pattern: string): readonly VehicleKey[] {
    return this.convoys.get(pattern)?.order ?? [];
  }
  /** Positions this bus has had since its latest GPS report that the drawn bus has reached, oldest first: each fresh report restarts the trail from it. */
  trail(vehicle: VehicleKey, sinceMs = 180_000, stepMs = 3000): { t: number; lat: number; lon: number; ageS: number }[] {
    const t1 = this.tPlay;
    if (t1 === null) return [];
    const fixes = this.p.rawFixes(vehicle);
    let tFresh = fixes[0]?.t ?? t1;
    for (const f of fixes)
      if (f.t <= t1) tFresh = f.t;
      else break;
    const t0 = Math.max(tFresh, t1 - sinceMs),
      out: { t: number; lat: number; lon: number; ageS: number }[] = [];
    for (let t = t0; t < t1; t += stepMs) {
      const pr = this.p.predict(vehicle, t);
      if (pr) out.push({ t, lat: pr.lat, lon: pr.lon, ageS: (t1 - t) / 1000 });
    }
    return out;
  }
  /** Raw GPS reports up to the time being drawn, plus the newest overall (which may be ahead of the bus while it plays catch-up). */
  dots(vehicle: VehicleKey, sinceMs = 180_000): { t: number; lat: number; lon: number; ageS: number; newest: boolean }[] {
    const t1 = this.tPlay,
      fixes = this.p.rawFixes(vehicle);
    if (t1 === null) return [];
    return fixes.flatMap((f, i) =>
      f.t >= t1 - sinceMs && (f.t <= t1 || i === fixes.length - 1)
        ? [{ t: f.t, lat: f.lat, lon: f.lon, ageS: Math.max(0, (t1 - f.t) / 1000), newest: i === fixes.length - 1 }]
        : [],
    );
  }
  dispose() {
    this.st.clear();
    this.members = [];
    this.p.simulateFor(this, null);
  }
  /**
   * The simulator lane runs only for the buses this view is about: a route's buses (the route view, and the follow-a-bus view inside it) or
   * the buses approaching a stop (a stop scope, or `simulateFor` on the map's view). The map alone simulates none: at that scale a dot
   * cannot show the difference, and simulating hundreds of buses froze the map.
   */
  private updateSimulated(t: number) {
    const sim = this.scope.spec.kind === 'bbox' && this.simScope ? this.simScope.evaluate(t) : null;
    this.sides = sim ? new Map(sim.map(m => [m.vehicle, m.locationId])) : null;
    const ids = this.scope.spec.kind !== 'bbox' ? this.members.map(m => m.vehicle) : sim ? sim.map(m => m.vehicle) : [];
    const key = ids.join('|');
    if (key === this.simKey) return;
    this.simKey = key;
    this.p.simulateFor(this, ids);
  }
  private simScope: Scope | null = null;
  private simKey: string | null = null;
  private sides: Map<VehicleKey, Id | ''> | null = null;
  /**
   * On a view of every bus on screen with a stop open (`simulateFor`): the boarding side each bus approaching that stop is heading for, as
   * of the last scope query (the stop scope's thresholds and hysteresis). Null when no stop is open, or for a route or stop view.
   */
  get approachingSides(): ReadonlyMap<VehicleKey, Id | ''> | null {
    return this.sides;
  }
  /** FleetView.focus: the stop whose approaching buses are simulated (`simulateFor`). */
  focus(spec: ScopeSpec | null) {
    this.simulateFor(spec);
  }
  /**
   * A view of every bus on screen (the map, and the stop view drawn over it) simulates only the buses this scope picks, such as the buses
   * approaching an open stop; null: none. A route or stop view ignores it and simulates its own members.
   */
  simulateFor(spec: ScopeSpec | null) {
    this.simScope = spec ? new Scope(this.p, spec) : null;
    this.sides = this.simScope && this.o.scope.kind === 'bbox' ? new Map() : null; // filled on the next frame's scope query
    this.simKey = null;
    this.lastScopeAt = -Infinity; // re-judge on the next frame
  }
}
