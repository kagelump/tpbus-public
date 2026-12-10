import { asset } from './asset';
import { timeoutSignal } from '../platform/timeout-signal';
import { OPENFREEMAP, STYLE_URL } from './tile-hosts';
// The base map style. Launch never waits on the network for it: the last copy fetched from OpenFreeMap (or, before any, the copy bundled
// with the app) is used at once, and a fresh copy is fetched in the background for the next launch. The style only names the tile, glyph
// and sprite sources, so a copy one launch old draws the same map.
export { STYLE_URL };
export const BUNDLED_STYLE_URL = asset('/style-liberty.json');
export const STYLE_CACHE_KEY = 'tpbus.baseStyle.v1';

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
interface Store {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
}

const isStyle = (s: unknown): s is { version: number; layers: unknown[]; sources: object } =>
  !!s &&
  typeof s === 'object' &&
  Array.isArray((s as { layers?: unknown }).layers) &&
  typeof (s as { sources?: unknown }).sources === 'object';

function cached(store: Store | null): unknown {
  try {
    const raw = store?.getItem(STYLE_CACHE_KEY);
    const s = raw ? JSON.parse(raw) : null;
    return isStyle(s) ? s : null;
  } catch {
    return null;
  }
}

/** Fetches the current style and keeps it for the next launch. Never rejects. */
export async function refreshBaseStyle(fetchFn: Fetch = fetch, store: Store | null = safeStorage()): Promise<unknown> {
  try {
    const r = await fetchFn(STYLE_URL, { signal: timeoutSignal(8000) });
    if (!r.ok) return null;
    const s = await r.json();
    if (!isStyle(s)) return null;
    try {
      store?.setItem(STYLE_CACHE_KEY, JSON.stringify(s));
    } catch {
      /* full or unavailable: next launch uses the bundled copy */
    }
    return s;
  } catch {
    return null;
  }
}

/** The style to start the map with now; refreshes the stored copy in the background. */
export async function loadBaseStyle(fetchFn: Fetch = fetch, store: Store | null = safeStorage()): Promise<unknown> {
  const refresh = refreshBaseStyle(fetchFn, store);
  const kept = cached(store);
  if (kept) return kept;
  try {
    const r = await fetchFn(BUNDLED_STYLE_URL);
    if (r.ok) {
      const s = await r.json();
      if (isStyle(s)) return s;
    }
  } catch {
    /* fall through */
  }
  // No usable bundled copy (should not happen): wait for the network one.
  const fresh = await refresh;
  if (fresh) return fresh;
  throw new Error('no base map style available');
}

function safeStorage(): Store | null {
  try {
    return localStorage;
  } catch {
    return null;
  }
}

/** OpenMapTiles' zoom range and OpenFreeMap's credit, as its tile index (tile-cache INDEX_URL) gives them. */
const VECTOR_SOURCE = {
  minzoom: 0,
  maxzoom: 14,
  attribution:
    '<a href="https://openfreemap.org" target="_blank">OpenFreeMap</a> <a href="https://www.openmaptiles.org/" target="_blank">&copy; OpenMapTiles</a> Data from <a href="https://www.openstreetmap.org/copyright" target="_blank">OpenStreetMap</a>',
};

/** Points the style's vector tiles at our own tile protocol (data/tile-cache), which keeps them between launches. */
export function useKeptTiles<S extends { sources?: Record<string, unknown> }>(style: S, protocol: string): S {
  const src = style.sources?.openmaptiles as { type?: string } | undefined;
  if (src?.type === 'vector') style.sources!.openmaptiles = { type: 'vector', tiles: [`${protocol}://{z}/{x}/{y}`], ...VECTOR_SOURCE };
  return style;
}

/** Glyph protocol: label fonts bundled with the app (public/map/fonts) for the ranges Latin labels use; any other range from OpenFreeMap. */
export const GLYPH_PROTOCOL = 'tpbus-glyphs';
/** The primary host's glyphs (data/tile-hosts.ts); `glyphSource` takes the current host's. */
export const REMOTE_GLYPHS = OPENFREEMAP.glyphs;
export const BUNDLED_FONTS = ['Noto Sans Regular', 'Noto Sans Bold', 'Noto Sans Italic'];
export const BUNDLED_RANGES = ['0-255', '256-511', '512-767', '768-1023', '8192-8447'];

