// features/search/screen: search's wiring (step 6.3). It builds the bus route keypad (features/search/keypad) and the search box's
// controller (features/search/controller), keypad first: the search controller's focus listener must see whether search was already up
// before that one opens the results. It holds what bootstrap.ts kept around them: the keypad's session context, a hit's walking minutes,
// the results' reach (`fitResults`), leaving search (`exitSearch`, `closeSearchForAction`), Search
// as a destination (`enterNavigation`, `overlayState`), choosing a hit and the page's pointer listeners that end or close it.
//
// Moved from main.ts with the bodies unchanged: bootstrap.ts's objects and functions come in through `SearchScreenDeps` under their old
// names, so each body reads as before with `d.` in front. The search destination's mount (applySearchFrame, with the map's state) and
// the ride search panel (features/follow) stay in bootstrap.ts. What Back and Escape close is shell/back-handlers, which calls in here.

import type { Analytics } from '../../analytics';
import { distM } from '../../core/geo';
import type { Lang } from '../../core/i18n';
import type { CameraSnapshot, SearchFrame } from '../../core/navigation';
import {
  EMPTY_CONTEXT,
  emptyStateTrunks,
  keypadFixUsable,
  nearbyBoost,
  routeDistances,
  type KeypadContext,
  type RouteKeyCatalog,
} from '../../core/route-keys';
import type { Camera } from '../../core/scene';
import type { SearchHit, SearchIndex } from '../../core/search';
import type { KeypadSide } from '../../core/settings';
import type { Place, StaticIndex } from '../../core/types';
import { WALK_MAX_STRAIGHT_M, walkMinutes } from '../../core/walk';
import { HOME_COARSE_M } from '../../core/zero-state';
import type { LocationState } from '../../ports/location';
import type { Router } from '../../shell/router';
import type { UserFix } from '../../core/user-fix';
import { SearchController, type MetroSectionAt } from './controller';
import type { PlaceListHtml } from './place-list';
import { wantsPlaces, type PlaceRow, type PlaceState } from './places';
import { RouteKeypad } from './keypad';
import { DUR } from '../../ui/motion';
import { onOutsideTouch } from '../../ui/outside-touch';

