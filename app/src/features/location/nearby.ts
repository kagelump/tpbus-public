// features/location/nearby: map-first nearby (Phase 2 step 2.6a). ◎ on the free map asks services/location for a fix, ranks the stops
// near it (core/nearby), recentres on you and lets the zero-state sheet list them; on a route it only moves the map to you. The coarse
// origin of a search lives only here, in memory, while the "you" dot is on the map. One hint card reports a failure.
//
// Moved from main.ts without changing what runs when (recorded in the plan row): bootstrap.ts keeps the ◎ button's click (the locate cycle,
// 2.6b), the hint card's listeners, and every effect outside nearby, which it passes in `NearbyDeps`.

import { tr, type Lang } from '../../core/i18n';
import { isValidCoordinate, NEARBY_RADIUS_M, type LatLon, type NearbyResult } from '../../core/nearby';
import type { DeviceFix } from '../../ports/location';
import { geolocationFailure, nearbyHint, type HintView, type NearbyFailure } from '../../ui/nearby';
import { failureRepeat, nearbyWithin } from './model';

/** The hint card and the ◎ button's busy state (features/location/hint-view). */
export interface NearbyView {
  show(v: HintView | null, announceNow: boolean): void;
  busy(on: boolean): void;
  /** Whether focus is in the hint card (a retry from its own button keeps focus there). */
  hasFocus(): boolean;
  /** Focus the hint's action, or its close button when there is none. */
  focusAction(): void;
}

export interface NearbyDeps {
  view: NearbyView;
  lang(): Lang;
  native(): boolean;
  supported(): boolean;
  /** One ◎ fix from services/location (`nearby` on the free map, `locate` on a route). */
  request(purpose: 'nearby' | 'locate'): Promise<DeviceFix>;
  /** The nearby stops around `origin` within `radiusM` (core/nearby over the current catalog). */
  find(origin: LatLon, radiusM: number): NearbyResult;
  /** Before the stop data has loaded, run `retry` once it has and say true. */
  afterData(retry: () => void): boolean;
  /** Whether the route screen is mounted (◎ then only moves the map, `locateInRoute`). */
  inRoute(): boolean;
  /** Leave what ◎ replaces: a pending close, an open stop, the search. */
  leave(): void;
  /** After the nearby state is cleared: ◎ supersedes a pan still coming to rest, and the search field loses focus. */
  afterClear(): void;
  /** Recentre on the fix: 3D when the user prefers it, else 2D north-up. */
  centre(origin: LatLon): void;
  /** On a route: move the map to the fix (bootstrap.ts checks it is still the route and the fix is valid). */
  routeLocated(fix: DeviceFix): void;
  paintYou(): void;
  /** Drop the map's nearby stop context. */
  clearStopsContext(): void;
  /** The zero-state sheet's location state (it reads `pending` and `lastFailure`). */
  syncHome(): void;
  /** The zero-state sheet ranks from this fix. */
  forceHomeOrigin(o: { lat: number; lon: number; accuracy: number | null }): void;
  announce(text: string): void;
  toast(text: string, ms: number): void;
  /** Run `f` after `ms`; returns its cancel. */
  timer(ms: number, f: () => void): () => void;
}

/** ◎ gives up after this long: no platform timeout runs while an OS permission prompt is open. */
export const NEARBY_WATCHDOG_MS = 45_000;

export class NearbyController {
  private token = 0;
  private pendingNow = false;
  private originNow: LatLon | null = null;
  private accuracyNow: number | null = null;
  private radius = NEARBY_RADIUS_M;
  private lastFailureNow: NearbyFailure | null = null;
  private failRepeat = 0;
  private hintNow: HintView | null = null;

  constructor(private readonly deps: NearbyDeps) {}

  /** A ◎ request is in flight. */
  get pending(): boolean {
    return this.pendingNow;
  }
  /** The anchor of the nearby search, frozen at the ◎ press (null once cleared). */
  get origin(): LatLon | null {
    return this.originNow;
  }
  get accuracy(): number | null {
    return this.accuracyNow;
  }
  get lastFailure(): NearbyFailure | null {
    return this.lastFailureNow;
  }
  /** The hint card on screen, or null. */
  get hint(): HintView | null {
    return this.hintNow;
  }

  showHint(v: HintView | null, announceNow = true): void {
    this.hintNow = v;
    this.deps.view.show(v, announceNow);
  }

  /** Forget the nearby search: no origin, no hint, a fresh radius; a ◎ request in flight is ignored when it answers. */
  clear(): void {
    this.token++;
    this.pendingNow = false;
    this.originNow = null;
    this.accuracyNow = null;
    this.radius = NEARBY_RADIUS_M;
    this.lastFailureNow = null;
    this.failRepeat = 0;
    this.deps.paintYou();
    this.deps.view.busy(false);
    this.deps.clearStopsContext();
    this.showHint(null);
  }

  /** ◎ failed: the hint says why (worded differently on a repeat); `focusHintAction` when the retry came from the hint itself. */
  fail(reason: NearbyFailure, focusHintAction = false): void {
    this.pendingNow = false;
    this.originNow = null;
    this.deps.view.busy(false);
    this.failRepeat = failureRepeat(this.lastFailureNow, this.failRepeat, reason);
    this.lastFailureNow = reason;
    this.deps.syncHome();
    this.showHint({ kind: 'error', reason, repeat: this.failRepeat, native: this.deps.native() });
    // Retrying from the hint's own button should leave focus there so the person can hear/try again; a fresh ◎ press keeps focus on
    // the map control.
    if (focusHintAction) this.deps.view.focusAction();
  }

