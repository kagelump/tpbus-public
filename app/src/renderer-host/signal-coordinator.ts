// The signals coordinator (step 3.2b), moved out of the native map host (renderer-host/renderer-map-host.ts): the switch and route context, the ride's
// controllers ahead, and the reconcile timer (the next modelled phase boundary, 3..30 s; every second for a `signalDetail` renderer while
// heads are drawn). Which heads it sends is presentation/signal-channel.ts. The host is the renderer map host on every backend (a narrow
// interface here); the device clock comes in as a dep. A hidden page stops the timer, and showing it again reconciles at once.
import type { GeoBounds, SignalHead } from '../renderer-api';
import type { Camera } from '../core/scene';
import { DEFAULT_LANG, type Lang } from '../core/i18n';
import type { RouteAnchor, LocalFrame } from '../core/route-anchor';
import { angDiff, type DirBundle, type DirController } from '../core/signals/direction';
import {
  controllerView,
  dirCovers,
  firstAhead,
  junctionView,
  RIDE_HEADS_AHEAD,
  routePasses,
  routeUses,
  usesById,
  type ApproachView,
  type DirFeature,
  type JunctionView,
  type RouteUse,
} from '../core/signals/heads';
import { clockBoundS, DEFAULT_CLOCK_U_S, type SignalStateBundle } from '../core/signals/state';
import { nativeSignalHeads, signalFeatures, signalLookKey, signalRefreshDelayMs } from '../presentation/signal-channel';
import type { CoordinatorDeps } from './fleet-coordinator';

/** What the signals coordinator needs besides the host: the device clock, and what the renderer and the build ask for. */
export interface SignalDeps extends Pick<CoordinatorDeps, 'deviceNow'> {
  /**
   * The renderer draws the web map's signal look (`RendererCapabilities.signalDetail`): each head carries its look, unknown heads are sent,
   * and the heads are evaluated every second while any is drawn (or a card is open), sent only when what they show changed.
   */
  detail?: () => boolean;
  /** The heads show off the route view too (debug builds on the web map, which always drew them there). Default: the route view only. */
  everywhere?: boolean;
}
/** How often a `detail` renderer's heads are evaluated while any is drawn (the web map's own clock always ran this often). */
const DETAIL_TICK_MS = 1000,
  /** The soonest a detail reconcile runs again (a countdown ending now). */
  MIN_TICK_MS = 50,
  /** How far the device-to-app clock offset may move before a detail renderer's windows move with it, ms. */
  OFFSET_SLACK_MS = 50;

/** The part of the map host the signals coordinator drives and reads. */
export interface SignalHost {
  pushSignals(heads: readonly SignalHead[]): void;
  camera(): Pick<Camera, 'zoom'>;
  visibleBounds(): GeoBounds | null;
  /** Where the gate looks for controllers, when not the framing band (`visibleBounds`): the web map's whole view. */
  signalBounds?(): GeoBounds | null;
}

/**
 * A tapped head as the signal card reads it (ui/signal-card.ts `renderSignalCardHtml`): the GL map's `PickedLight` for a head, whose shape
 * this keeps (tests/native-signal-pick.test.ts checks it). Its controller's every approach, the junction's stages, and the approach
 * the head stands for.
 */
export interface NativeSignalPick {
  id: string;
  kind: 'h';
  ax: 0;
  heading: number;
  lon: number;
  lat: number;
  details: [];
  name: string;
  devices: string[];
  dir: {
    id: string;
    name: string;
    focus: number | null;
    views: ApproachView[];
    junction: JunctionView;
    atMs: number;
    route: RouteUse | null;
  };
}

