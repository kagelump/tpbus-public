// features/location/nearby: map-first nearby (Phase 2 step 2.6a). ◎ on the free map asks services/location for a fix, ranks the stops
// near it (core/nearby), recentres on you and lets the zero-state sheet list them; on a route it only moves the map to you. The coarse
// origin of a search lives only here, in memory, while the "you" dot is on the map. One hint card reports a failure.
//
// Moved from main.ts without changing what runs when (recorded in the plan row): bootstrap.ts keeps the ◎ button's click (the locate cycle,
// 2.6b), the hint card's listeners, and every effect outside nearby, which it passes in `NearbyDeps`.

import { tr, type Lang } from '../../core/i18n';
import { areaZoom, inTaiwan, isValidCoordinate, NEARBY_RADIUS_M, type LatLon, type NearbyResult } from '../../core/nearby';
import type { DeviceFix } from '../../ports/location';
import { locateFailure, nearbyHint, refusedPermission, type HintView, type NearbyFailure } from '../../ui/nearby';
import { stopsFailedText } from '../../ui/home-sheet';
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
  /** The app shell's OS (the hint's wording follows it); null in a browser. */
  native(): 'ios' | 'android' | null;
  supported(): boolean;
  /** One ◎ fix from services/location (`nearby` on the free map, `locate` on a route). */
  request(purpose: 'nearby' | 'locate'): Promise<DeviceFix>;
  /** The nearby stops around `origin` within `radiusM` (core/nearby over the current catalog). */
  find(origin: LatLon, radiusM: number): NearbyResult;
  /** Whether the stops around `at` are still being loaded, or could not be; null: they are all in. */
  loading(at: LatLon): 'loading' | 'failed' | null;
  /** Before the stop data has loaded, run `retry` once it has and say true. */
  afterData(retry: () => void): boolean;
  /** Whether the route screen is mounted (◎ then only moves the map, `locateInRoute`). */
  inRoute(): boolean;
  /** Leave what ◎ replaces: a pending close, an open stop, the search. */
  leave(): void;
  /** After the nearby state is cleared: ◎ supersedes a pan still coming to rest, and the search field loses focus. */
  afterClear(): void;
  /** Recentre on the fix: 3D when the user prefers it, else 2D north-up. With `zoom`, the fix is only an area: 2D, at
   *  that zoom, which shows all of it. */
  centre(origin: LatLon, zoom?: number): void;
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
  /** Set when the origin is an approximate fix (the person allows no better): the zoom that shows its area. */
  private areaNow: number | undefined;
  private radius = NEARBY_RADIUS_M;
  private lastFailureNow: NearbyFailure | null = null;
  private failRepeat = 0;
  private failedAt = 0;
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
  /** ◎'s last answer said location services are off, nothing is on its way, and no fix measured since (`fixAt`, the latest fix's
   *  takenAt) says they are back. */
  isOff(fixAt?: number): boolean {
    return this.lastFailureNow === 'off' && !this.pendingNow && !(fixAt !== undefined && fixAt > this.failedAt);
  }
  /** A live fix measured at `takenAt` arrived. A failed ◎ is over then: its card ("Location timed out") would contradict the nearby
   *  stops now listed. "Off" stays until a fix measured after it, "Precise Location is off" until one that is not approximate. The map
   *  is left where the person has it. */
  fixArrived({ takenAt, approximate }: Pick<DeviceFix, 'takenAt' | 'approximate'>): void {
    const v = this.hintNow;
    if (this.pendingNow || v?.kind !== 'error' || this.isOff(takenAt) || (approximate && v.reason === 'approximate')) return;
    this.lastFailureNow = null;
    this.failRepeat = 0;
    this.showHint(null);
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

  /** The error hint for `reason`: the platform and, for a refusal, the permission state after the request pick the wording. */
  private errorView(reason: NearbyFailure, repeat: number, permission?: 'denied' | 'prompt'): HintView {
    const platform = this.deps.native();
    return {
      kind: 'error',
      reason,
      repeat,
      native: !!platform,
      ...(platform ? { platform } : {}),
      ...(permission ? { permission } : {}),
    };
  }

  private toastReason(reason: NearbyFailure, permission?: 'denied' | 'prompt') {
    this.deps.toast(nearbyHint(this.errorView(reason, 0, permission), this.deps.lang()).text, reason === 'off' ? 8000 : 5000); // off: a path through Settings to read
  }
  /** Another screen's "Turn on location" (the planner): ask, say in a toast why it failed, as on a route, and then `then` either way. */
  locateThen(then: () => void): void {
    void this.deps
      .request('locate')
      .then(f => f.approximate && this.toastReason('approximate'))
      .catch((e: unknown) => this.toastReason(locateFailure(e), refusedPermission(e)))
      .then(then);
  }

  /** ◎ failed: the hint says why (worded differently on a repeat); `focusHintAction` when the retry came from the hint itself;
   *  `permission`, for a refusal, the state checked after the request. */
  fail(reason: NearbyFailure, focusHintAction = false, permission?: 'denied' | 'prompt'): void {
    this.pendingNow = false;
    this.originNow = null;
    this.deps.view.busy(false);
    this.failRepeat = failureRepeat(this.lastFailureNow, this.failRepeat, reason);
    this.lastFailureNow = reason;
    this.failedAt = Date.now();
    this.deps.syncHome();
    this.showHint(this.errorView(reason, this.failRepeat, permission));
    // Retrying from the hint's own button should leave focus there so the person can hear/try again; a fresh ◎ press keeps focus on
    // the map control.
    if (focusHintAction) this.deps.view.focusAction();
  }

  /** Rank around the origin and recentre on it. */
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
    // ◎ recentres on you: the zero-state sheet lists the nearby stops, so the map no longer frames or dims them. With none near too: in
    // another county they load only once you are found there. Abroad the map would show nothing, so it stays.
    const here = result.status === 'ok' || inTaiwan(origin.lat, origin.lon);
    if (here) this.deps.centre(origin, this.areaNow);
    // No card and no toast either way: the dot and the home sheet are the answer (the sheet says when nothing is near). Screen readers
    // hear the same short line. An approximate fix is the exception: the card says why the map shows an area, with the way to Settings.
    this.showHint(this.areaNow ? this.errorView('approximate', 0) : null);
    if (this.areaNow) return;
    const lang = this.deps.lang();
    const found = nearbyHint({ kind: 'results', result }, lang).text;
    if (result.status === 'ok' || !here) this.deps.announce(found);
    else {
      // The stops here may still be on their way, or may not have loaded: then those that are in say nothing about how near one is.
      const load = this.deps.loading(origin);
      const then = load === 'loading' ? tr(lang, '正在載入站牌資料', 'Loading stops…') : load === 'failed' ? stopsFailedText(lang) : found;
      this.deps.announce(tr(lang, `地圖已移到你的位置。${then}`, `Map moved to your location. ${then}`));
    }
  }

  /** Relocalize a successful nearby announcement without moving the map or requesting another fix. */
  reannounce(): void {
    const origin = this.originNow;
    if (!origin || this.pendingNow) return;
    const result = this.deps.find(origin, this.radius);
    if (result.status === 'ok') this.deps.announce(nearbyHint({ kind: 'results', result }, this.deps.lang()).text);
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
        this.areaNow = fix.approximate ? areaZoom(fix.accuracyM) : undefined;
        this.accuracyNow = fix.accuracyM; // in memory only; cleared on ✕, a stop opening, or the next ◎
        deps.forceHomeOrigin({ lat: fix.lat, lon: fix.lon, accuracy: fix.accuracyM });
        deps.syncHome();
        this.paint();
      },
      e => {
        cancel();
        if (token !== this.token) return;
        this.fail(locateFailure(e), fromHint, refusedPermission(e));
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
    const failed = (reason: NearbyFailure, permission?: 'denied' | 'prompt') => {
      done();
      deps.paintYou(); // no new fix: the dot shows its age
      this.toastReason(reason, permission);
    };
    // As on the free map: a request that never answers (an OS prompt, location switched off) must not leave ◎ busy.
    const cancel = deps.timer(NEARBY_WATCHDOG_MS, () => {
      if (token !== this.token || !this.pendingNow) return;
      this.token++; // a late answer no longer moves the map
      failed('timeout');
    });
    deps.request('locate').then(
      fix => {
        cancel();
        if (token !== this.token) return;
        done();
        deps.routeLocated(fix);
        if (fix.approximate) this.toastReason('approximate');
      },
      e => {
        cancel();
        if (token !== this.token) return;
        failed(locateFailure(e), refusedPermission(e));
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
