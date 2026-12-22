// features/home/controller: the zero-state sheet's session on the free map (step 6.2), headless: whether the sheet shows for the
// destination now up (`syncHome`), the carousel card in view and the side whose lanes the free map draws for it (`cardInView`,
// `cardLanes`, `marks`, `syncCardLanes`), moving the map to a card at rest (`revealCard`) and the 最近 tab's entries (`noteRecent`).
// The sheet's DOM is features/home/view (`HomePanel`), the bottom chrome that rides on it features/home/chrome.
//
// Moved from main.ts (the `cardInView` and `cardLanes` bindings, `syncHome`, `syncCardLanes`, the sheet's `onMarks`, `revealHomeCard`
// and `noteRecent`) with the bodies unchanged: bootstrap.ts's objects and functions come in through `HomeControllerDeps` under their old
// names, so each body reads as before with `d.` in front. Its DOM reads (the search results, the stop sheet's `hidden`, the viewport)
// and its map reads (the camera, the host's framing) stay in bootstrap.ts as callbacks.

import { CAMERA_MS } from '../../core/spring';
import type { Camera } from '../../core/scene';
import type { NavigationFrame } from '../../core/navigation';
import type { RecentsStore } from '../../core/recents';
import type { Id, Place, StaticIndex } from '../../core/types';
import { MARK_ACTIVE_COLOR, panToShow, type MapBand, type MapMarks } from '../../core/zero-state';
import type { CameraDirector } from '../../presentation/camera-director';
import type { MapIntentStore } from '../../presentation/map-intent';
import type { GeoBundles } from '../../services/geo-bundles';
import type { HomePanel } from './view';
import { cardLanesSide } from './model';

/** The least zoom at which the free map's card in view draws its bus platforms and the crossings near it: further out they are specks. */
export const CARD_STREET_MIN_ZOOM = 16;

/** bootstrap.ts's objects and free functions, under the names the moved bodies use. */
export interface HomeControllerDeps {
  router: { readonly mounted: string | null; readonly nav: { readonly current: NavigationFrame } };
  /** The stop session (features/stop's StopController, by shape). */
  stopSession: { readonly place: { readonly id: Id } | null; readonly selLoc: Id | null };
  home: Pick<HomePanel, 'isShown' | 'detent' | 'show' | 'hide' | 'visibleHeight' | 'mapZoom' | 'showPlace'>;
  /** The stop sheet is leaving for the free map (bootstrap.ts `sheetLeaving`). */
  sheetLeaving(): boolean;
  /** A search's results dropdown or its full panel is up (`#results` shown, or `body.search-full`). */
  searching(): boolean;
  /** The stop/route sheet (`#sheet`) is hidden. */
  stopSheetHidden(): boolean;
  /** The sheet's height, for the bottom chrome (features/home/chrome `height`). */
  homeHeight(h: number, p: number): void;
  /** What the map shows (presentation/map-intent): the home slot's marks, lane focus and lanes. */
  mapIntent: Pick<MapIntentStore, 'writeHome'>;
  geo: Pick<GeoBundles, 'lanesFor' | 'platformsFor' | 'crossingsNear'>;
  /** The camera director (step 3.5c): a card at rest eases the map's centre through it. */
  cameraDirector: Pick<CameraDirector, 'request'>;
  /** The map's camera now (the map adapter's `camera()`). */
  camera(): Camera;
  /** The map's padding band (the renderer host's `framing()`, else the GL map's padding). */
  framing(): NonNullable<MapBand['padding']>;
  /** The viewport's size (`innerWidth`, `innerHeight`). */
  viewport(): { w: number; h: number };
  topBarPx(): number;
  journeyBottomPx(): number;
  /** The ◎ cycle's mode (core/location/locate-cycle); a reveal outside free moves it to free. */
  mapMode(): string;
  setMapMode(mode: 'free'): void;
  catIndex(): StaticIndex | undefined;
  placeAt(locationId: Id): Place | undefined;
  recents: Pick<RecentsStore, 'add'>;
}

