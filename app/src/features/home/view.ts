// features/home/view: the zero-state sheet's DOM and state: the drawer, the live-times watch, the origin it ranks from, the selected
// tab and the carousel. bootstrap.ts creates one; features/home/controller shows it on the free map and hides it for a stop, route or search.
// Rendering is ui/home-sheet.ts, the ranking core/zero-state.ts.
//
// Moved from ui/home-panel.ts (step 6.2) with the bodies unchanged but for the live times: a `home` watch of services/arrivals (`watch`
// in the Deps) in place of its own data/poller loop over `arrivals`, the same loop with the same ports and city.
import { DUR } from '../../ui/motion';
import type { DeviceClockEstimate } from '../../core/device-clock';
import type { ArrivalsResult, City, Id, Place, StaticIndex } from '../../core/types';
import type { Lang } from '../../core/i18n';
import { tr } from '../../core/i18n';
import type { LocateAvailability } from '../../core/location/locate-cycle';
import { HOME_AWAY, type DrawerSizes, type HomeStop } from '../../core/drawer';
import type { RecentsStore } from '../../core/recents';
import {
  homeModel,
  mapMarks,
  NO_MARKS,
  originAfterPan,
  HOME_DETAIL_MIN_ZOOM,
  resolveRecents,
  sameMarks,
  shouldRerank,
  type HomeModel,
  type HomeOrigin,
  type MapMarks,
} from '../../core/zero-state';
import type { LatLon } from '../../core/nearby';
import { distM } from '../../core/geo';
import { cityOfLocations } from '../../core/eta-clock';
import { HomeDrawer } from '../../ui/home-drawer';
import {
  HOME_TABS,
  homeLocationIds,
  renderHomeGlance,
  renderHomePanel,
  renderHomeTabBar,
  type HomeLocation,
  type HomeTab,
  loadingStops,
  stopsFailedText,
  type HomeView,
} from '../../ui/home-sheet';
import { firstVisible, focusControl, restoreFocus, snapshotFocus } from '../../ui/focus';
import { failedFetchAgeParts } from '../../core/refresh';
import { patchHtml } from '../../ui/patch-html';

/** A watch's loop, by the shape the sheet uses (services/arrivals `ArrivalsWatch`). */
export interface HomeArrivalsWatch {
  start(): void;
  stop(): void;
  /** Back online: poll now, whatever the backoff (data/poller `retryNow`). */
  retryNow(): void;
}

export interface HomePanelDeps {
  /** A `home` watch of these sides (services/arrivals `watch`); not started. `city` dates a result with no rows (core/eta-clock). */
  watch(
    request: { purpose: 'home'; locationIds: Id[]; city: City | undefined },
    handlers: { onResult(r: ArrivalsResult): void; onError(e: unknown): void },
  ): HomeArrivalsWatch;
  /** null until the stop data has loaded. */
  data(): { index: StaticIndex; places: readonly Place[]; locToPlace: ReadonlyMap<Id, Place> } | null;
  favorites(): readonly Id[];
  recents: RecentsStore;
  lang(): Lang;
  /** The device clock's offset from trusted time (data/trusted-time), when measured. Omitted: the device clock alone. */
  deviceClock?(): DeviceClockEstimate | null;
  /** The stop data could not be updated (the last refresh failed or was rejected): when the data in use was built. Null otherwise. */
  staleData?(): { builtAt: number } | null;
  /** The counties' stops, loaded on demand (services/sched-regions): where the sheet ranks from, whether some may
   *  still arrive or did not load, and asking again. */
  regions?: {
    readonly arriving: boolean;
    readonly arrivingNear?: boolean;
    near?(at: LatLon | null): void;
    failedAt(at: LatLon): boolean;
    retry(): Promise<void>;
  };
  /** A newer version needs an app update from the store, or null. */
  nativeUpdate?(): { store: 'ios' | 'android'; href: string } | null;
  /** The person put the update note away. */
  dismissNativeUpdate?(): void;
  /** Where the full sheet's top edge stops: just under the search bar. */
  topPx(): number;
  /** Room taken at the bottom (the journey bar's review variant); the sheet stands on it. */
  bottomPx?(): number;
  openSide(locationId: Id): void;
  openRoute(routeId: Id, direction: 0 | 1): void;
  unstar(locationId: Id): void;
  /** The sheet's visible height changed (every frame of a drag or settle). */
  onHeight(px: number, p: number, settled: boolean): void;
  /**
   * The carousel came to rest on a card: bring it into view. With `ms`, the person started a settle to a detent `bottomPx` tall over `ms`
   * (0: it jumps) with the card marked: centre it in the map left in view, in step with the sheet.
   */
  onActiveCard(locationId: Id, ms?: number, bottomPx?: number): void;
  /** The origin went back to the person's position (Back to you): their latest fix, or null to ask for one. */
  latestFix(): (LatLon & { accuracy: number | null }) | null;
  announce(text: string): void;
  /** The sheet starts moving (at most `maxPx` tall on the way) or comes to rest: the native map's touch-area hold. */
  motion?(moving: boolean, maxPx: number): void;
  /** The stops the map should highlight changed: the carousel card in view and the starred sides (none while hidden). */
  onMarks?(marks: MapMarks): void;
}

