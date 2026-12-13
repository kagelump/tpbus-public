// The YouBike stations on the map (contract §20): loads the catalog the first time the map is zoomed in far enough to show it, hands it
// to the map, and on a tap rings the station and labels it on the map until the next tap anywhere else. Where the renderer draws them
// (`bikeCounts`), live bike counts go on the badges near the camera while the stations are on screen (features/bikes/live.ts polls).
// Off in app binaries older than BIKE_MIN_NATIVE (an OTA bundle on an older binary never shows it: core/bike-stations.ts).
import { countsNear, freshCount, liveLine, type BikeLiveTable } from '../../core/bike-live';
import { bikeStationLabel, bikeStationName, bikeStationSpoken, type BikeCatalog, type BikeStation } from '../../core/bike-stations';
import { BIKE_LOAD_ZOOM, BIKE_MIN_ZOOM } from '../../core/bike-zoom';
import { tr, type Lang } from '../../core/i18n';
import type { BikeCountsState, BikeStationsState } from '../../renderer-api';
import type { CameraDirector } from '../../presentation/camera-director';

/** Live counts go to the map for the stations within this of the camera (a couple of screens at the zoom they show from). */
export const COUNTS_RADIUS_M = 3000;
/** The camera moving this far from where counts were last sent sends them again. */
const COUNTS_RESEND_M = 1000;
/** Label type: 14 px at most, wrapped at 14 em (bike-layer / Swift bikeLabel): a tapped station this close to an edge is brought across. */
const LABEL_PX = 14,
  LABEL_MAX_EM = 14,
  LABEL_PAD_PX = 12;

/** Rough width, in ems, of the label's widest line: CJK and full-width glyphs are 1 em, the rest about 0.6. */
export function labelEms(text: string): number {
  let widest = 0;
  for (const line of text.split('\n')) {
    let w = 0;
    for (const ch of line) w += ch.codePointAt(0)! >= 0x2e80 ? 1 : 0.6;
    widest = Math.max(widest, Math.min(w, LABEL_MAX_EM));
  }
  return widest;
}
/** A tap on a station whose count is older than this asks for a fresh one. */
const FORCE_AFTER_MS = 2 * 60_000;

export interface BikeLiveSource {
  setActive(on: boolean): void;
  force(): void;
}

export interface BikeStationsDeps {
  /** Whether this install shows the stations (`bikeStationsAllowed` with the installed binary's version). */
  allowed(): Promise<boolean>;
  /** The catalog (public/geo/youbike.json): null when it could not be read; a later call tries again. */
  load(): Promise<BikeCatalog | null>;
  /** Whether the map's renderer draws the stations (`bikeStations`): an older native map does not, so nothing is loaded. */
  drawn(): boolean;
  /** Whether it draws live counts on them (`bikeCounts`): without it nothing is polled. */
  countsDrawn(): boolean;
  map: {
    setBikeCatalog(stations: readonly BikeStation[]): void;
    setBikes(state: BikeStationsState): void;
    setBikeCounts(counts: BikeCountsState): void;
    /** The ground the map shows (null before it knows). */
    signalBounds(): { west: number; south: number; east: number; north: number } | null;
  };
  /** The camera director (presentation/camera-director): the one way the app moves the map. */
  camera: Pick<CameraDirector, 'request'>;
  /** The live counts' poller: `onData` with new counts, `onTick` after every poll (counts and the label age between them). */
  live(onData: (t: BikeLiveTable) => void, onTick: () => void): BikeLiveSource;
  /** Tells a screen reader what was tapped (the label is drawn in the map). */
  announce(text: string): void;
  lang(): Lang;
  now(): number;
  /**
   * What else the map is showing: 'normal' (the free map), 'dim' (a stop or route is open: faint plain badges, no counts, no polling) or
   * 'hidden' (a ride: no stations). Omitted: always normal. Call `refocus` when it changes.
   */
  focus?(): BikeFocus;
}

export type BikeFocus = 'normal' | 'dim' | 'hidden';

const metres = (a: readonly [number, number], b: readonly [number, number]) => {
  const k = Math.PI / 180;
  return Math.hypot((b[0] - a[0]) * k * Math.cos(((a[1] + b[1]) / 2) * k), (b[1] - a[1]) * k) * 6_371_000;
};

export class BikeStationsController {
  private catalog: BikeCatalog | null = null;
  private loading = false;
  private allowed: Promise<boolean> | null = null;
  private selected: BikeStation | undefined;
  private live: BikeLiveTable | null = null;
  private source: BikeLiveSource | null = null;
  private center: readonly [number, number] | null = null;
  private zoom = 0;
  private sentAt: readonly [number, number] | null = null;
  private drawnRetries = 0;
  private shown = false;
  /** When the live table last arrived (this device's clock). */
  private liveAt = -Infinity;

  constructor(private readonly deps: BikeStationsDeps) {}

  /** The map moved (or came up): load the stations once it is close to the zoom they show at; poll counts while they show. */
  moved(zoom: number, center?: readonly [number, number]): void {
    this.zoom = zoom;
    if (center) this.center = center;
    if (!this.catalog) {
      this.load(zoom);
      return;
    }
    // Counts poll on the free map; with a stop or route open (dimmed, no counts drawn) only while a station's label shows one.
    const focus = this.focus(),
      shown = zoom >= BIKE_MIN_ZOOM && this.deps.countsDrawn() && (focus === 'normal' || (focus === 'dim' && !!this.selected)),
      back = shown && !this.shown;
    this.shown = shown;
    if (back && this.live) this.pushCounts(); // counts aged while off screen (no polls): drop the stale ones before the next poll
    if (shown)
      (this.source ??= this.deps.live(
        t => this.liveData(t),
        () => this.aged(),
      )).setActive(true);
    else this.source?.setActive(false);
    if (shown && this.live && this.center && (!this.sentAt || metres(this.sentAt, this.center) > COUNTS_RESEND_M)) this.pushCounts();
  }