/** Binary traffic-signal coordinator (no uncertainty tiers, no pulsing; native TransitOverlay ticks countdowns locally). */
export class NativeSignalCoordinator {
  lang: Lang = DEFAULT_LANG;
  isRequested = false;
  routeWant: string | null = null;
  /** Opens the signal card (bootstrap.ts) for a tapped head (`open`). */
  onPick: ((p: NativeSignalPick) => void) | null = null;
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
  /** The feature each head sent last was drawn from, by head id: what `open` describes. */
  private sources = new Map<string, DirFeature>();
  /** The head whose card is open, which `repick` describes again. */
  private picked: DirFeature | null = null;
  private onRefresh: (() => void) | null = null;
  /** While a card is open: re-describe it every second (its stages and countdowns), as the GL map does, without resending the heads. */
  private cardTimer: ReturnType<typeof setInterval> | undefined;
  /** What the last heads sent show (`signalLookKey`), for a `detail` renderer: equal heads are not sent again. */
  private lookKey = '';
  /** The head whose card is open (its id as sent), or null: `onSelected` hears each change (the web map rings it). */
  onSelected: ((headId: string | null) => void) | null = null;
  /**
   * Device clock minus app clock, as last sent (`detail`): kept while it holds within `OFFSET_SLACK_MS`, so reading the two clocks a few
   * ms apart does not move a countdown's end and resend the heads.
   */
  private deviceOffset: number | null = null;