const TICK_MS = 15_000;

export class HomePanel {
  readonly el: HTMLElement;
  private glance: HTMLElement;
  private tabsBox: HTMLElement;
  private tabBar: HTMLElement;
  private panel: HTMLElement;
  private handle: HTMLButtonElement;
  /** The Nearby FAB (in #fabs): shown only while the sheet is put away, it brings the sheet back at peek (#465). */
  private reopenFab: HTMLButtonElement;
  /** The sheet rests put away below the screen (HOME_AWAY): out of the accessibility tree, its live times paused, the Nearby FAB up. */
  private putAway = false;
  private drawer: HomeDrawer;
  private input: { isDragging(): boolean; cancel(): void };
  private poller: HomeArrivalsWatch | null = null;
  private pollIds = '';
  private result: ArrivalsResult | null = null;
  /** The last poll failed: times already there stay, with how old they are, and sides without any say theirs are unavailable. */
  private failed = false;
  private tick = 0;
  private shown = false;
  private model: HomeModel | null = null;
  origin: HomeOrigin | null = null;
  location: HomeLocation = 'locating';
  /** Whether ◎ can find the person (the availability ◎'s look reads): the stop note points at ◎ only when it can. */
  locate: LocateAvailability = 'ok';
  tab: HomeTab = 'nearby';
  private holding = false;
  /** A finger (or the mouse button) is down on the sheet. */
  private down = false;
  private scrolling = 0;
  private pendingFix: (LatLon & { accuracy: number | null }) | null = null;
  private active = 0;
  /** The card to bring into view at the next paint (a stop just left), by identity. */
  private wantInView: Id | null = null;
  private peekPx = 180;
  /** A pan that came to rest while a finger held the sheet: applied when it lets go. */
  private pendingPan: { centre: LatLon; zoom: number } | null = null;
  /** Zoomed in enough to show a place (HOME_DETAIL_MIN_ZOOM): the card in view is highlighted on the map. */
  private detail = true;

  constructor(private deps: HomePanelDeps) {
    this.el = document.getElementById('home')!;
    this.handle = this.el.querySelector<HTMLButtonElement>('#home-handle')!;
    this.glance = this.el.querySelector<HTMLElement>('#home-glance')!;
    this.tabsBox = this.el.querySelector<HTMLElement>('#home-tabs')!;
    this.tabBar = this.el.querySelector<HTMLElement>('#home-tabbar')!;
    this.panel = this.el.querySelector<HTMLElement>('#home-panel')!;
    this.reopenFab = document.getElementById('home-fab') as HTMLButtonElement;
    this.drawer = new HomeDrawer(this.el, {
      sizes: () => this.sizes(),
      scroller: () => (this.drawer.p <= -0.5 ? this.panel : this.glance),
      onMove: (h, p, settled) => this.moved(h, p, settled),
      onHold: v => this.hold((this.down = v)),
      // The person moved the sheet to peek or mid, the card marked and the map not moved by hand since it was chosen: the sheet must not cover it.
      // Read once the settle has started (a drag out of put-away clears it just after): a sheet still away or hidden moves nothing.
      onSettle: (stop, ms, px) =>
        queueMicrotask(() => {
          const a = this.marks.active;
          if (a && a !== this.panned && this.shown && !this.putAway && stop >= 0 && stop < 2) this.deps.onActiveCard(a, ms, px);
        }),
    });
    this.input = this.drawer.bind(this.handle, () => this.track());
    this.el.addEventListener('click', e => this.click(e));
    this.el.addEventListener('animationend', e => {
      if (e.target === this.el && e.animationName === 'home-enter') this.el.classList.remove('is-entering');
    });
    this.tabBar.addEventListener('keydown', e => this.tabKey(e));
    this.handle.addEventListener('click', () => this.cycle());
    this.reopenFab.addEventListener('click', () => this.reopen());
    this.glance.addEventListener('scroll', () => this.heldBriefly(), { passive: true });
  }

