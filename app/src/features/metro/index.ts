// The MRT layer's entry (a chunk of its own: none of it is in the launch bundle). Reads the network the app ships (public/geo/metro.json)
// once, and builds the map layer from it: for the GL JS map as a style the page hands over, for the native map as an injector into the
// base style it compiles at each start (renderers/native-metro.ts).
import type { Lang } from '../../core/i18n';
import { parseMetroNetwork, type MetroNetwork } from '../../core/metro';
import { buildMetroStyle, injectMetroStyle, type MetroStyle, type NativeMetroInjector } from '../../core/metro-style';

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

/** Puts the map layer into the native map's base style, names in `lang`. */
export async function nativeMetroInjector(fetch: GeoFetch, lang: Lang): Promise<NativeMetroInjector | null> {
  const net = await loadMetroNetwork(fetch);
  if (!net) return null;
  const style = buildMetroStyle(net, lang, FONTS);
  return doc => injectMetroStyle(doc as Parameters<typeof injectMetroStyle>[0], style);
}