/** bootstrap.ts's objects and free functions, under the names the moved bodies use. */
export interface SearchScreenDeps {
  /** bootstrap.ts's `$`: the page's element by id. */
  $<T extends HTMLElement = HTMLElement>(id: string): T;
  analytics?: Analytics;
  searchIndex(): SearchIndex;
  uiLang(): Lang;
  settings: { get(): { readonly keypadSide: KeypadSide } };
  /** The stop data is in (bootstrap.ts `dataLoaded`), and its promise. */
  dataLoaded(): boolean;
  dataReady: Promise<unknown>;
  /** Other cities' routes are still loading (services/sched-regions). */
  regionsLoading?(): boolean;
  /** Places and addresses cannot be searched where the map is (core/city-gaps). */
  noPlacesHere?(): boolean;
  routeKeyCatalog(): RouteKeyCatalog | null;
  catIndex(): StaticIndex;
  placeOf(placeId: string): Place | undefined;
  userFix(): UserFix | null;
  locationService: { readonly state: { get(): LocationState } };
  homeStore: { favorites(): readonly string[] };
  haptic(): void;
  /** The follow view (features/follow, by shape: features/search imports no other feature). */
  follow: { readonly riding: boolean; suspend(): void };
  rideSearchActive(): boolean;
  closeRideSearch(): void;
  /** Escape in the search box (focusInput false) or its results (true), which the search controller's own listener stops there. */
  searchEscape(focusInput: boolean): void;
  router: Router;
  goBack(): void;
  flushPendingClose(): void;
  syncCurrentFrame(): void;
  syncScreenState(): void;
  updateNavControls(): void;
  syncBrowserBackArmed(): void;
  snapshotCamera(): CameraSnapshot;
  cameraSnapshot(c: Camera): CameraSnapshot;
  focusKeyIn(scope: HTMLElement): string | undefined;
  setText(el: HTMLElement, text: string): void;
  ctl: { readonly hasPlace: boolean; readonly free: Camera | null | undefined };
  /** The map's search and nearby marks (the renderer host's `stops`, by shape). */
  adapter: { readonly stops: { setContext(ctx: { search?: readonly string[] | null }): void } };
  /** features/home's HomeController, by shape: the results opened or closed. */
  homeCtl: { syncCardLanes(): void };
  /** The stop session, by shape: a stop is open. */
  stopSession: { readonly place: unknown };
  /** features/route's RouteScreenController, by shape: a route hit opens its route. */
  routeScreen: {
    open(
      routeId: string,
      requested: undefined,
      entry: { source: 'search'; near: { lat: number; lon: number } | null; badge: { name: string; nameEn?: string } },
    ): unknown;
  };
  /** features/stop's screen and sheet, by shape: a stop hit opens its stop on its nearest side. */
  stopScreen: { selectPlace(placeId: string): void };
  stopView: { focusStopSide(): void };
  /** Place search (app/place-source.ts, by shape): absent, search shows buses only. */
  places?: {
    readonly state: PlaceState | 'idle';
    ensure(): Promise<void>;
    search(q: string, lang: Lang, from: { lat: number; lon: number } | null): PlaceRow[];
    html(rows: readonly PlaceRow[], lang: Lang, lead: boolean): PlaceListHtml;
    refine(q: string): Promise<boolean>;
    retry(): void;
  };
  /** A place row was chosen (search has closed): plan to it, or show it when it is outside the planning area. */
  choosePlace?(row: PlaceRow): void;
  /** MRT stations in search (features/metro): the section for a query, and the station sheet for a chosen row (search has closed). */
  metro?: {
    section(q: string): { html: string; count: number; at: MetroSectionAt } | null;
    choose(i: number): void;
    plan(i: number): void;
  };
  /** Plan a trip to a stop, or from it (a stop row's directions button). `leave` closes search, once the planner can open. */
  planToStop?(placeId: string, leave: () => void): void;
  planStopLabel?(placeId: string): string;
}

export class SearchScreenController {
  readonly qi: HTMLInputElement;
  readonly res: HTMLElement;
  readonly keypad: RouteKeypad;
  readonly searchCtl: SearchController;
  /** The full-screen search panel covers the map on a phone-sized screen, upright or on its side (style.css, the same query); a wider,
   *  taller screen keeps the results as a dropdown. */
  readonly searchCoversMap = matchMedia('(max-width: 699px), (orientation: landscape) and (max-height: 500px)');
  private mapSearchCtx: { layer: unknown; key: string } | null = null;
  /** Leaving the full-screen panel: the copy of the last results that rises away, and the timer that ends the leaving. */
  private ghost: HTMLElement | null = null;
  private leaveTm = 0;
  private cities: Partial<typeof import('./rows-apart')> = {};
  private citiesAsked = false;

