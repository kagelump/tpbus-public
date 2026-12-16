// YouBike 2.0 stations for the map (public/geo/youbike.json, built by scripts/build-youbike.mjs from TDX's station lists): where each is,
// its name, address and dock count. Static: no live bike counts. The renderer draws them from this catalog (contract §20); the page reads
// the same file for the station card.
import { nameFor, tr, type Lang } from './i18n';

export interface BikeStation {
  /** TDX StationUID: the city's authority code and the operator's station number (`TPE500101001`, `NWT500201001`). */
  id: string;
  lon: number;
  lat: number;
  name: string;
  /** Empty when the source has no English name. */
  nameEn: string;
  /** Docks (bike capacity); 0 when the source gives none. */
  docks: number;
  address: string;
  addressEn: string;
}

export interface BikeCatalog {
  snapshot: string;
  license: string;
  stations: readonly BikeStation[];
  byId: ReadonlyMap<string, BikeStation>;
}

export { BIKE_MIN_ZOOM } from './bike-zoom';

const str = (v: unknown) => (typeof v === 'string' ? v : '');

/** The catalog in a parsed youbike.json, or null when the file is not one. Rows that are not stations are skipped. */
export function parseBikeCatalog(json: unknown): BikeCatalog | null {
  if (!json || typeof json !== 'object') return null;
  const j = json as { snapshot?: unknown; license?: unknown; stations?: unknown };
  if (!Array.isArray(j.stations)) return null;
  const stations: BikeStation[] = [];
  const byId = new Map<string, BikeStation>();
  for (const r of j.stations as unknown[]) {
    if (!Array.isArray(r)) continue;
    const [id, lon, lat, name, nameEn, docks, address, addressEn] = r as unknown[];
    if (typeof id !== 'string' || !id || byId.has(id)) continue;
    if (typeof lon !== 'number' || typeof lat !== 'number' || !Number.isFinite(lon) || !Number.isFinite(lat)) continue;
    const s: BikeStation = {
      id,
      lon,
      lat,
      name: str(name),
      nameEn: str(nameEn),
      docks: typeof docks === 'number' && Number.isInteger(docks) && docks > 0 ? docks : 0,
      address: str(address),
      addressEn: str(addressEn),
    };
    stations.push(s);
    byId.set(id, s);
  }
  return { snapshot: str(j.snapshot), license: str(j.license), stations, byId };
}

/** The station's name in `lang` (English when the source has it, else the Chinese name). */
export function bikeStationName(s: BikeStation, lang: Lang): string {
  return nameFor(lang, s.name, s.nameEn || undefined);
}

/**
 * The label beside a tapped station on the map: its name, then its dock total (a capacity from the static catalog, never "bikes" or
 * "free"). A brand name and a number: no colour or wording that reads as live availability.
 */
export function bikeStationLabel(s: BikeStation, lang: Lang): string {
  const name = bikeStationName(s, lang);
  return s.docks > 0
    ? `${name}\nYouBike 2.0 · ${tr(lang, `${s.docks} 個車柱`, `${s.docks} ${s.docks === 1 ? 'dock' : 'docks'}`)}`
    : `${name}\nYouBike 2.0`;
}

/** What a screen reader hears when a station is tapped (the label is drawn on the map, which it cannot read). */
export function bikeStationSpoken(s: BikeStation, lang: Lang): string {
  const name = bikeStationName(s, lang);
  return s.docks > 0
    ? tr(
        lang,
        `YouBike 2.0 ${name}，共 ${s.docks} 個車柱（非即時車輛數）`,
        `YouBike 2.0 ${name}, ${s.docks} docks in total (no live bike count)`,
      )
    : `YouBike 2.0 ${name}`;
}

/** The station's address in `lang`, likewise. */
export function bikeStationAddress(s: BikeStation, lang: Lang): string {
  return nameFor(lang, s.address, s.addressEn || undefined);
}

/**
 * The first store build that shows the bike stations. Older binaries never do, even on a newer OTA bundle: the iOS map needs its native
 * drawing, and the owner wants the feature to arrive with a store update on every platform. Raise it if that build ships without it.
 */
export const BIKE_MIN_NATIVE = '1.2.4';

/** Whether this install shows the bike stations: always on the web; in the apps only from `BIKE_MIN_NATIVE` (never when the installed
 *  binary's version is unknown). */
export function bikeStationsAllowed(native: boolean, nativeVersion: string | null): boolean {
  if (!native) return true;
  const p = (s: string) => /^(\d+)\.(\d+)\.(\d+)$/.exec(s)?.slice(1).map(Number);
  const have = nativeVersion ? p(nativeVersion) : undefined,
    need = p(BIKE_MIN_NATIVE)!;
  if (!have) return false;
  for (let i = 0; i < 3; i++) if (have[i] !== need[i]) return have[i]! > need[i]!;
  return true;
}
