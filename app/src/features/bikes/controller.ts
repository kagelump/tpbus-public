// The YouBike stations on the map (contract §20): loads the catalog the first time the map is zoomed in far enough to show it, hands it
// to the map, and on a tap rings the station and labels it on the map (name and dock total) until the next tap anywhere else. Off in app
// binaries older than BIKE_MIN_NATIVE (an OTA bundle on an older binary never shows it: core/bike-stations.ts `bikeStationsAllowed`).
import { bikeStationLabel, bikeStationSpoken, type BikeCatalog, type BikeStation } from '../../core/bike-stations';
import { BIKE_LOAD_ZOOM } from '../../core/bike-zoom';
import type { Lang } from '../../core/i18n';
import type { BikeStationsState } from '../../renderer-api';

export interface BikeStationsDeps {
  /** Whether this install shows the stations (`bikeStationsAllowed` with the installed binary's version). */
  allowed(): Promise<boolean>;
  /** The catalog (public/geo/youbike.json): null when it could not be read; a later call tries again. */
  load(): Promise<BikeCatalog | null>;
  /** Whether the map's renderer draws the stations (`bikeStations`): an older native map does not, so nothing is loaded. */
  drawn(): boolean;
  map: {
    setBikeCatalog(stations: readonly BikeStation[]): void;
    setBikes(state: BikeStationsState): void;
  };
  /** Tells a screen reader what was tapped (the label is drawn in the map). */
  announce(text: string): void;
  lang(): Lang;
}

export class BikeStationsController {
  private catalog: BikeCatalog | null = null;
  private loading = false;
  private allowed: Promise<boolean> | null = null;
  private selected: BikeStation | undefined;

  constructor(private readonly deps: BikeStationsDeps) {}

  /** The map's zoom changed (or the map came up at it): load the stations once it is close to the zoom they show at. */
  zoomed(zoom: number): void {
    if (this.catalog || this.loading || !(zoom >= BIKE_LOAD_ZOOM) || !this.deps.drawn()) return;
    this.loading = true;
    void (this.allowed ??= this.deps.allowed().catch(() => false))
      .then(ok => (ok ? this.deps.load() : null))
      .then(cat => {
        if (!cat || cat.stations.length === 0) return;
        this.catalog = cat;
        this.deps.map.setBikeCatalog(cat.stations);
        this.push();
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
    this.push();
    this.deps.announce(bikeStationSpoken(s, this.deps.lang()));
  }

  /** A tap anywhere else (bare map, a stop, a light) or a card opened: drop the label. True when there was one. */
  clear(): boolean {
    if (!this.selected) return false;
    this.selected = undefined;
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

  private push(): void {
    if (!this.catalog) return;
    const s = this.selected;
    this.deps.map.setBikes(s ? { visible: true, selectedId: s.id, label: bikeStationLabel(s, this.deps.lang()) } : { visible: true });
  }
}