/**
 * Chinese (and Japanese and Korean) label text is not in any glyph file we fetch: MapLibre draws it on the device with the browser's
 * fonts (because the map's localIdeographFontFamily option is set). In MapLibre 6.19 the face it draws with comes from the layer's
 * `text-font` names, not from that option (which is used only for layers without `text-font`): the canvas font is the names joined,
 * then `sans-serif`, with the weight and style read from the FIRST name (GlyphManager._createTinySDF, _fontWeight, _fontStyle). With
 * OpenFreeMap's stacks that was "Noto Sans Italic", sans-serif: whatever sans-serif is, slanted on POI and water labels.
 *
 * So each stack starts with names for that text: a full face name that carries the weight MapLibre would have read from the
 * original first name ("Noto Sans CJK TC Regular", "… Bold", "… SemiBold"…), never a style, so the text is upright, then the
 * Traditional Chinese families (PingFang TC on iOS; Noto Sans CJK TC where it is installed by that name). The original names follow;
 * glyphSource drops the added ones again, so Latin text keeps its glyph files. On an italic stack, anything else MapLibre draws on
 * the device with that canvas font also comes out upright: grapheme clusters, complex-shaping scripts (Thai, Devanagari…) and the
 * local fallback for a glyph range that fails to load. Latin from the bundled glyph files is unaffected.
 * Where none of the families exists (Android names no CJK family), the browser's sans-serif fallback picks the face, guided by the
 * canvas language MapLibre takes from <html lang> when it builds the style: the UI language at launch (or when MapLibre rebuilds
 * the style after a lost GPU context), not changed by a language switch in between.
 */
export const CJK_FAMILIES = ['PingFang TC', 'Noto Sans CJK TC'];
const CJK_FACE = 'Noto Sans CJK TC ';
const isCjkName = (n: string) => n.startsWith(CJK_FACE) || CJK_FAMILIES.includes(n);
/** A label font stack with the CJK faces in front (unchanged if it has them already). */
export function withLocalCjk(stack: readonly string[]): string[] {
  if (!stack.length || isCjkName(stack[0]!)) return [...stack];
  return [CJK_FACE + WEIGHT_WORD[fontWeight(stack[0]!) ?? 400], ...CJK_FAMILIES, ...stack];
}
/** MapLibre's weight words, in its order (GlyphManager._fontWeight, 6.19: check again on a MapLibre upgrade). */
const WEIGHTS_BY_NAME: [string, number][] = [
  ['thin', 100],
  ['hairline', 100],
  ['extra light', 200],
  ['ultra light', 200],
  ['light', 300],
  ['normal', 400],
  ['regular', 400],
  ['medium', 500],
  ['semibold', 600],
  ['demibold', 600],
  ['bold', 700],
  ['extra bold', 800],
  ['ultra bold', 800],
  ['black', 900],
  ['heavy', 900],
  ['extra black', 950],
  ['ultra black', 950],
];
/** The weight MapLibre reads from a font name: the last of its words found as a whole word (so "Extra Light" reads as light, 300). */
export function fontWeight(name: string): number | undefined {
  let w: number | undefined;
  for (const [word, weight] of WEIGHTS_BY_NAME) if (new RegExp(`\\b${word}\\b`, 'i').test(name)) w = weight;
  return w;
}
/** A word fontWeight reads as each weight it can return (200 cannot be: "extra light" also contains "light"). */
const WEIGHT_WORD: Record<number, string> = {
  100: 'Thin',
  200: 'Light',
  300: 'Light',
  400: 'Regular',
  500: 'Medium',
  600: 'SemiBold',
  700: 'Bold',
  800: 'Extra Bold',
  900: 'Black',
  950: 'Extra Black',
};
const EXPRESSION_OPS = ['get', 'var', 'global-state', 'literal'];
const isStack = (v: unknown): v is string[] =>
  Array.isArray(v) && v.length > 0 && v.every(x => typeof x === 'string') && !EXPRESSION_OPS.includes(v[0] as string);
