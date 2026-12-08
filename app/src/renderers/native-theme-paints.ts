// The basemap colours of a map theme as paint values the iOS renderer sets on its style's own layers. The style is compiled once,
// at initialize, in the theme of the moment; a later theme change recolours it in place, without reloading the style. The colours come
// from core/theme.ts (the single source, as GL JS and the Android renderer use), resolved here to numbers so the native side parses none.
// The native style has no `stylized` global state (compileNativeBaseStyle folds it to the map view's value), so the map theme decides.
import { THEMES, themeStyle, themeTarget, ZEBRA_TARGET, type ThemeId } from '../core/theme';

/** One paint property on one layer of the native style: [layer id, style-spec property, red, green, blue, alpha], each 0–1. */
export type NativeLayerPaint = [layer: string, prop: string, r: number, g: number, b: number, a: number];

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
  return [f(0), f(8), f(4)];
}

/** A CSS colour as theme.ts writes them (#rgb, #rgba, #rrggbb, #rrggbbaa, rgb(), rgba(), hsl(), hsla()) in 0–1 components; null otherwise. */
export function cssColorRgba(css: string): [number, number, number, number] | null {
  const s = css.trim().toLowerCase();
  const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(s);
  if (hex) {
    const h = hex[1]!;
    const pairs = h.length <= 4 ? [...h].map(c => c + c) : h.match(/../g)!;
    const [r, g, b, a = 'ff'] = pairs;
    return [r!, g!, b!, a].map(p => parseInt(p, 16) / 255) as [number, number, number, number];
  }
  const fn = /^(rgba?|hsla?)\(([^)]*)\)$/.exec(s);
  if (!fn) return null;
  const parts = fn[2]!.split(/[\s,/]+/).filter(Boolean);
  if (parts.length < 3 || parts.length > 4) return null;
  const num = (p: string, scale: number) => (p.endsWith('%') ? parseFloat(p) / 100 : parseFloat(p) / scale);
  const alpha = parts[3] === undefined ? 1 : num(parts[3], 1);
  let rgb: [number, number, number];
  if (fn[1]!.startsWith('rgb')) rgb = [num(parts[0]!, 255), num(parts[1]!, 255), num(parts[2]!, 255)];
  else rgb = hslToRgb(parseFloat(parts[0]!), num(parts[1]!, 100), num(parts[2]!, 100));
  const out = [...rgb, alpha];
  return out.every(Number.isFinite) ? (out.map(clamp01) as [number, number, number, number]) : null;
}

/** Every themed paint of the base style (the layers themeStyle keeps or adds, e.g. one-way twins and centre marks) in `theme`. */
export function nativeThemePaints(rawStyle: { layers?: unknown[] }, theme: ThemeId): NativeLayerPaint[] {
  const themed = themeStyle(rawStyle as never, { map: theme, stop: theme }) as {
    layers: { id: string; type?: string; paint?: Record<string, unknown> }[];
  };
  const out: NativeLayerPaint[] = [];
  for (const layer of themed.layers) {
    const target = themeTarget(layer);
    const rgba = target && cssColorRgba(target.pick(THEMES[theme]));
    if (target && rgba) out.push([layer.id, target.prop, ...rgba]);
  }
  return out;
}

/** The iOS renderer's own zebra-crossing layer (NativeRendererController `Layer.crossing`): not in the base style, themed with it. */
export const NATIVE_CROSSING_LAYER = 'tpbus-crossing';

/**
 * The crossings' paint in `theme`: its zebra colour (ZEBRA_TARGET, as the web map's `zebra`), sent after the base style's paints. A
 * binary without the layer skips it (no such layer).
 */
export function nativeCrossingPaint(theme: ThemeId): NativeLayerPaint {
  return [NATIVE_CROSSING_LAYER, ZEBRA_TARGET.prop, ...cssColorRgba(ZEBRA_TARGET.pick(THEMES[theme]))!];
}
