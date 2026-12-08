// The signals coordinator (step 3.2b), moved out of the native map host (renderer-host/renderer-map-host.ts) as it was: the switch and route context, the ride's
// controllers ahead, and the reconcile timer (the next modelled phase boundary, 3..30 s). Which heads it sends is
// presentation/signal-channel.ts. The host is the native map host (a narrow interface here); the device clock comes in as a dep.
import type { GeoBounds, SignalHead } from '../renderer-api';
import type { Camera } from '../core/scene';
import { DEFAULT_LANG, type Lang } from '../core/i18n';
import type { RouteAnchor, LocalFrame } from '../core/route-anchor';
import type { DirBundle, DirController } from '../core/signals/direction';
import { dirCovers, firstAhead, RIDE_HEADS_AHEAD, routePasses, routeUses, usesById, type RouteUse } from '../core/signals/heads';
import { clockBoundS, DEFAULT_CLOCK_U_S, type SignalStateBundle } from '../core/signals/state';
import { nativeSignalHeads, signalFeatures, signalRefreshDelayMs } from '../presentation/signal-channel';
import type { CoordinatorDeps } from './fleet-coordinator';

/** The part of the map host the signals coordinator drives and reads. */
export interface SignalHost {
  pushSignals(heads: readonly SignalHead[]): void;
  camera(): Pick<Camera, 'zoom'>;
  visibleBounds(): GeoBounds | null;
}

/** Binary traffic-signal coordinator (no uncertainty tiers, no pulsing; native TransitOverlay ticks countdowns locally). */
export class NativeSignalCoordinator {
  lang: Lang = DEFAULT_LANG;
  isRequested = false;
  routeWant: string | null = null;
  onPick: ((p: unknown) => void) | null = null;
  private enabled = false;
  private routeContext = false;
  private dir: DirBundle | null = null;
  private dirCs: DirController[] = [];
  private dirById = new Map<string, DirController>();
  private uses: Map<string, RouteUse[]> | null = null;
  private routeLines: [number, number][][] | null = null;
  private ride = false;
  private rideRoute: { anchor: RouteAnchor; frame: LocalFrame; passes: RouteUse[] } | null = null;
  private rideAhead: RouteUse[] = [];
  private rideFirst = -2;
  private clockUncertaintyS = DEFAULT_CLOCK_U_S;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private heads: SignalHead[] = [];

  constructor(
    private host: SignalHost,
    private deps: Pick<CoordinatorDeps, 'deviceNow'>,
  ) {}

  setBundle(_b: SignalStateBundle | null): void {
    this.refresh();
  }

  setDirBundle(b: DirBundle | null): void {
    this.dir = b;
    this.dirCs = (b?.controllers ?? []).filter(dirCovers);
    this.dirById = new Map(this.dirCs.map(c => [c.id, c]));
    this.uses = this.routeLines && b ? usesById(routeUses(b, this.routeLines)) : null;
    if (this.rideRoute) {
      this.rideRoute.passes = b ? routePasses(b, this.rideRoute.anchor, this.rideRoute.frame) : [];
      this.rideAhead = [];
      this.rideFirst = -2;
    }
    this.refresh();
  }

  setEnabled(on: boolean): void {
    this.isRequested = on;
    const active = on && this.routeContext;
    this.enabled = active;
    if (!active) {
      clearTimeout(this.timer);
      this.heads = [];
      this.host.pushSignals([]);
    } else {
      this.refresh();
    }
  }

  wantRoute(key: string | null): void {
    if (key === this.routeWant) return;
    this.routeWant = key;
    this.setRoute(null, key);
  }

  setRoute(lines: [number, number][][] | null, key: string | null = null): void {
    if (key !== this.routeWant) return;
    this.routeLines = lines && lines.length ? lines : null;
    this.uses = this.routeLines && this.dir ? usesById(routeUses(this.dir, this.routeLines)) : null;
    this.refresh();
  }

  setRouteContext(on: boolean): void {
    this.routeContext = on;
    this.setEnabled(this.isRequested);
  }

  setRide(on: boolean, info: { anchor: RouteAnchor; frame: LocalFrame } | null = null): void {
    this.ride = on;
    this.rideRoute =
      on && info
        ? {
            anchor: info.anchor,
            frame: info.frame,
            passes: this.dir ? routePasses(this.dir, info.anchor, info.frame) : [],
          }
        : null;
    this.rideAhead = [];
    this.rideFirst = -2;
    this.refresh();
  }

  setRideProgress(s: number): void {
    const r = this.rideRoute;
    if (!r) return;
    const i = firstAhead(r.passes, s);
    if (i === this.rideFirst) return;
    this.rideFirst = i;
    this.rideAhead = i < 0 ? [] : r.passes.slice(i, i + RIDE_HEADS_AHEAD);
    this.refresh();
  }

  observeSourceClock(sourceUpdatedAt: number, now = Date.now()): void {
    const u = clockBoundS(sourceUpdatedAt, now);
    if (u === this.clockUncertaintyS) return;
    this.clockUncertaintyS = u;
    this.refresh();
  }

  obstacleRects(): never[] {
    return [];
  }
  select(_p: unknown): void {}
  repick(): null {
    return null;
  }
  setOnRefresh(_fn: () => void): void {}
  takeCountdownsShown(): number {
    return this.heads.filter(h => h.showCountdown).length;
  }

  dispose(): void {
    clearTimeout(this.timer);
  }

  refresh(): void {
    clearTimeout(this.timer);
    if (!this.enabled || !this.dir) {
      if (this.heads.length) {
        this.heads = [];
        this.host.pushSignals([]);
      }
      return;
    }
    const now = Date.now();
    const features = signalFeatures({
      dir: this.dir,
      ride: this.ride,
      rideRoute: this.rideRoute,
      rideAhead: this.rideAhead,
      dirById: this.dirById,
      dirCs: this.dirCs,
      uses: this.uses,
      zoom: () => this.host.camera().zoom,
      bounds: () => this.host.visibleBounds(),
      nowMs: now,
      clockUncertaintyS: this.clockUncertaintyS,
    });

    // The signal model runs on the app clock (`Date.now`, pinned in perf scenario builds); the renderer's epochs are the device's own clock
    // (Contract §7, clock anchoring), as the fleet's knots are. Without this a pinned clock in the past sends windows that have already ended.
    const { heads, nextFlipMs: nextFlip } = nativeSignalHeads(features, {
      nowMs: now,
      deviceNowMs: this.deps.deviceNow(),
      ride: this.ride,
    });
    this.heads = heads;
    this.host.pushSignals(heads);

    this.timer = setTimeout(() => this.refresh(), signalRefreshDelayMs(nextFlip, now));
  }
}