/** `text-font` with the CJK faces: a plain stack or a `literal` one. Other expressions are left as they are. */
function labelFonts(v: unknown): unknown {
  if (isStack(v)) return withLocalCjk(v);
  if (Array.isArray(v) && v[0] === 'literal' && isStack(v[1])) return ['literal', withLocalCjk(v[1])];
  return v;
}

/** `text-font` for the MapLibre Native spike's map (ui/native-map): the CJK names withLocalCjk added, removed again. MapLibre Native asks
 *  the glyph URL for the whole stack, and draws CJK on the device by itself (MLNIdeographicFontFamilyName in the app's Info.plist). */
export function withoutLocalCjk(v: unknown): unknown {
  const strip = (s: string[]) => s.filter(n => !isCjkName(n));
  if (isStack(v)) return strip(v);
  if (Array.isArray(v) && v[0] === 'literal' && isStack(v[1])) return ['literal', strip(v[1])];
  return v;
}

/** Map icons and label fonts from the app itself, so they are there at once and offline: the icon sheet bundled in public/map/sprite
 *  (OpenFreeMap's, matching the bundled style) and fonts through GLYPH_PROTOCOL, with the CJK faces in every label stack (withLocalCjk).
 *  `origin`: the page's, as MapLibre needs absolute URLs. */
export function useBundledIcons<S extends { sprite?: unknown; glyphs?: unknown; layers?: unknown[] }>(style: S, origin: string): S {
  if (style.sprite !== undefined) style.sprite = `${origin}${asset('/map/sprite/ofm')}`; // a style with no icon sheet (the public stand-in) asks for none
  style.glyphs = `${GLYPH_PROTOCOL}://{fontstack}/{range}`;
  for (const l of (style.layers ?? []) as { layout?: Record<string, unknown> }[])
    if (l.layout?.['text-font'] !== undefined) l.layout['text-font'] = labelFonts(l.layout['text-font']);
  return style;
}

/** The style without sources read from another host, and without their layers (offline `?fixture` maps: OpenFreeMap's Natural Earth
 *  relief). Run after useKeptTiles, which moves the base vector source onto the tile protocol. `origin`: the page's. */
export function withoutRemoteSources<S extends { sources?: Record<string, unknown>; layers?: unknown[] }>(style: S, origin: string): S {
  const remote = (u: unknown) => typeof u === 'string' && /^https?:/.test(u) && new URL(u).origin !== origin;
  const drop = new Set(
    Object.entries(style.sources ?? {})
      .filter(([, v]) => {
        const src = v as { url?: unknown; tiles?: unknown[] };
        return remote(src.url) || (src.tiles ?? []).some(remote);
      })
      .map(([k]) => k),
  );
  for (const k of drop) delete style.sources![k];
  if (style.layers) style.layers = style.layers.filter(l => !drop.has((l as { source?: string }).source ?? ''));
  return style;
}

/** Where a glyph request is answered from: the bundled file, or the map host's glyphs, `o.glyphs` (default OpenFreeMap's; always in a
 *  build without the bundled fonts, such as the public repo's, `__BUNDLED_GLYPHS__`; and with `remote`, the retry for a bundled file that
 *  failed). The CJK names withLocalCjk adds are not asked for. */
export function glyphSource(url: string, o: { remote?: boolean; glyphs?: string } = {}): string | null {
  const m = new RegExp(`^${GLYPH_PROTOCOL}://([^/]+)/(\\d+-\\d+)$`).exec(url);
  if (!m) return null;
  let font = m[1]!;
  try {
    font = decodeURIComponent(font);
  } catch {
    /* already plain */
  }
  font = font
    .split(',')
    .filter(n => !isCjkName(n))
    .join(',');
  const range = m[2]!;
  return !(o.remote ?? !__BUNDLED_GLYPHS__) && BUNDLED_FONTS.includes(font) && BUNDLED_RANGES.includes(range)
    ? asset(`/map/fonts/${encodeURIComponent(font)}/${range}.pbf`)
    : (o.glyphs ?? REMOTE_GLYPHS).replace('{fontstack}', encodeURIComponent(font)).replace('{range}', range);
}