  // ---- geometry
  sizes(): DrawerSizes {
    const h = innerHeight - (this.deps.bottomPx?.() ?? 0),
      full = Math.max(240, h - this.deps.topPx()),
      peek = Math.min(this.peekPx, full - 80),
      main = Math.min(full - 40, Math.max(peek + 140, Math.round(h * 0.52)));
    return { peek, main, full };
  }
  /** The visible height, or 0 while hidden. */
  visibleHeight(): number {
    return this.shown ? Math.round(this.drawer.height()) : 0;
  }
  get detent(): HomeStop {
    return this.drawer.detent;
  }
  get isShown(): boolean {
    return this.shown;
  }
  private track(): HTMLElement | null {
    return this.glance.querySelector<HTMLElement>('.hc-track');
  }
  /** Peek shows the note and the carousel: measure where that ends, plus the bottom safe area. */
  private measurePeek() {
    const end = this.glance.querySelector<HTMLElement>('.home-peek-end');
    if (!end || this.el.classList.contains('is-full')) return; // the glance is not laid out at full
    const safe = parseFloat(getComputedStyle(this.el).paddingBottom) || 0;
    // From the sheet's top edge to the end of the carousel, as laid out (scrolling the glance does not move the peek).
    const top = end.getBoundingClientRect().top - this.el.getBoundingClientRect().top + this.glance.scrollTop;
    const px = Math.ceil(top + 10 + safe);
    if (Math.abs(px - this.peekPx) > 1) {
      this.peekPx = Math.max(96, px);
      this.drawer.layout();
    }
  }
  private moving = false;
  private moved(h: number, p: number, settled: boolean) {
    // The native map measures the page's touch areas; while the sheet moves it holds one area covering the sheet's whole path.
    if (!settled && !this.moving) {
      this.moving = true;
      this.deps.motion?.(true, this.sizes().full);
    } else if (settled && this.moving) {
      this.moving = false;
      this.deps.motion?.(false, 0);
    }
    const full = p <= -0.5;
    this.el.classList.toggle('is-full', full);
    this.syncMarks(); // the card in view is highlighted only while the carousel shows
    this.glance.toggleAttribute('inert', full);
    this.tabsBox.toggleAttribute('inert', !full);
    if (settled) {
      // The scrolling part fits the visible height only once at rest: a drag never re-lays out the list.
      this.el.style.setProperty('--home-visible', `${Math.round(h)}px`);
      this.el.classList.toggle('is-peek', p >= 0.995);
      this.handle.setAttribute('aria-label', this.handleLabel());
    }
    this.deps.onHeight(this.shown ? h : 0, p, settled);
    // Put away only once it rests there; any frame on the way back (a settle to peek) brings it back at once. Last: coming back paints,
    // which can re-lay the drawer out (measurePeek), and that inner frame's height must be the one left standing.
    this.setPutAway(this.shown && (settled ? p >= 2 : this.putAway && p >= 2));
  }
  private handleLabel() {
    const lang = this.deps.lang(),
      d = this.drawer.detent;
    return d === 1
      ? tr(lang, '展開附近站牌面板', 'Expand the nearby stops panel')
      : d === 0
        ? tr(lang, '全開附近站牌面板', 'Open the nearby stops panel fully')
        : tr(lang, '收合附近站牌面板', 'Collapse the nearby stops panel');
  }
  /**
   * The sheet comes to rest put away, or leaves it. Put away it is hidden and inert (no touch area on a native map, nothing for a screen
   * reader), its live times stop and the card in view is no longer marked on the map (the starred sides still are); the Nearby FAB shows
   * in its place. Coming back paints it, which restarts the live times.
   */
  private setPutAway(away: boolean) {
    if (away === this.putAway) return;
    this.putAway = away;
    this.el.classList.toggle('is-put-away', away);
    this.el.toggleAttribute('inert', away);
    this.syncReopenFab();
    if (away) {
      // Focus inside a sheet that leaves (a swipe by a screen-reader user) goes to the control that brings it back.
      if (this.el.contains(document.activeElement)) focusControl(this.reopenFab, false);
      this.stopPolling();
      this.syncMarks();
    } else this.paint();
  }
  private syncReopenFab() {
    const lang = this.deps.lang(),
      label = tr(lang, '拉回站牌面板', 'Bring back the stops panel');
    this.reopenFab.hidden = !(this.shown && this.putAway);
    if (this.reopenFab.getAttribute('aria-label') !== label) {
      this.reopenFab.setAttribute('aria-label', label);
      this.reopenFab.title = label;
    }
  }
  /**
   * The Nearby FAB: the sheet back at peek as it was, with its starred and nearby sides. It never asks for a fix and never moves the
   * map.
   */
  private reopen() {
    if (!this.shown) return;
    const hadFocus = document.activeElement === this.reopenFab;
    this.drawer.settle(1, true, 0);
    this.setPutAway(false); // at once (after the settle starts, so a re-layout reads it as moving), so the handle can take focus now
    if (hadFocus) focusControl(this.handle, false);
  }
  private cycle() {
    if (this.input.isDragging()) return;
    const d = this.drawer.detent;
    this.drawer.settle(d === 1 ? 0 : d === 0 ? -1 : 1, true, 0, true);
  }