  constructor(private readonly d: SearchScreenDeps) {
    const { $ } = d;
    const qi = (this.qi = $<HTMLInputElement>('q')),
      res = (this.res = $('results'));
    const searchCoversMap = this.searchCoversMap;
    // Before the search controller: its focus listener must see whether search was already up before that one opens the results.
    const keypad = (this.keypad = new RouteKeypad({
      input: qi,
      root: $('routekeys'),
      toggle: $<HTMLButtonElement>('q-keys'),
      results: res,
      caret: $('q-caret'),
      lang: () => d.uiLang(),
      side: () => d.settings.get().keypadSide,
      ready: () => d.dataLoaded(),
      catalog: () => d.routeKeyCatalog(),
      sessionContext: () => this.keypadContext(),
      searchActive: () => !res.hidden || d.router.mounted === 'search',
      engaged: () => document.body.classList.contains('search-full') || d.rideSearchActive(),
      preferKeys: () => matchMedia('(pointer: coarse)').matches,
      feedback: () => d.haptic(),
      onQuery: () => searchCtl.showFromKeypad(),
      onLayout: () => {
        this.fitResults();
        d.syncBrowserBackArmed(); // the keypad is a Back target while it is up
      },
    }));
    const searchCtl = (this.searchCtl = new SearchController({
      analytics: d.analytics,
      input: qi,
      results: res,
      status: $('searchstatus'),
      index: () => d.searchIndex(),
      lang: () => d.uiLang(),
      dataLoaded: () => d.dataLoaded(),
      dataReady: d.dataReady,
      setMapContext: ids => {
        // The full-screen panel covers the map: marks there could not be seen, so none are sent.
        if (ids && searchCoversMap.matches) ids = null;
        // Only when the marked stops change: a keypad tap that changes route hits only must not touch the map.
        const layer = d.adapter.stops,
          key = ids === null ? '' : ids.join('|') || '-';
        d.homeCtl.syncCardLanes(); // the results opened or closed
        if (this.mapSearchCtx?.layer === layer && this.mapSearchCtx.key === key) return;
        this.mapSearchCtx = { layer, key };
        layer?.setContext({ search: ids });
      },
      onOpen: () => d.syncBrowserBackArmed(), // the transient results overlay is a consumable Back target
      enterNavigation: () => this.enterNavigation(),
      choose: h => this.chooseHit(h),
      planTo: () => (!d.planToStop || d.follow.riding ? null : h => d.planToStop!(h.placeId, () => this.leaveForPlan())),
      planLabel: id => d.planStopLabel?.(id) ?? '',
      escape: focusInput => d.searchEscape(focusInput),
      onScroll: () => {
        if (d.router.nav.current.kind !== 'search') return;
        d.router.update(f => (f.kind === 'search' ? { ...f, resultsScrollTop: res.scrollTop, resultsScrollLeft: res.scrollLeft } : f));
      },
      options: () => ({
        routesFirst: keypad.mode === 'keys',
        routeBoost: id => nearbyBoost(keypad.ctx.distM.get(id)),
        ...this.cities,
      }),
      onClose: () => keypad.collapse(),
      walkMinutes: h => this.walkMinutes(h),
      regionsLoading: () => !!d.regionsLoading?.(),
      noPlacesHere: () => !!d.noPlacesHere?.(),
      places: d.places && {
        wants: q => wantsPlaces(q, d.routeKeyCatalog()?.prefixSet ?? null),
        state: () => d.places!.state,
        ensure: () => void d.places!.ensure(),
        rows: q => {
          const f = d.userFix();
          const rows = d.places!.search(q, d.uiLang(), f ? { lat: f.lat, lon: f.lon } : null);
          return this.cities.apart?.(rows, f ? null : d.searchIndex().places, d.uiLang()) ?? rows;
        },
        html: (rows, lead) => d.places!.html(rows, d.uiLang(), lead),
        refine: q => d.places!.refine(q),
        retry: () => d.places!.retry(),
        choose: row => this.choosePlace(row),
      },
      metro: d.metro && {
        section: q => d.metro!.section(q),
        choose: i => {
          // Search ends (as Back would leave it), then the map opens the station's sheet.
          this.exitSearch();
          d.metro!.choose(i);
        },
        plan: i => {
          this.leaveForPlan();
          d.metro!.plan(i);
        },
      },
      focusScope: [$('searchbox'), $('routekeys')],
      clearButton: $<HTMLButtonElement>('q-clear'),
      backButton: $<HTMLButtonElement>('q-back'),
      exit: () => this.exitSearch(),
      onCleared: () => {
        if (d.router.nav.current.kind === 'search')
          d.router.update(f => (f.kind === 'search' ? { ...f, query: '', resultsScrollTop: 0 } : f));
      },
      onEngagedChange: (engaged, hasText) => {
        // The full-screen panel (style.css), ✕ in place of ⋯ while there is text, the keypad's bar, and Back's target.
        // A tap on the box while the panel fades out: it comes back from where the fade is.
        if (engaged && !document.body.classList.contains('search-full')) this.endLeaving();
        if (engaged) this.loadCities();
        document.body.classList.toggle('search-full', engaged);
        document.body.classList.toggle('search-text', engaged && hasText);
        d.homeCtl.syncCardLanes();
        keypad.refresh();
        this.fitResults();
        d.syncBrowserBackArmed();
      },
    }));
    // Turning the phone while search is open can put the panel over the map or take it away: the map's search marks and the results'
    // reach follow.
    searchCoversMap.addEventListener('change', () => {
      if (!searchCtl.engaged) return;
      searchCtl.render();
      this.fitResults();
    });
    // A tap on the panel's empty background keeps focus in the box (the panel leaves by ‹, Escape or Back, not by a stray tap).
    $('top').addEventListener('pointerdown', e => {
      if (e.target === e.currentTarget && searchCtl.engaged) e.preventDefault();
    });
    onOutsideTouch(document, t => {
      if (t.closest('#top') || t.closest('#routekeys')) return;
      // ◎ leaves search on its own click: going back here brings the zero-state sheet up under the finger and moves ◎ away before the
      // release, so the tap would land on something else.
      if (d.router.mounted === 'search' && t.closest('#fabs')) return;
      if (d.router.mounted === 'search') d.goBack();
      else searchCtl.setOpen(false);
    });
  }

