// The YouBike stations' entry (a chunk of its own, loaded the first time the map is zoomed in near the stations: none of it is in the
// launch bundle). Reads the catalog the app ships (public/geo/youbike.json) and starts the controller.
import { bikeStationsAllowed, parseBikeCatalog, type BikeCatalog } from '../../core/bike-stations';
import { BikeStationsController, type BikeStationsDeps } from './controller';
import { BIKE_COUNTS_URL, BIKE_TAIPEI_FEED_URL, BikeLivePoller, fetchJson } from './live';

export { BikeStationsController };

export interface BikeStationsStart extends Omit<BikeStationsDeps, 'allowed' | 'load' | 'live' | 'now'> {
  /** Running in the app (not the web). */
  native: boolean;
  /** The installed binary's version (null on the web, or unknown). */
  nativeVersion(): Promise<string | null>;
  /** A file the app ships, by its root-absolute path (platform/assets `liveGeoFetch`). */
  fetch(path: string, init: { timeoutMs: number }): Promise<{ ok: boolean; text(): Promise<string> }>;
}

/** Reads the catalog; null when it cannot be read (a later call tries again). */
export async function loadBikeCatalog(fetch: BikeStationsStart['fetch']): Promise<BikeCatalog | null> {
  try {
    const r = await fetch('/geo/youbike.json', { timeoutMs: 20_000 });
    return r.ok ? parseBikeCatalog(JSON.parse(await r.text())) : null;
  } catch {
    return null;
  }
}

export function startBikeStations(o: BikeStationsStart): BikeStationsController {
  return new BikeStationsController({
    allowed: async () => bikeStationsAllowed(o.native, o.native ? await o.nativeVersion() : null),
    load: () => loadBikeCatalog(o.fetch),
    drawn: o.drawn,
    countsDrawn: o.countsDrawn,
    map: o.map,
    camera: o.camera,
    live: (onData, onTick) => {
      const poller = new BikeLivePoller({
        proxyUrl: BIKE_COUNTS_URL,
        directUrl: BIKE_TAIPEI_FEED_URL,
        fetchJson,
        now: Date.now,
        hidden: () => document.visibilityState === 'hidden',
        setTimer: (fn, ms) => setTimeout(fn, ms),
        clearTimer: t => clearTimeout(t as ReturnType<typeof setTimeout>),
        onData,
        onTick,
      });
      document.addEventListener('visibilitychange', () => poller.visibilityChanged());
      return poller;
    },
    announce: o.announce,
    lang: o.lang,
    focus: o.focus,
    now: Date.now,
  });
}