  // ---- visibility
  show(stop: HomeStop = 1) {
    if (!this.shown) {
      this.shown = true;
      this.endLeaving();
      this.el.hidden = false;
      this.paint();
      this.drawer.layout();
      this.drawer.settle(stop, false); // paint() above started the live-times poll
      this.tick = window.setInterval(() => this.paint(), TICK_MS);
    } else if (stop !== this.drawer.detent) {
      this.drawer.settle(stop);
      if (stop !== HOME_AWAY) this.setPutAway(false); // at once, as HomePanel.settle does (openTab focuses the tab bar next)
    }
  }
  /**
   * Come back at peek as a stop sheet leaves (closing a stop): the sheet rises into place under the leaving one, in the same movement,
   * instead of appearing once it has gone.
   */
  enter() {
    if (this.shown) return;
    this.show(1);
    this.el.classList.remove('is-entering');
    void this.el.offsetWidth; // restart the entrance if it was cut short
    this.el.classList.add('is-entering');
  }
  hide() {
    this.el.classList.remove('is-entering');
    if (!this.shown) return;
    this.shown = false;
    this.input.cancel();
    this.drawer.cancel();
    this.pendingPan = null;
    const wasAway = this.putAway;
    // It comes back at peek (features/home/controller syncHome), never put away: leave that rest now, so showing it again never passes
    // through it (a layout at the old rest would pause the live times it has just started). Cleared here, not through setPutAway, which
    // would paint a sheet that is gone.
    if (this.putAway) {
      this.putAway = false;
      this.el.classList.remove('is-put-away');
      this.el.removeAttribute('inert');
      this.syncReopenFab();
    }
    // It sinks away under what opens over it (style.css #home.is-leaving), then leaves the page; nothing in it takes a touch meanwhile.
    // Put away, it was off the screen already: it goes at once (the settle to peek below must not flash it up first).
    if (wasAway) this.el.hidden = true;
    else {
      this.el.classList.add('is-leaving');
      this.el.setAttribute('inert', '');
      this.leaveTm = window.setTimeout(() => this.endLeaving(), DUR.s);
    }
    if (this.drawer.detent === HOME_AWAY) this.drawer.settle(1, false);
    this.stopPolling();
    clearInterval(this.tick);
    if (this.moving) {
      this.moving = false;
      this.deps.motion?.(false, 0); // a settle cut short never reaches its resting frame
    }
    this.deps.onHeight(0, 1, true);
    this.syncMarks();
  }
  private leaveTm = 0;
  private endLeaving() {
    clearTimeout(this.leaveTm);
    if (!this.el.classList.contains('is-leaving')) return;
    this.el.classList.remove('is-leaving');
    if (!this.putAway) this.el.removeAttribute('inert');
    if (!this.shown) this.el.hidden = true;
  }
  /** Step aside while the search box has focus (the keyboard and the results need the room); back when it loses it. */
  setAway(away: boolean) {
    this.el.classList.toggle('away', away);
  }
  /** Raise the sheet to full on one tab (⋯ → 收藏站牌). */
  openTab(tab: HomeTab) {
    this.tab = tab;
    this.show(-1);
    this.drawer.settle(-1);
    this.paint();
    requestAnimationFrame(() => focusControl(this.tabBar.querySelector<HTMLElement>(`[data-tab="${tab}"]`), false));
  }
  layout() {
    if (!this.shown) return;
    this.measurePeek();
    this.drawer.layout();
  }

