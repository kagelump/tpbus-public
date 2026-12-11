import { describe, expect, it } from 'vitest';
import { appCss, compactCss } from './css';
import { ROUTE_DIRECTION_COLOURS, ROUTE_SELECTION_COLOUR, ROUTE_TEXT_COLOURS } from '../src/ui/route-detail';
import { ROUTE_SELECTION_INK } from '../src/core/route-map';
import { PALS } from '../src/core/theme';

/** WCAG 2.x relative luminance and contrast ratio for opaque sRGB hex colours. */
const luminance = (hex: string): number => {
  const channels = /^#([0-9a-f]{6})$/i.exec(hex)?.[1];
  if (!channels) throw new Error(`not a six-digit hex colour: ${hex}`);
  const [r, g, b] = channels.match(/../g)!.map(part => parseInt(part, 16) / 255);
  const linear = (v: number) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 0.2126 * linear(r!) + 0.7152 * linear(g!) + 0.0722 * linear(b!);
};
const contrast = (a: string, b: string): number => {
  const x = luminance(a),
    y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};

const pairs: Array<[string, string, string]> = [
  ['body ink on sheet', ROUTE_TEXT_COLOURS.ink, ROUTE_TEXT_COLOURS.bg],
  ['11 pt subtitle/grey on sheet', ROUTE_TEXT_COLOURS.sub, ROUTE_TEXT_COLOURS.bg],
  ['grey on white row/card', ROUTE_TEXT_COLOURS.sub, ROUTE_TEXT_COLOURS.surface],
  ['white on direction 0', '#ffffff', ROUTE_DIRECTION_COLOURS[0]],
  ['white on direction 1', '#ffffff', ROUTE_DIRECTION_COLOURS[1]],
  ['branch notice warm text', ROUTE_TEXT_COLOURS.warmInk, ROUTE_TEXT_COLOURS.warmBg],
  ['selected row ink', ROUTE_TEXT_COLOURS.ink, '#fff6ec'],
  ['home action text', '#71380f', ROUTE_TEXT_COLOURS.surface],
  ['visit/tag text', '#6b521a', '#f1e5bd'],
  ['context tag on direction 0 tint', ROUTE_TEXT_COLOURS.ink, '#dcefe5'],
  ['context tag on direction 1 tint', ROUTE_TEXT_COLOURS.ink, '#dfe8f6'],
  ['plain-context white tag', ROUTE_TEXT_COLOURS.ink, '#ffffff'],
  ['ctx+sel cream row', ROUTE_TEXT_COLOURS.ink, '#fff6ec'],
  ['missing tag text', '#6b5b54', '#efe9e7'],
  ['service metadata', ROUTE_TEXT_COLOURS.sub, '#f5faf6'],
  ['selected stop pill on the map', '#ffffff', ROUTE_SELECTION_INK],
];

/** The app's secondary text colour (--sub) on every surface axe found it on (e2e/a11y-axe.mjs). */
const sub = /--sub:\s*(#[0-9a-f]{6})/i.exec(appCss())![1]!;
const subSurfaces: Array<[string, string]> = [
  ['white card or search row', '#ffffff'],
  ['stop sheet (rose tint)', '#faf0f3'],
  ['zero-state sheet', '#edf7ef'],
  ['home tab strip', '#dfeee2'],
];

describe('secondary text contrast', () => {
  it.each(subSurfaces)('--sub on %s is at least 4.5:1', (_label, bg) => {
    expect(contrast(sub, bg)).toBeGreaterThanOrEqual(4.5);
  });
});

describe('boarding-side palette contrast', () => {
  it.each(PALS.map(p => [p.c, p.tint]))('%s text on its tint %s, and white on it, are at least 4.5:1', (c, tint) => {
    expect(contrast(c, tint)).toBeGreaterThanOrEqual(4.5);
    expect(contrast('#ffffff', c)).toBeGreaterThanOrEqual(4.5);
  });
});

describe('route sheet text contrast', () => {
  it('keeps every text/background pair at or above WCAG AA 4.5:1', () => {
    for (const [label, fg, bg] of pairs) {
      expect(contrast(fg, bg), `${label}: ${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('uses a selection colour that is not a direction colour and is not the only signal', () => {
    expect(ROUTE_DIRECTION_COLOURS).not.toContain(ROUTE_SELECTION_COLOUR);
    // Selection is paired with a visible text tag, a 4 px inset border and a larger filled rail marker.
    const css = appCss();
    expect(css).toContain(compactCss('.rd-tag.sel-tag'));
    expect(css).toContain(compactCss('.rd-li.sel .rd-stop{background:#fff6ec;border-color:#c7703a;box-shadow:inset 4px 0 0 #c7703a}'));
    expect(css).toContain(compactCss('.rd-li.sel .rd-rail::before{width:14px;height:14px;background:#c7703a'));
    expect(css).toContain(compactCss('.rd-li.ctx.sel .rd-stop{background:#fff6ec;border-color:#c7703a;color:#183d33'));
    expect(css).toContain(compactCss('.rd-li.ctx.sel .rd-name,.rd-li.ctx.sel .rd-eta,.rd-li.ctx.sel .rd-eta.major{color:#183d33}'));
    expect(css).toContain(compactCss('.rd-li.ctx .rd-tag{background:#fff;color:#183d33}'));
  });

  it('uses the approved direction colours in the stylesheet', () => {
    const css = appCss();
    expect(css).toContain(compactCss('--rd-dir:#146d50'));
    expect(css).toContain(compactCss('--rd-dir:#2f5f9e'));
    expect(css).toContain(compactCss('color:#4e6a5d'));
  });
});