  constructor(
    private host: SignalHost,
    private deps: SignalDeps,
  ) {
    if (typeof document !== 'undefined') document.addEventListener?.('visibilitychange', this.onVis); // (a test's stub document may have none)
  }
  /** Hidden: no reconcile (the timer stops at its next run). Shown again: reconcile now. */
  private onVis = () => {
    if (typeof document !== 'undefined' && !document.hidden && this.enabled) this.refresh();
  };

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
    const active = on && (this.routeContext || !!this.deps.everywhere);
    this.enabled = active;
    if (!active) {
      clearTimeout(this.timer);
      this.heads = [];
      this.sources.clear();
      this.lookKey = '';
      this.host.pushSignals([]);
      this.dropCard();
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

  /**
   * The camera came to rest: the heads in view are picked again (off a ride; a ride's heads follow the bus's progress instead, and a ride
   * without its route's shape picks them in view too).
   */
  cameraSettled(): void {
    if (!this.enabled || !this.dir || (this.ride && this.rideRoute)) return;
    this.refresh();
  }

  /** The head features the signals channel picks now (the diagnostics' `signalFeatures`), at the camera as it is. */
  features(nowMs = Date.now()): DirFeature[] | null {
    if (!this.dir) return null;
    return signalFeatures({
      dir: this.dir,
      ride: this.ride,
      rideRoute: this.rideRoute,
      rideAhead: this.rideAhead,
      dirById: this.dirById,
      dirCs: this.dirCs,
      uses: this.uses,
      zoom: () => this.host.camera().zoom,
      bounds: () => this.host.signalBounds?.() ?? this.host.visibleBounds(),
      nowMs,
      clockUncertaintyS: this.clockUncertaintyS,
    });
  }
  /**
   * A tap on a head (its id as sent; `HitTarget` kind `signal`): open its card through `onPick`. A head no longer sent opens nothing. The
   * card is debug-only (contract §7): the app binds the host's `onSignalTap` to this only in builds that show it.
   */
  open(headId: string): void {
    const f = this.sources.get(headId);
    const p = f && this.describe(f);
    if (!f || !p) return;
    this.picked = f;
    this.onSelected?.(headId);
    this.onPick?.(p);
    clearInterval(this.cardTimer);
    // a `detail` renderer's heads are evaluated every second while a card is open, and each reconcile re-describes it already
    if (!this.deps.detail?.()) this.cardTimer = setInterval(() => this.onRefresh?.(), 1000);
    else this.refresh();
  }
  /** The card closed (null): its head is no longer described. The native map draws no ring round the selected head. */
  select(p: unknown): void {
    if (!p) this.forget();
  }
  /** No card open: stop describing its head. */
  private forget(): void {
    if (this.picked) this.onSelected?.(null);
    this.picked = null;
    clearInterval(this.cardTimer);
  }
  /** The heads are gone (the switch, the route context or the bundle): an open card closes (its `repick` is null now). */
  private dropCard(): void {
    if (!this.picked) return;
    this.forget();
    this.onRefresh?.();
  }
  /** The open card's head now (its countdown ran out, or a reconcile came), or null when there is none or its controller is gone. */
  repick(): NativeSignalPick | null {
    return this.picked && this.describe(this.picked);
  }
  /** Called at every reconcile, so an open card follows the model (bootstrap.ts re-describes it with `repick`). */
  setOnRefresh(fn: (() => void) | null): void {
    this.onRefresh = fn;
  }
  takeCountdownsShown(): number {
    return this.heads.filter(h => h.showCountdown).length;
  }

  dispose(): void {
    clearTimeout(this.timer);
    this.forget();
    if (typeof document !== 'undefined') document.removeEventListener?.('visibilitychange', this.onVis);
  }

  /**
   * A head's card at the app clock: its controller's approaches and stages, focused on the approach the head stands for (its diagram
   * travel), as the GL map's SignalLayer describes a tapped head.
   */
  private describe(f: DirFeature): NativeSignalPick | null {
    const c = this.dirById.get(f.id.slice(2)); // a head feature's id is its controller's (`dirId`: `d:` and the controller id)
    if (!c || !this.dir) return null;
    const t = Date.now();
    const views = controllerView(this.dir, c, t, this.clockUncertaintyS);
    const tr = f.tr;
    const focused = tr === undefined ? undefined : views.find(v => angDiff(v.travel, tr) < 1);
    const uses = this.uses?.get(c.id) ?? [];
    const name = c.n.replace(/\s+/g, ' ').trim();
    return {
      id: f.id,
      kind: 'h',
      ax: 0,
      heading: focused?.bearing ?? 0,
      lon: f.lon,
      lat: f.lat,
      details: [],
      name,
      devices: [c.id],
      dir: {
        id: c.id,
        name,
        focus: focused?.travel ?? null,
        views,
        junction: junctionView(this.dir, c, t, this.clockUncertaintyS),
        atMs: t,
        route: uses.find(u => u.travel === focused?.travel) ?? uses[0] ?? null,
      },
    };
  }

  refresh(): void {
    clearTimeout(this.timer);
    if (!this.enabled || !this.dir) {
      if (this.heads.length) {
        this.heads = [];
        this.sources.clear();
        this.lookKey = '';
        this.host.pushSignals([]);
      }
      this.dropCard();
      return;
    }
    const now = Date.now();
    const features = this.features(now) ?? [];
    const detail = !!this.deps.detail?.();
    let deviceNow = this.deps.deviceNow();
    if (detail) {
      const off = deviceNow - now;
      if (this.deviceOffset === null || Math.abs(off - this.deviceOffset) > OFFSET_SLACK_MS) this.deviceOffset = off;
      deviceNow = now + this.deviceOffset;
    }

    // The signal model runs on the app clock (`Date.now`, pinned in perf scenario builds); the renderer's epochs are the device's own clock
    // (Contract §7, clock anchoring), as the fleet's knots are. Without this a pinned clock in the past sends windows that have already ended.
    const {
      heads,
      sources,
      nextFlipMs: nextFlip,
    } = nativeSignalHeads(features, {
      nowMs: now,
      deviceNowMs: deviceNow,
      ride: this.ride,
      detail,
    });
    this.heads = heads;
    this.sources = sources;
    if (detail) {
      // the web map's look changes at any boundary (an amber, an unknown edge), not only at a countdown's: evaluated every second, as its
      // own clock did, and sent only when it shows something new (the countdown's seconds are the renderer's to tick)
      const key = signalLookKey(heads);
      if (key !== this.lookKey) {
        this.lookKey = key;
        this.host.pushSignals(heads);
      }
    } else this.host.pushSignals(heads);
    this.onRefresh?.(); // an open card follows the model at every reconcile too

    if (typeof document !== 'undefined' && document.hidden) return; // a hidden page: `onVis` reconciles when it shows again
    // a detail renderer: every second, and at a countdown's end (`nextFlip` is just past it), so a light changes on its boundary
    const delay =
      detail && (heads.length || this.picked)
        ? Math.min(DETAIL_TICK_MS, Math.max(MIN_TICK_MS, nextFlip - now))
        : signalRefreshDelayMs(nextFlip, now);
    this.timer = setTimeout(() => this.refresh(), delay);
  }
}