  // ---- origin and location
  setLocation(state: HomeLocation, locate: LocateAvailability = 'ok') {
    if (state === this.location && locate === this.locate) return;
    this.location = state;
    this.locate = locate;
    this.paint();
  }
  /** A fix from the location watch: re-rank only when the policy says so, and never under a finger. */
  offerFix(fix: LatLon & { accuracy: number | null }) {
    if (this.holding) {
      this.pendingFix = fix;
      return;
    }
    if (!shouldRerank(this.origin, fix, false)) return;
    this.origin = { lat: fix.lat, lon: fix.lon, accuracyM: fix.accuracy, source: 'you' };
    this.paint(true);
  }
  /** ◎ or Back to you: rank from this fix now, whatever the policy. A pan queued under a finger before it is dropped, so letting go
   *  does not re-rank from the map centre over this fix. */
  forceOrigin(fix: LatLon & { accuracy: number | null }) {
    this.pendingPan = null;
    this.origin = { lat: fix.lat, lon: fix.lon, accuracyM: fix.accuracy, source: 'you' };
    this.paint(true);
  }
  /**
   * A stop was left for the map (docs/stop-sheet-peek-design.md): that side becomes card 0 and the sheet ranks around it until ◎ or
   * Back to you. A side that is already a card here leaves the ranking alone and is brought into view instead.
   */
  showStop(locId: Id, at: LatLon) {
    this.view(); // rank from the current origin first: the check is against the carousel as it is now
    if (!this.model?.carousel.some(s => s.locationId === locId))
      this.origin = { lat: at.lat, lon: at.lon, accuracyM: null, source: 'stop', pin: locId };
    this.wantInView = locId;
    this.panned = null;
    this.paint();
  }
  /**
   * A place opened on the map by the app's own camera (an MRT station's card, from search or a tap): the map now shows it, so the sheet
   * ranks around it as after a pan there of the person's own (originAfterPan): a stop left earlier, far from it, no longer names the sheet.
   * True when it now ranks from there, not from the person.
   */
  showPlace(at: LatLon): boolean {
    this.pendingPan = null;
    const next = originAfterPan(this.origin, at, this.deps.latestFix());
    if (!next) return false;
    this.origin = next;
    this.paint(true);
    return next.source !== 'you';
  }
  /** The person's fix is gone (permission revoked): keep a map-centre origin, drop theirs. */
  clearFix() {
    if (this.origin?.source === 'you') {
      this.origin = null;
      this.paint(true);
    }
  }
  /**
   * The map came to rest. After a pan of the person's own the map is the sheet's context: far enough from where it ranks from, it ranks from
   * the new centre (or from the person, back near them; originAfterPan). Never under a finger: a held sheet takes it when it lets go.
   */
  mapMoved(centre: LatLon, byUser: boolean, zoom = Infinity) {
    if (byUser) this.panned = this.marks.active;
    if (!this.shown || !byUser || !this.deps.data()) return;
    if (this.holding) {
      this.pendingPan = { centre, zoom };
      return;
    }
    const next = originAfterPan(this.origin, centre, this.deps.latestFix(), zoom);
    if (!next) return;
    const first = this.model?.carousel[0]?.locationId;
    this.origin = next;
    this.paint(true);
    const m = this.model,
      lang = this.deps.lang();
    if (m?.carousel[0]?.locationId === first) return; // said only when the sheet's first card changed: no chatter while exploring the map
    if (next.source === 'you') this.deps.announce(tr(lang, '依你的位置排序', 'Ranked from your location'));
    else
      this.deps.announce(
        m && m.nearby.length
          ? tr(lang, `地圖中心附近有 ${m.nearby.length} 個站位`, `${m.nearby.length} boarding sides near the map centre`)
          : tr(lang, '地圖中心附近沒有站位', 'No boarding sides near the map centre'),
      );
  }
  private hold(v: boolean) {
    this.holding = v;
    if (v || this.scrolling) return;
    const f = this.pendingFix,
      pan = this.pendingPan;
    this.pendingFix = this.pendingPan = null;
    if (pan) this.mapMoved(pan.centre, true, pan.zoom);
    if (f) this.offerFix(f);
    if (this.paintPending) this.paint();
  }
  /** New times arrived under a finger: painted once it lets go, so a swipe or scroll is never cut short. */
  private paintPending = false;
  /** A repaint just put the carousel back at its offset; its scroll event is skipped once. */
  private restoring = false;
  /** Scrolling the carousel or the list counts as holding the sheet for a moment after it stops. */
  private heldBriefly() {
    clearTimeout(this.scrolling);
    this.holding = true;
    this.scrolling = window.setTimeout(() => {
      this.scrolling = 0;
      this.hold(this.down); // a finger that came to rest after the scroll still holds it
    }, 700);
  }