export class HomeController {
  /** The carousel card in view's side (null when none shows). */
  private _cardInView: Id | null = null;
  /** The side whose lanes the free map draws for it. */
  private _cardLanes: Id | null = null;
  /** The side whose platforms and crossings were last asked for (the card with lanes, at street zoom). */
  private _cardStreet: Id | null = null;
  /** The sheet's last map marks, as it gave them. */
  private _marks: MapMarks | null = null;
  /** An MRT station's card is open (`station`). */
  private _stationOpen = false;

  constructor(private readonly d: HomeControllerDeps) {}

  get cardInView(): Id | null {
    return this._cardInView;
  }
  get cardLanes(): Id | null {
    return this._cardLanes;
  }

  /** Show or hide the sheet for the current destination. Coming back to the map (closing a stop, Back) brings it back at peek. */
  syncHome(): void {
    const d = this.d;
    if (d.sheetLeaving()) return; // closing a stop: the sheet is already rising under the leaving stop sheet
    if (d.router.mounted === 'map' && d.router.nav.current.kind === 'map')
      d.home.show(d.home.isShown ? d.home.detent : 1); // a ride only runs in route mode
    else d.home.hide();
    // The stop/route sheet's ResizeObserver can miss its own hiding (Back from a full route to search reports no new size), which left
    // --sheet-h at the route's height and ◎ faded out under a sheet that was gone: settle the bottom chrome for what is up now.
    if (d.stopSheetHidden()) d.homeHeight(d.home.visibleHeight(), d.home.detent);
    this.syncCardLanes();
  }

  /**
   * The sheet's map marks changed (HomePanel's `onMarks`): the card in view and the starred sides, highlighted on the free map: the web
   * stop layer's own states, and coloured relevant sides on a native map (no native change: an OTA-safe use of the contract's stop roles).
   */
  marks(marks: MapMarks): void {
    this._marks = marks;
    // An open MRT station is the one selected thing on the map: the card in view's stop keeps its plain dot, not its glow and label,
    // which drew over the station's ring and name.
    this.d.mapIntent.writeHome({ marks: this._stationOpen ? { ...marks, active: null } : marks });
    this._cardInView = marks.active;
    this.syncCardLanes();
  }

  /**
   * An MRT station's card opened at `at` (the sheet then ranks around the station), or closed (null). While it is open the card in
   * view's stop draws no highlight, lanes or chevrons over it.
   */
  station(at: { lat: number; lon: number } | null): void {
    const was = this._stationOpen;
    this._stationOpen = !!at;
    if (at) {
      this.d.home.showPlace(at); // gives new marks, with the station already open
      // The map is at the station now, not on you: the next ◎ finds you and ranks the sheet there again, as after a carousel reveal.
      // Left centred, ◎ switched to 3D: the map went back to you with the station's stops still listed.
      if (this.d.mapMode() !== 'free') this.d.setMapMode('free');
    }
    if (was !== this._stationOpen && this._marks) this.marks(this._marks);
  }

  /**
   * The card in view's side gets its lanes and marching chevrons on the free map, as the stop view draws a selected side, in its highlight
   * colour: which way buses there go, before the stop is opened, with its bus platforms and the zebra crossings near it. Only on the plain map (no stop, route or search, and not while a stop closes).
   */
  syncCardLanes(): void {
    const d = this.d;
    // Not under search either: a results dropdown marks its own stops on the map.
    const id = cardLanesSide({
      mapMounted: d.router.mounted === 'map',
      stopOpen: !!d.stopSession.place,
      leaving: d.sheetLeaving(),
      shown: d.home.isShown,
      searching: d.searching(),
      cardInView: this._cardInView,
      stationOpen: this._stationOpen,
    });
    if (id === this._cardLanes) return this.syncCardStreet();
    this._cardLanes = id;
    const l = id ? d.catIndex()?.locations[id] : null;
    d.mapIntent.writeHome({ laneFocus: { location: l ?? null, colorIndex: MARK_ACTIVE_COLOR } });
    if (l)
      void d.geo.lanesFor([l.id]).then(m => {
        if (this._cardLanes === l.id && !d.stopSession.place) d.mapIntent.writeHome({ lanes: m });
      });
    this.syncCardStreet();
  }