  /** Rank around the origin and recentre on it; success needs no card (the dot and the sheet are the answer), a miss gets a toast. */
  paint(): void {
    const origin = this.originNow;
    if (!origin) return;
    const { result, radiusM } = nearbyWithin(r => this.deps.find(origin, r), this.radius);
    if (result.status === 'invalid-origin') {
      this.fail('invalid');
      return;
    }
    this.radius = radiusM;
    this.deps.paintYou();
    // ◎ recentres on you: the zero-state sheet lists the nearby stops, so the map no longer frames or dims them.
    if (result.status === 'ok') this.deps.centre(origin);
    const h = nearbyHint({ kind: 'results', result, accuracyM: this.accuracyNow }, this.deps.lang());
    this.showHint(null);
    if (result.status === 'ok') this.deps.announce(h.announce);
    else {
      this.deps.toast(h.text, 5000); // a radius miss or a distant index is not absence or a jurisdiction boundary
      this.deps.announce(h.announce);
    }
  }

  /** Relocalize a successful nearby announcement without moving the map or requesting another fix. */
  reannounce(): void {
    const origin = this.originNow;
    if (!origin || this.pendingNow) return;
    const result = this.deps.find(origin, this.radius);
    if (result.status === 'ok')
      this.deps.announce(nearbyHint({ kind: 'results', result, accuracyM: this.accuracyNow }, this.deps.lang()).announce);
  }

  /** The language changed: the hint again (not announced), the locating notice, or the result. */
  relocalize(): void {
    if (this.hintNow) this.showHint(this.hintNow, false);
    else if (this.pendingNow) this.deps.announce(tr(this.deps.lang(), '正在取得位置…', 'Getting your location…'));
    else this.reannounce();
  }

  /** ◎ on the free map (or its hint's retry): a fix, then the nearby stops. On a route it only moves the map (`locateInRoute`). */
  locate(): void {
    const { deps } = this;
    if (this.pendingNow || deps.afterData(() => this.locate())) return;
    if (deps.inRoute()) return this.locateInRoute();
    const fromHint = deps.view.hasFocus();
    deps.leave();
    // A retry keeps the failure memory so a repeat failure can say so; success, ✕ on the card, or any other clear() resets it.
    const { lastFailureNow, failRepeat } = this;
    this.clear();
    this.lastFailureNow = lastFailureNow;
    this.failRepeat = failRepeat;
    deps.afterClear();
    if (!deps.supported()) {
      this.fail('unsupported', fromHint);
      return;
    }
    this.pendingNow = true;
    deps.view.busy(true);
    deps.syncHome();
    const token = ++this.token;
    deps.announce(tr(deps.lang(), '正在取得位置…', 'Getting your location…')); // the pulsing ◎ is the visual cue; the OS prompt is the consent gate
    // A missing answer would leave the hint on "locating" and ignore ◎ forever.
    const cancel = deps.timer(NEARBY_WATCHDOG_MS, () => {
      if (token === this.token && this.pendingNow) this.fail('timeout', fromHint);
    });
    deps.request('nearby').then(
      fix => {
        cancel();
        if (token !== this.token) return; // dismissed, retried or superseded: never paint a stale result
        this.pendingNow = false;
        deps.view.busy(false);
        if (!isValidCoordinate(fix.lat, fix.lon)) {
          this.fail('invalid', fromHint);
          return;
        }
        this.lastFailureNow = null;
        this.failRepeat = 0;
        this.originNow = { lat: fix.lat, lon: fix.lon };
        this.accuracyNow = fix.accuracyM; // in memory only; cleared on ✕, a stop opening, or the next ◎
        deps.forceHomeOrigin({ lat: fix.lat, lon: fix.lon, accuracy: fix.accuracyM });
        deps.syncHome();
        this.paint();
      },
      e => {
        cancel();
        if (token !== this.token) return;
        this.fail(geolocationFailure((e as { code?: unknown })?.code), fromHint);
      },
    );
  }

  /** Route mode: ◎ moves the map to where you are and stays in the route; nearby stops are the free map's job. */
  locateInRoute(): void {
    const { deps } = this;
    this.pendingNow = true;
    deps.view.busy(true);
    const token = ++this.token;
    deps.announce(tr(deps.lang(), '正在取得位置…', 'Getting your location…'));
    const done = () => {
      this.pendingNow = false;
      deps.view.busy(false);
    };
    deps.request('locate').then(
      fix => {
        if (token !== this.token) return;
        done();
        deps.routeLocated(fix);
      },
      e => {
        if (token !== this.token) return;
        done();
        const reason = geolocationFailure((e as { code?: unknown })?.code);
        deps.toast(nearbyHint({ kind: 'error', reason, repeat: 0, native: deps.native() }, deps.lang()).text, 5000);
      },
    );
  }

  /** The hint's ✕: a request in flight is dropped; otherwise the hint and the search's origin go. */
  closeHint(): void {
    if (this.pendingNow) {
      this.clear();
      return;
    }
    this.lastFailureNow = null;
    this.failRepeat = 0;
    this.showHint(null);
    this.originNow = null;
    this.deps.paintYou();
    this.deps.clearStopsContext();
  }
}
