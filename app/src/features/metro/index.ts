// The MRT layer's entry (a chunk of its own: none of it is in the launch bundle). Reads the network the app ships (public/geo/metro.json)
// once, and builds the map layer from it: for the GL JS map as a style the page hands over, for the native map as a fragment of the
// base style it compiles at each start (renderers/native-metro.ts).
import type { Lang } from '../../core/i18n';
import { parseMetroNetwork, type MetroNetwork } from '../../core/metro';
import { buildMetroStyle, type MetroStyle } from '../../core/metro-style';
import type { MetroStyleFragment } from '../../core/metro-inject';
import { createMetroStations } from './controller';
import { wireStations, type MetroStationDeps, type MetroStationWiring } from './wiring';
export type { MetroStationDeps, MetroStationWiring } from './wiring';

/** A file the app ships, by its root-absolute path (platform/assets `liveGeoFetch`). */
export type GeoFetch = (path: string, init: { timeoutMs: number }) => Promise<{ ok: boolean; text(): Promise<string> }>;

/** The label fonts: OpenFreeMap's, as the base map's labels use. The GL map adds its local CJK faces to them (backends/gl-js/metro-layer). */
const FONTS = { regular: ['Noto Sans Regular'], bold: ['Noto Sans Bold'] };

let network: Promise<MetroNetwork | null> | null = null;

/** The network, read once; null when it cannot be read (a later call tries again). */
export function loadMetroNetwork(fetch: GeoFetch): Promise<MetroNetwork | null> {
  network ??= (async () => {
    try {
      const r = await fetch('/geo/metro.json', { timeoutMs: 20_000 });
      return r.ok ? parseMetroNetwork(JSON.parse(await r.text())) : null;
    } catch {
      return null;
    }
  })().then(n => {
    if (!n) network = null;
    return n;
  });
  return network;
}

/** The map layer's style for the GL JS map, names in `lang`. */
export async function metroStyle(fetch: GeoFetch, lang: Lang): Promise<MetroStyle | null> {
  const net = await loadMetroNetwork(fetch);
  return net && buildMetroStyle(net, lang, FONTS);
}

/** The map layer for the native map's base style, names in `lang` (renderers/native-metro.ts keeps it for later starts). */
export async function nativeMetroFragment(fetch: GeoFetch, lang: Lang): Promise<MetroStyleFragment | null> {
  const net = await loadMetroNetwork(fetch);
  if (!net) return null;
  const { source, layers, hide } = buildMetroStyle(net, lang, FONTS);
  return { source, layers, hide };
}

/** The stations' card, taps and search once the network is in (app/metro-map); null when it cannot be read. */
export async function startMetroStations(
  fetch: GeoFetch,
  st: MetroStationDeps,
  app: Parameters<typeof wireStations>[2],
): Promise<MetroStationWiring | null> {
  const net = await loadMetroNetwork(fetch);
  return net && wireStations(deps => createMetroStations(net, deps), st, app);
}