  /**
   * The map came to rest at this zoom (the map's own, read at rest): over a district the sheet does not highlight the card in view
   * (HomePanel.mapZoom), and the card's platforms and crossings come and go at CARD_STREET_MIN_ZOOM.
   */
  mapZoom(zoom: number): void {
    this.d.home.mapZoom(zoom);
    this.syncCardStreet(zoom);
  }

  /**
   * The card with lanes gets its bus platforms and the marked crossings around it too, as an open stop draws them, at street zoom only
   * (CARD_STREET_MIN_ZOOM): further out they are specks, and the crossings bundle (~1 MB) loads only once a map at street zoom needs it.
   * Cleared when they go, but not under an open stop: opening one already cleared them (another place's sides), and its own may be in.
   */
  private syncCardStreet(zoom = this.d.camera().zoom): void {
    const d = this.d,
      id = this._cardLanes && !(zoom < CARD_STREET_MIN_ZOOM) ? this._cardLanes : null; // the camera now, not a past rest's
    if (id === this._cardStreet) return;
    const had = this._cardStreet,
      l = id ? d.catIndex()?.locations[id] : null;
    this._cardStreet = l ? id : null; // a side the catalog does not have yet is asked for again on the next sync
    // The last card's go at once (not when the next card's arrive), but an open stop's own are left alone.
    if (had && !d.stopSession.place) d.mapIntent.writeHome({ islands: [], crossings: [] });
    if (!l) return;
    const mine = () => this._cardStreet === l.id && !d.stopSession.place;
    void d.geo.platformsFor([l.id]).then(fs => {
      if (mine()) d.mapIntent.writeHome({ islands: fs });
    });
    void d.geo.crossingsNear([l]).then(fs => {
      if (mine()) d.mapIntent.writeHome({ crossings: fs });
    });
  }

  /**
   * The carousel came to rest on a card: move the map only if that stop is off-screen or under the sheet. With `ms`, the sheet starts
   * settling to `bottomPx` tall over `ms`: the stop goes to the middle of the map left in view, moving with the sheet (at 0, the sheet
   * jumps and so does the map).
   */
  revealCard(locId: Id, ms?: number, bottomPx?: number): void {
    const d = this.d;
    const l = d.catIndex()?.locations[locId];
    if (!l || d.router.mounted !== 'map' || d.mapMode() === '3d') return;
    const cam = d.camera();
    const { w, h } = d.viewport();
    const band = {
      w,
      h,
      top: d.topBarPx(),
      bottom: (bottomPx ?? d.home.visibleHeight()) + d.journeyBottomPx(),
      padding: d.framing(), // the host's band: on gl, MapLibre's padding is zero until a camera command
    };
    const c = panToShow(cam, { lat: l.lat, lon: l.lon }, band, ms !== undefined ? Infinity : undefined);
    if (!c) return;
    if (d.mapMode() !== 'free') d.setMapMode('free');
    void d.cameraDirector.request({
      source: 'reveal',
      owns: ['center'],
      target: { center: [c.lon, c.lat] },
      ...(ms === 0 ? { animation: 'instant' as const } : { animation: 'ease' as const, durationMs: ms ?? CAMERA_MS.standard }),
    });
  }

  /** Remember the destination now on screen for the 最近 tab: the boarding side of a stop (one entry per stop), or a route. */
  noteRecent(): void {
    const d = this.d;
    const f = d.router.nav.current;
    if (f.kind === 'stop' && d.stopSession.selLoc) {
      const pid = d.placeAt(d.stopSession.selLoc)?.id;
      d.recents.add(
        { kind: 'stop', id: d.stopSession.selLoc, at: Date.now() },
        e => e.kind === 'stop' && !!pid && d.placeAt(e.id)?.id === pid,
      );
    } else if (f.kind === 'route') d.recents.add({ kind: 'route', id: f.routeId, direction: f.direction, at: Date.now() });
  }
}