  // ---- data
  /** Favourites, language or the stop data changed. */
  refresh() {
    this.paint(true);
  }
  /** Poll every side the sheet shows; a new set of sides starts a new poller (the old result still covers the sides it was fetched for). */
  private startPolling(view: HomeView) {
    if (this.putAway) return; // no live times until it comes back (setPutAway stopped them)
    const ids = homeLocationIds(view.model, view.recents);
    const key = ids.join(',');
    if (key === this.pollIds && this.poller) return;
    this.pollIds = key;
    this.poller?.stop(); // `failed` stays: ranking other sides does not make the times newer
    this.poller = null;
    if (!ids.length || !this.shown) return;
    // Sides all served by one city's routes: an empty result is polled on that city's clock (data/poller), not Taipei's.
    const city = this.modelIndex ? cityOfLocations(this.modelIndex, ids) : undefined;
    this.poller = this.deps.watch(
      { purpose: 'home', locationIds: ids, city },
      {
        onResult: r => {
          this.result = r;
          this.covered = new Set(ids);
          this.failed = false;
          this.paint();
        },
        onError: () => {
          if (!this.failed) this.deps.announce(failedFetchAgeParts(0, 0, this.deps.lang())[0]); // once, not at every retry
          this.failed = true;
          this.paint();
        },
      },
    );
    this.poller.start();
  }
  /** Hidden or put away: no live times. `failed` stays with the times it is about, which are no newer when the sheet comes back. */
  private stopPolling() {
    this.poller?.stop();
    this.poller = null;
    this.pollIds = '';
  }
  /** Back online: ask at once if the last poll failed. Times that are still good keep their schedule, so a signal that comes and goes
   *  adds no requests. */
  retryNow() {
    if (this.failed || this.result?.failedSources) this.poller?.retryNow();
  }
  /** The sides `result` was fetched for. */
  private covered: ReadonlySet<string> | null = null;
  private modelKey = '';
  private modelIndex: StaticIndex | null = null;
  private recentsFor: {
    list: readonly unknown[];
    index: StaticIndex;
    locToPlace: ReadonlyMap<Id, Place>;
    key: string;
    recents: HomeView['recents'];
  } | null = null;
  private view(): HomeView | null {
    const d = this.deps.data();
    if (!d) return null;
    const lang = this.deps.lang(),
      favorites = this.deps.favorites();
    // Ranking scans every place: rebuild only when the origin, the favourites, the language or the data changed (not per tick or poll).
    const o = this.origin,
      key = `${lang}|${favorites.join(',')}|${o ? `${o.lat},${o.lon},${o.accuracyM},${o.source}` : ''}`;
    if (!this.model || key !== this.modelKey || d.index !== this.modelIndex) {
      this.model = homeModel({ index: d.index, places: d.places, favorites, locToPlace: d.locToPlace, origin: o, lang });
      this.modelKey = key;
      this.modelIndex = d.index;
      this.deps.regions?.near?.(o); // before `arriving` is read below
    }
    // The recents list is replaced on every change (RecentsStore), so the same list, data and key resolve to the same rows: kept across
    // ETA ticks, which would otherwise label each recent side again.
    const list = this.deps.recents.list(),
      rk = this.recentsFor;
    const recents =
      rk && rk.list === list && rk.index === d.index && rk.locToPlace === d.locToPlace && rk.key === key
        ? rk.recents
        : resolveRecents(list, { index: d.index, locToPlace: d.locToPlace, favorites, origin: this.origin, lang });
    this.recentsFor = { list, index: d.index, locToPlace: d.locToPlace, key, recents };
    return {
      model: this.model,
      result: this.result,
      now: Date.now(),
      lang,
      deviceClock: this.deps.deviceClock?.() ?? null,
      staleData: this.deps.staleData?.() ?? null,
      stopsArriving: this.deps.regions?.arriving ?? false,
      moreArriving: this.deps.regions?.arrivingNear ?? false,
      stopsFailed: !!o && (this.deps.regions?.failedAt(o) ?? false),
      nativeUpdate: this.deps.nativeUpdate?.() ?? null,
      location: this.location,
      locate: this.locate,
      tab: this.tab,
      recents,
      failed: this.failed,
      covered: this.covered,
      // Walk times are always from the person (not the stop or map centre the sheet may rank from); none without a fix.
      fromYou: s => {
        const f = this.deps.latestFix(),
          l = d.index.locations[s.locationId];
        return f && l ? distM(f.lat, f.lon, l.lat, l.lon) : null;
      },
    };
  }