  private load(zoom: number) {
    if (this.loading || !(zoom >= BIKE_LOAD_ZOOM)) return;
    if (!this.deps.drawn()) {
      // The renderer may not have said what it draws yet (a map opened straight at a station's zoom): look again shortly, a few times.
      if (this.drawnRetries++ < 10) setTimeout(() => !this.catalog && this.load(this.zoom), 1000);
      return;
    }
    this.loading = true;
    void (this.allowed ??= this.deps.allowed().catch(() => false))
      .then(ok => (ok ? this.deps.load() : null))
      .then(cat => {
        if (!cat || cat.stations.length === 0) return;
        this.catalog = cat;
        this.deps.map.setBikeCatalog(cat.stations);
        this.push();
        this.moved(this.zoom);
      })
      .catch(() => {})
      .finally(() => {
        this.loading = false;
      });
  }

  /** A station was tapped on the map: ring and label it (a second tap on it clears it). */
  tap(id: string): void {
    const s = this.catalog?.byId.get(id);
    if (!s) return;
    if (s === this.selected) {
      this.clear();
      return;
    }
    this.selected = s;
    this.moved(this.zoom); // dimmed, a label with a count keeps the poller (and its ticks) going
    this.push();
    this.keepLabelOnScreen(s);
    this.deps.announce(this.spoken(s));
    // Only Taipei has a live source; ask again when the table itself is old (a station's own report time can lag for good).
    if (this.deps.countsDrawn() && s.id.startsWith('TPE') && this.deps.now() - this.liveAt > FORCE_AFTER_MS) this.source?.force();
  }

  /** The label sits centred under the badge: a station near the left or right edge brings the map across so its label fits. */
  private keepLabelOnScreen(s: BikeStation): void {
    const b = this.deps.map.signalBounds();
    if (!b || !this.center) return;
    // Half the label's width plus a margin, as a share of the map's width: a long name needs more room than a short one.
    // The map's own width (beside a side panel on a wide screen it is narrower than the window).
    const g = globalThis as { innerWidth?: number; document?: Document },
      viewPx = g.document?.getElementById('map')?.clientWidth || g.innerWidth || 390;
    const half = (labelEms(this.label(s)) * LABEL_PX) / 2 + LABEL_PAD_PX;
    const w = b.east - b.west,
      edge = w * Math.min(0.5, half / viewPx);
    if (s.lon > b.west + edge && s.lon < b.east - edge) return;
    void this.deps.camera.request({
      source: 'reveal',
      owns: ['center'],
      target: { center: [s.lon, this.center[1]] },
      animation: 'ease',
      durationMs: 260, // core/spring CAMERA_MS.nudge (imported, it would split out of the launch bundle)
    });
  }

  private focus(): BikeFocus {
    return this.deps.focus?.() ?? 'normal';
  }

  /** A stop, route or ride opened or closed (`deps.focus` changed): dim, hide or restore the stations, and poll only on the free map. */
  refocus(): void {
    if (!this.catalog) return;
    if (this.focus() === 'hidden') this.selected = undefined;
    this.moved(this.zoom);
    this.push();
  }

  /** A tap anywhere else (bare map, a stop, a light) or a card opened: drop the label. True when there was one. */
  clear(): boolean {
    if (!this.selected) return false;
    this.selected = undefined;
    if (this.catalog) this.moved(this.zoom);
    this.push();
    return true;
  }

  /** The UI language changed: the label follows it. */
  relabel(): void {
    if (this.selected) this.push();
  }

  /** The labelled station's id, if any. */
  get selectedId(): string | undefined {
    return this.selected?.id;
  }

  private liveData(t: BikeLiveTable): void {
    this.live = t;
    this.liveAt = this.deps.now();
    this.pushCounts();
    if (this.selected) this.push();
  }

  /** Time passed with or without new data: counts that went stale leave the badges, and the label's age moves on. */
  private aged(): void {
    if (!this.live) return;
    this.pushCounts();
    if (this.selected) this.push();
  }

  private pushCounts(): void {
    if (!this.catalog || !this.center) return;
    this.sentAt = this.center;
    this.deps.map.setBikeCounts(countsNear(this.catalog.stations, this.live, this.center, COUNTS_RADIUS_M, this.deps.now()));
  }

  private label(s: BikeStation): string {
    const lang = this.deps.lang(),
      c = this.deps.countsDrawn() ? freshCount(this.live, s.id, this.deps.now()) : null;
    return c ? `${bikeStationName(s, lang)}\n${liveLine(c, lang, this.deps.now())}` : bikeStationLabel(s, lang);
  }

  private spoken(s: BikeStation): string {
    const lang = this.deps.lang(),
      c = this.deps.countsDrawn() ? freshCount(this.live, s.id, this.deps.now()) : null;
    return c
      ? `YouBike 2.0 ${bikeStationName(s, lang)}${tr(lang, '，', ', ')}${liveLine(c, lang, this.deps.now(), true)}`
      : bikeStationSpoken(s, lang);
  }

  private push(): void {
    if (!this.catalog) return;
    const focus = this.focus();
    if (focus === 'hidden') return this.deps.map.setBikes({ visible: false });
    const s = this.selected,
      dim = focus === 'dim' ? { dim: true } : {};
    this.deps.map.setBikes(s ? { visible: true, selectedId: s.id, label: this.label(s), ...dim } : { visible: true, ...dim });
  }
}
