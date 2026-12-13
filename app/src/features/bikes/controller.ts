// The YouBike stations on the map (contract §20): loads the catalog the first time the map is zoomed in far enough to show it, hands it
// to the map, opens a station's card on a tap and rings that station while its card is open. Off in app binaries older than
// BIKE_MIN_NATIVE (an OTA bundle on an older binary never shows it: core/bike-stations.ts `bikeStationsAllowed`).
import type { BikeCatalog, BikeStation } from '../../core/bike-stations';
import { BIKE_LOAD_ZOOM } from '../../core/bike-zoom';
import type { Lang } from '../../core/i18n';
import type { BikeStationsState } from '../../renderer-api';
import { renderBikeCardHtml } from '../../ui/bike-card';

export interface BikeStationsDeps {
  /** Whether this install shows the stations (`bikeStationsAllowed` with the installed binary's version). */
  allowed(): Promise<boolean>;
  /** The catalog (GeoBundles `bikeStations`): null when it could not be read; a later call tries again. */
  load(): Promise<BikeCatalog | null>;
  /** Whether the map's renderer draws the stations (`bikeStations`): the iOS map before its native layer does not, so nothing is loaded. */
  drawn(): boolean;
  map: {
    setBikeCatalog(stations: readonly BikeStation[]): void;
    setBikes(state: BikeStationsState): void;
  };
  card: {
    /** Opens the card with the HTML `render` makes (given the page's close icon). */
    showBike(id: string, render: (closeIcon: string) => string): void;
    readonly bikeId: string | null;
  };
  lang(): Lang;
}

export class BikeStationsController {
  private catalog: BikeCatalog | null = null;
  private loading = false;
  private allowed: Promise<boolean> | null = null;
  private selected: string | undefined;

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

  /** A station was tapped on the map: its card, and its ring. */
  tap(id: string): void {
    const s = this.catalog?.byId.get(id);
    if (!s) return;
    const lang = this.deps.lang();
    this.deps.card.showBike(s.id, icon => renderBikeCardHtml(s, lang, icon));
    this.cardChanged();
  }

  /** The bottom card opened, changed or closed: ring the station whose card is open, if any. */
  cardChanged(): void {
    const id = this.deps.card.bikeId ?? undefined;
    if (id === this.selected) return;
    this.selected = id;
    this.push();
  }

  /** The station whose card is open, if any. */
  get selectedId(): string | undefined {
    return this.selected;
  }

  private push(): void {
    if (!this.catalog) return;
    this.deps.map.setBikes(this.selected ? { visible: true, selectedId: this.selected } : { visible: true });
  }
}