  // ---- rendering
  /** Re-render. `reranked`: the order may have changed, so the carousel goes back to its first card. */
  paint(reranked = false) {
    if (!this.shown) return;
    if (this.putAway) return this.syncReopenFab(); // nobody sees it: painted when it comes back (setPutAway); the FAB follows the language
    if (this.holding && !reranked) {
      this.paintPending = true;
      return;
    }
    this.paintPending = false;
    // The card in view, by identity: the order can change between paints (a star added while a stop was open), and a pixel offset would
    // then show a different card than the one left in view.
    const want = this.wantInView,
      inView = want ?? this.model?.carousel[this.active]?.locationId ?? null;
    if (want) reranked = false; // keep the wanted card, wherever the new order puts it
    this.wantInView = null;
    const carousel = this.model?.carousel;
    const v = this.view();
    const snap = snapshotFocus(this.el, document.activeElement);
    const listTop = this.glance.scrollTop,
      panelTop = this.panel.scrollTop,
      trackLeft = this.track()?.scrollLeft ?? 0;
    // New times for the same cards and rows (an ETA tick) change only their text in place: the elements keep their scroll and focus, and
    // nothing is rebuilt (ui/patch-html). Another shape (a bus more or less on a card, a note) leaves every card that is still there in
    // the page too: a screen reader on one keeps its place.
    let patched = false;
    if (!v) {
      this.glance.innerHTML = `<p class="home-empty">${loadingStops(this.deps.lang())}</p><div class="home-peek-end"></div>`;
      this.tabBar.innerHTML = '';
      this.panel.innerHTML = '';
    } else {
      const glance = patchHtml(this.glance, renderHomeGlance(v), { morph: true }),
        bar = patchHtml(this.tabBar, renderHomeTabBar(v.tab, v.lang)),
        panel = patchHtml(this.panel, renderHomePanel(v), { morph: true });
      patched = glance && bar && panel && !reranked && !want && v.model.carousel === carousel; // a wanted card is scrolled to below
      this.panel.setAttribute('aria-labelledby', `home-tab-${v.tab}`);
      this.el.setAttribute('aria-label', tr(v.lang, '附近與已加星號的站牌', 'Nearby and starred stops'));
    }
    const track = this.track();
    if (!patched) {
      this.glance.scrollTop = listTop;
      this.panel.scrollTop = panelTop;
    }
    // Patched: the same carousel in the same order, still at its offset: only the card marks the patch reset are put back.
    if (track && patched) this.syncDots();
    else if (track) {
      const keep = reranked || !v ? -1 : v.model.carousel.findIndex(s => s.locationId === inView);
      this.active = Math.max(0, keep);
      // Same card at the same offset: keep it exactly (mid-swipe); the card moved: scroll to it; gone or re-ranked: the first card.
      const left = keep < 0 ? 0 : this.indexAt(track, trackLeft) === keep ? trackLeft : this.startOf(track, keep);
      // The restore's own scroll event is not a person scrolling: it must not count as holding the sheet.
      track.onscroll = () => (track.scrollLeft === left && this.restoring ? (this.restoring = false) : this.trackScrolled());
      this.restoring = left !== track.scrollLeft; // no scroll event where it already is
      track.scrollLeft = left;
      this.syncDots();
    }
    if (snap) restoreFocus(this.el, snap, () => firstVisible(this.handle), true);
    this.syncMarks(); // the stars and the card in view (also with no carousel)
    this.measurePeek(); // also when patched: a new language or a note that wraps can change the peek's height
    this.handle.setAttribute('aria-label', this.handleLabel());
    this.syncReopenFab(); // its label follows the language
    if (v) this.startPolling(v);
  }
  /** The scroll offset that brings card `k` to the start of the track. */
  private startOf(track: HTMLElement, k: number): number {
    const slots = track.querySelectorAll<HTMLElement>('.hc-slot');
    return slots[k] && slots[0] ? slots[k].offsetLeft - slots[0].offsetLeft : 0;
  }
  /** The card a scroll offset shows: the last one whose start it has reached, or the last card once the track is scrolled to its end. */
  private indexAt(track: HTMLElement, scrollLeft: number): number {
    const n = track.querySelectorAll('.hc-slot').length;
    if (n && scrollLeft + track.clientWidth >= track.scrollWidth - 4) return n - 1;
    let i = 0;
    for (let k = 1; k < n; k++) if (this.startOf(track, k) <= scrollLeft + 4) i = k;
    return i;
  }
  private trackScrolled() {
    this.heldBriefly();
    const track = this.track();
    if (!track || !track.querySelector('.hc-slot')) return;
    const i = this.indexAt(track, track.scrollLeft);
    if (i === this.active) return;
    this.active = i;
    this.syncDots();
    clearTimeout(this.activeTimer);
    this.activeTimer = window.setTimeout(() => {
      const s = this.model?.carousel[this.active];
      if (s) this.deps.onActiveCard(s.locationId);
    }, 250);
  }
  private activeTimer = 0;
  private syncDots() {
    this.glance.querySelectorAll<HTMLElement>('.hc-dots i').forEach((d, k) => d.classList.toggle('on', k === this.active));
    this.glance.querySelectorAll<HTMLElement>('.hc-slot').forEach((d, k) => d.classList.toggle('is-active', k === this.active));
    this.syncMarks();
  }
  private marks: MapMarks = NO_MARKS;
  /** The card marked when the person last moved the map by hand (until another card is chosen): a settle leaves the map where they put it. */
  private panned: Id | null = null;
  /** The map came to rest at this zoom: over a district (below HOME_DETAIL_MIN_ZOOM) the card in view is not highlighted. */
  mapZoom(zoom: number) {
    const detail = !(zoom < HOME_DETAIL_MIN_ZOOM);
    if (detail === this.detail) return;
    this.detail = detail;
    this.syncMarks();
  }
  /** Tell the map which stops to highlight, when that changes. */
  private syncMarks() {
    // The card in view is marked only while the carousel shows: not at full, nor put away.
    const m = mapMarks(this.model, this.active, this.shown, this.putAway || this.el.classList.contains('is-full'), this.detail);
    if (sameMarks(m, this.marks)) return;
    this.marks = m;
    this.deps.onMarks?.(m);
  }