  /** Which city a stop is in (core/stop-city), for results in more than one. Loaded when search opens, ahead of the first letters; until
   *  then, or if it fails, the rows name no city. */
  private loadCities() {
    if (this.citiesAsked) return;
    this.citiesAsked = true;
    import('./rows-apart').then(
      m => {
        this.cities = m;
        // Before the stop data is in, the list says so and searches by itself when it arrives.
        if (this.d.dataLoaded()) this.searchCtl.placesChanged();
      },
      () => (this.citiesAsked = false),
    );
  }

  /** The keypad's context for a new search: distances from a usable fix (recent, not coarse) and the empty-query trunks. Frozen for the
   *  session: a location update never moves a key. */
  keypadContext(): KeypadContext {
    const d = this.d;
    const cat = d.routeKeyCatalog();
    if (!cat) return EMPTY_CONTEXT;
    const at = this.riderAt();
    // As far as a walking time is shown: the same distances rank nearby keys (within NEARBY_MAX_M only) and give routes their walk.
    const distM = at ? routeDistances(d.catIndex(), at, WALK_MAX_STRAIGHT_M) : new Map<string, number>();
    const saved = new Set<string>();
    for (const lid of d.homeStore.favorites()) for (const v of d.catIndex().visitsByLocation[lid] ?? []) saved.add(v.routeId);
    return { at, distM, emptyTrunks: emptyStateTrunks(cat, at ? distM : null, saved) };
  }
  /** Where the rider is, from a usable fix (recent, not coarse). */
  private riderAt(): { lat: number; lon: number } | null {
    const f = this.d.userFix(),
      loc = this.d.locationService.state.get();
    // A fix the running watch delivered is current however old: a phone standing still sends no new ones.
    const live = !!f && loc.watching && !!loc.fix && loc.fix.source !== 'saved';
    return f && keypadFixUsable(f, Date.now(), live, HOME_COARSE_M) ? { lat: f.lat, lon: f.lon } : null;
  }
  /** Minutes on foot to a search hit from where the search session opened (never while riding: that fix is the moving bus). */
  walkMinutes(h: SearchHit): number | null {
    const at = this.keypad.ctx.at;
    if (!at || this.d.follow.riding) return null;
    if (h.kind === 'route') {
      let best: number | undefined;
      for (const id of h.routeIds) {
        const d = this.keypad.ctx.distM.get(id);
        if (d !== undefined && (best === undefined || d < best)) best = d;
      }
      return walkMinutes(best);
    }
    const p = this.d.placeOf(h.placeId);
    if (!p) return null;
    let best = Infinity;
    for (const l of p.locations) best = Math.min(best, distM(at.lat, at.lon, l.lat, l.lon));
    return walkMinutes(best);
  }
  /** Keep the results above the keypad (or its bar, where it comes to rest, not where its slide is) and inside the visual viewport, since
   *  neither the keypad nor iOS's keyboard resizes the layout. In the full-screen panel the list reaches down to them. */
  fitResults() {
    const { d, res } = this;
    const engaged = this.searchCtl.engaged || d.rideSearchActive();
    const cover = this.keypad.coverPx,
      vv = window.visualViewport;
    const full = d.rideSearchActive() || (engaged && this.searchCoversMap.matches);
    if (!cover && !full) {
      res.style.maxHeight = '';
      return;
    }
    let bottom = window.innerHeight - cover;
    if (vv) bottom = Math.min(bottom, vv.height + vv.offsetTop);
    const top = d.$('searchbox').getBoundingClientRect().bottom + 6;
    res.style.maxHeight = `${Math.max(120, Math.round(bottom - top - 8))}px`;
  }
  /** Leave search from ‹, Escape or Back: the query goes, the keypad and the system keyboard go down, and what search was opened over
   *  comes back (the map it covered, or the stop or route under a search started there; while riding, the ride). */
  exitSearch() {
    const { d, qi, searchCtl } = this;
    if (d.rideSearchActive()) return d.closeRideSearch();
    // The full-screen panel leaves the way it came: the results and keys go first, then its ground fades off the map (style.css
    // body.search-leaving). Everything below happens now; only the picture lags.
    if (document.body.classList.contains('search-full') && this.searchCoversMap.matches) this.startLeaving();
    searchCtl.cancelPending();
    const wasDestination = d.router.mounted === 'search';
    // The results close and focus leaves before the box is emptied, so the keys slide straight off the screen instead of stopping at
    // their bar on the way (search would still be in use when the emptied box syncs them).
    document.body.classList.remove('search-full'); // what the keypad reads as search in use; syncEngaged below settles the rest
    searchCtl.closeTransient();
    const a = document.activeElement as HTMLElement | null;
    if (a && (a === qi || a.closest('#searchbox, #routekeys'))) a.blur();
    this.keypad.collapse();
    qi.value = '';
    qi.dispatchEvent(new Event('input')); // the keypad and the caret follow the emptied box
    searchCtl.cancelPending();
    if (wasDestination) d.goBack();
    searchCtl.syncEngaged();
  }
  private startLeaving() {
    const res = this.res;
    this.ghost?.remove();
    this.ghost = null;
    if (!res.hidden && res.childElementCount) {
      const g = res.cloneNode(true) as HTMLElement;
      g.removeAttribute('id');
      for (const el of g.querySelectorAll('[id]')) el.removeAttribute('id');
      g.classList.add('results-ghost');
      g.removeAttribute('role');
      g.setAttribute('aria-hidden', 'true');
      g.inert = true;
      g.style.maxHeight = res.style.maxHeight;
      res.after(g);
      g.scrollTop = res.scrollTop;
      this.ghost = g;
    }
    document.body.classList.add('search-leaving');
    clearTimeout(this.leaveTm);
    this.leaveTm = window.setTimeout(() => this.endLeaving(), DUR.s + 40 + 40); // the ground's fade (style.css) and its 40 ms delay
  }
  private endLeaving() {
    clearTimeout(this.leaveTm);
    this.ghost?.remove();
    this.ghost = null;
    document.body.classList.remove('search-leaving');
  }
  /** Home/Locate leave Search entirely; menu only dismisses the transient results overlay. */
  closeSearchForAction() {
    const { d } = this;
    this.searchCtl.closeTransient();
    this.qi.value = '';
    if (d.router.mounted !== 'search') return;
    const camera = d.snapshotCamera();
    d.router.closeToMap(camera);
    d.router.show(d.router.nav.current, 'close');
  }
  /** Search is a destination: entering it records the current map/stop so Back can restore it exactly. */
  enterNavigation() {
    const { d, qi, res } = this;
    const q = qi.value.trim();
    if (!q) return;
    d.flushPendingClose();
    if (d.router.nav.current.kind === 'search') {
      d.router.update(f =>
        f.kind === 'search' ? { ...f, query: qi.value, resultsScrollTop: res.scrollTop, resultsScrollLeft: res.scrollLeft } : f,
      );
      return;
    }
    // Search over a mounted Stop/Route is a transient overlay, not a destination: keep the visible
    // sheet, its Back chip and its router.nav.current frame authoritative until a result is chosen.
    if (d.stopSession.place || d.router.nav.current.kind === 'stop' || d.router.nav.current.kind === 'route') return;
    d.syncCurrentFrame();
    const camera = d.snapshotCamera();
    const frame: SearchFrame = {
      kind: 'search',
      query: qi.value,
      camera,
      resultsScrollTop: res.scrollTop,
      resultsScrollLeft: res.scrollLeft,
      focusKey: 'q',
    };
    d.router.push(frame);
    d.syncScreenState();
    d.updateNavControls();
    d.syncBrowserBackArmed();
  }
  /** Snapshot of the transient search overlay kept when a route is chosen over a mounted Stop/Route. */
  overlayState(): SearchFrame {
    const { d, qi, res } = this;
    return {
      kind: 'search',
      query: qi.value,
      camera: d.ctl.hasPlace && d.ctl.free ? d.cameraSnapshot(d.ctl.free) : d.snapshotCamera(),
      resultsScrollTop: res.scrollTop,
      resultsScrollLeft: res.scrollLeft,
      focusKey: d.focusKeyIn(res) ?? 'q',
    };
  }
  /** A place row: search closes as for a stop, and the planner opens to it (Ryan, 2026-12-11). */
  choosePlace(row: PlaceRow) {
    this.leaveForPlan();
    this.d.choosePlace?.(row);
  }
  /** Search closes for the planner; Back from it returns to the results. */
  private leaveForPlan() {
    const { d, qi } = this;
    this.keypad.collapse();
    if (d.follow.riding) d.follow.suspend();
    d.syncCurrentFrame(); // capture query + result scroll before hiding the list
    this.searchCtl.setOpen(false);
    qi.blur();
    d.setText(d.$('searchstatus'), '');
  }
  chooseHit(h: SearchHit) {
    const { d, qi } = this;
    this.keypad.collapse(); // the keypad goes with the results, as the system keyboard would
    if (h.kind === 'route' && document.activeElement === qi) qi.blur(); // the full-screen panel goes too: search is no longer in use
    // a result picked while riding suspends the ride, back on the route camera (Back then returns to the route and, if the same bus is
    // still the next one to the stop, to the ride; a route result opens another route, which ends it)
    const near = h.kind === 'route' && !d.follow.riding ? this.riderAt() : null; // riding: that fix is the moving bus
    if (d.follow.riding) d.follow.suspend();
    if (h.kind === 'route') {
      d.routeScreen.open(h.routeId, undefined, { source: 'search', near, badge: { name: h.routeName, nameEn: h.routeNameEn } });
      return;
    }
    d.syncCurrentFrame(); // capture query + result scroll before hiding the list
    this.searchCtl.setOpen(false);
    qi.blur();
    d.setText(d.$('searchstatus'), '');
    const p = d.placeOf(h.placeId);
    if (!p) return;
    // selectPlace already frames the opened stop. Jumping here would overwrite the SearchFrame's saved camera.
    d.stopScreen.selectPlace(h.placeId);
    d.stopView.focusStopSide();
  }
}
