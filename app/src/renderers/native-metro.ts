// The MRT layer on the native map (contract §21): its source and style layers go into the base style the page compiles for the native
// renderer at each start (compileNativeBaseStyle), since that map takes its style once. The map's first frame never waits on the MRT
// chunk: the fragment built at an earlier start is kept (localStorage, per app bundle and language) and injected from there, with no
// network read, chunk or native call. Only a start with no kept fragment (the first after an install, an update or a language change)
// builds one, and waits for it at most `timeoutMs`.
//
// The fragment goes in whenever there is one, with the Settings switch on or off: the native map cannot add layers to a loaded style, so
// a style compiled without them would keep the MRT off until the next start even after the switch goes on. Switched off, its layers start
// hidden (the base map's own subway shows) and the scene's `metro` part shows them later; nothing kept is then built in the background,
// for the next start, and the first frame does not wait for it.
import { injectMetroStyle, METRO_PREFIX, metroLayerVisible, type MetroStyleFragment, type StyleDoc } from '../core/metro-inject';
import type { NativeMetroInjector } from '../core/metro-style';
export type { NativeMetroInjector };

/** Bump with any change to the fragment's layers or sources: a fragment kept under the old key (an OTA bundle keeps its version
 *  number when only the page changed) is then rebuilt, not reused. v2: the open station's ring and exits (`metro-sel-*`). v3: the faint lines over
 *  the 3D buildings (`metro-over-*`). v4: the names stand clear of the open station's ring. v5: the open station's name (`metro-sel-name`). */
export const METRO_STYLE_KEY = 'tpbus.metroStyle.v5';

export interface NativeMetroSource {
  /** This app bundle's version: a kept fragment from another bundle is rebuilt. */
  version: string;
  /** Whether the layer is switched on in Settings now (a kept fragment only exists if the layer was allowed on this install), and the
   *  names' language. */
  wanted(): { on: boolean; lang: string };
  /** Builds the fragment (the MRT chunk, the network read): null when not allowed or unreadable. */
  build(lang: string): Promise<MetroStyleFragment | null>;
  /** Default: localStorage. */
  store?: (Pick<Storage, 'getItem' | 'setItem'> & Partial<Pick<Storage, 'removeItem'>>) | null;
}

let source: NativeMetroSource | null = null;

/** How the next native style gets its MRT layer (null: none). */
export function provideNativeMetro(s: NativeMetroSource | null): void {
  source = s;
}

function storeOf(s: NativeMetroSource): (Pick<Storage, 'getItem' | 'setItem'> & Partial<Pick<Storage, 'removeItem'>>) | null {
  if (s.store !== undefined) return s.store;
  try {
    return localStorage;
  } catch {
    return null;
  }
}

function kept(s: NativeMetroSource, lang: string): MetroStyleFragment | null {
  try {
    const k = JSON.parse(storeOf(s)?.getItem(METRO_STYLE_KEY) ?? 'null') as { v?: string; lang?: string; f?: MetroStyleFragment } | null;
    return k && k.v === s.version && k.lang === lang && k.f && Array.isArray(k.f.layers) ? k.f : null;
  } catch {
    return null;
  }
}

/** The injector for the style being compiled now, or null: none registered, not allowed, unreadable, or (with nothing kept) switched
 *  off or not built within `timeoutMs`: the map then starts without the MRT layer, and has it from its next start. */
export async function nativeMetroInjector(timeoutMs = 1500): Promise<NativeMetroInjector | null> {
  const s = source;
  if (!s) return null;
  const { on, lang } = s.wanted();
  let f = kept(s, lang);
  if (!f) {
    const built = s
      .build(lang)
      .then(b => {
        if (b)
          try {
            const st = storeOf(s);
            for (const old of ['v1', 'v2', 'v3', 'v4']) st?.removeItem?.(`tpbus.metroStyle.${old}`); // earlier fragments' keys
            st?.setItem(METRO_STYLE_KEY, JSON.stringify({ v: s.version, lang, f: b }));
          } catch {
            /* full: built again next start */
          }
        return b;
      })
      .catch(() => null);
    if (!on) return null; // kept for the next start; this one does not wait
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      f = await Promise.race([built, new Promise<null>(r => (timer = setTimeout(() => r(null), timeoutMs)))]);
    } finally {
      clearTimeout(timer);
    }
  }
  const frag = f;
  if (!frag) return null;
  return doc => {
    const d = doc as StyleDoc;
    injectMetroStyle(d, frag);
    if (on) return;
    // Switched off: the style starts as the scene's `metro: { visible: false }` would leave it.
    for (const l of d.layers ?? [])
      if (l.id.startsWith(METRO_PREFIX))
        l.layout = { ...(l.layout as object | undefined), visibility: metroLayerVisible(l.id, { visible: false }) ? 'visible' : 'none' };
  };
}