  // ---- input
  private click(e: MouseEvent) {
    const t = e.target as HTMLElement;
    const btn = t.closest<HTMLButtonElement>('button');
    if (!btn || !this.el.contains(btn)) return;
    if (btn.dataset.unstar) {
      this.deps.unstar(btn.dataset.unstar);
      this.deps.announce(tr(this.deps.lang(), '已移除星號', 'Star removed'));
      return;
    }
    if (btn.dataset.tab) {
      this.selectTab(btn.dataset.tab as HomeTab);
      return;
    }
    if (btn.dataset.loc) {
      this.deps.openSide(btn.dataset.loc);
      return;
    }
    if (btn.dataset.route) {
      this.deps.openRoute(btn.dataset.route, btn.dataset.dir === '1' ? 1 : 0);
      return;
    }
    switch (btn.dataset.homeAction) {
      case 'dismiss-update':
        this.deps.dismissNativeUpdate?.();
        this.paint();
        break;
      case 'retry-stops':
        void this.retryStops();
        break;
      case 'clear-recents':
        this.deps.recents.clear();
        this.paint();
        this.deps.announce(tr(this.deps.lang(), '已清除最近紀錄', 'Recents cleared'));
        focusControl(this.tabBar.querySelector<HTMLElement>('[aria-selected="true"]'), false);
        break;
    }
  }
  /** The rider asked for the stops that did not load: the button says it is trying, and a screen reader hears how it ended. */
  private async retryStops() {
    const { regions, announce, lang } = this.deps;
    const at = this.origin;
    if (!regions || !at || regions.arriving) return;
    await regions.retry();
    announce(regions.failedAt(at) ? stopsFailedText(lang()) : tr(lang(), '站牌已載入', 'Stops loaded'));
  }
  private selectTab(tab: HomeTab, focus = false) {
    if (tab === this.tab) return;
    this.tab = tab;
    this.panel.scrollTop = 0;
    this.paint();
    if (focus) focusControl(this.tabBar.querySelector<HTMLElement>(`[data-tab="${tab}"]`), false);
  }
  private tabKey(e: KeyboardEvent) {
    const i = HOME_TABS.indexOf(this.tab),
      n = HOME_TABS.length;
    const next =
      e.key === 'ArrowRight' ? (i + 1) % n : e.key === 'ArrowLeft' ? (i + n - 1) % n : e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : -1;
    if (next < 0) return;
    e.preventDefault();
    this.selectTab(HOME_TABS[next]!, true);
  }

  /** For the debug hooks and browser flows. */
  debugState() {
    return {
      shown: this.shown,
      detent: this.drawer.detent,
      tab: this.tab,
      origin: this.origin,
      location: this.location,
      carousel: this.model?.carousel.map(s => s.locationId) ?? [],
      active: this.active,
      marks: this.marks,
      nearby: this.model?.nearby.map(s => s.locationId) ?? [],
      starred: this.model?.starred.map(s => s.locationId) ?? [],
      polling: this.pollIds,
    };
  }
  settle(stop: HomeStop) {
    this.drawer.settle(stop);
    if (stop !== HOME_AWAY) this.setPutAway(false);
  }
}
