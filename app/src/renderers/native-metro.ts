// The MRT layer on the native map (contract §21): its source and style layers go into the base style the page compiles for the native
// renderer at each start (compileNativeBaseStyle), since that map takes its style once. The map's first frame never waits on the MRT
// chunk: the fragment built at an earlier start is kept (localStorage, per app bundle and language) and injected from there, with no
// network read, chunk or native call. Only a start with no kept fragment (the first after an install, an update or a language change)
// builds one, and waits for it at most `timeoutMs`.
import { injectMetroStyle, type MetroStyleFragment, type StyleDoc } from '../core/metro-inject';
import type { NativeMetroInjector } from '../core/metro-style';
export type { NativeMetroInjector };

/** Bump with any change to the fragment's layers or sources: a fragment kept under the old key (an OTA bundle keeps its version
 *  number when only the page changed) is then rebuilt, not reused. v2: the open station's ring and exits (`metro-sel-*`). */
export const METRO_STYLE_KEY = 'tpbus.metroStyle.v2';

export interface NativeMetroSource {
  /** This app bundle's version: a kept fragment from another bundle is rebuilt. */
  version: string;
  /** Whether the layer is wanted now (allowed on this install and switched on in Settings: a kept fragment only exists if it was
   *  allowed), and the names' language. */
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

/** The injector for the style being compiled now, or null: none registered, switched off, not allowed, unreadable, or (with nothing
 *  kept) not built within `timeoutMs`: the map then starts without the MRT layer, and has it from its next start. */
export async function nativeMetroInjector(timeoutMs = 1500): Promise<NativeMetroInjector | null> {
  const s = source;
  if (!s) return null;
  const { on, lang } = s.wanted();
  if (!on) return null;
  let f = kept(s, lang);
  if (!f) {
    const built = s
      .build(lang)
      .then(b => {
        if (b)
          try {
            const st = storeOf(s);
            st?.removeItem?.('tpbus.metroStyle.v1'); // the earlier fragment's key
            st?.setItem(METRO_STYLE_KEY, JSON.stringify({ v: s.version, lang, f: b }));
          } catch {
            /* full: built again next start */
          }
        return b;
      })
      .catch(() => null);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      f = await Promise.race([built, new Promise<null>(r => (timer = setTimeout(() => r(null), timeoutMs)))]);
    } finally {
      clearTimeout(timer);
    }
  }
  const frag = f;
  if (!frag) return null;
  return doc => injectMetroStyle(doc as StyleDoc, frag);
}
