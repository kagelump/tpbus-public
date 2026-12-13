// The bus route keypad renderer: layout on either side, labels in both languages, dimmed and nearby keys, the 幹線 picker and
// 更多 in the same footprint. Pure state -> HTML.
import { describe, expect, it } from 'vitest';
import { buildRouteKeyCatalog, EMPTY_CONTEXT, type KeypadContext } from '../src/core/route-keys';
import { renderRouteKeypadHtml, type KeypadRenderInput } from '../src/ui/route-keypad';
import type { Route } from '../src/core/types';

const R = (id: string, name: string, nameEn?: string): Route => ({ id, name, nameEn, departure: '', destination: '', operator: '' });
const ROUTES = [
  R('r1', '605', '605'),
  R('r2', '605副', '605Sub'),
  R('r3', '紅28', 'R28'),
  R('r4', '南京幹線', 'Nanjing Metro Bus'),
  R('r5', '敦化幹線', 'Dunhua Metro Bus'),
  R('r6', '市民小巴12', 'M12'),
];
const zh = buildRouteKeyCatalog(ROUTES, 'zh-Hant');
const en = buildRouteKeyCatalog(ROUTES, 'en');
const html = (o: Partial<KeypadRenderInput>) =>
  renderRouteKeypadHtml({ q: '', cat: zh, ctx: EMPTY_CONTEXT, side: 'right', panel: 'keys', lang: 'zh-Hant', ...o });
/** The data-k/data-v of every key, in DOM (= focus) order. */
const keys = (h: string) =>
  [...h.matchAll(/data-k="([^"]+)"(?: data-v="([^"]*)")?/g)].map(m => m[1] + (m[2] !== undefined ? ':' + m[2] : ''));

describe('route keypad renderer', () => {
  it('draws the prefix row, then the adaptive column and the digits in display order', () => {
    const k = keys(html({ q: '605' }));
    expect(k.slice(0, 7)).toEqual(['h:紅', 'h:藍', 'h:綠', 'h:棕', 'h:橘', 'h:小', 'h:F']);
    // Digits on the right: the column (one suffix, 幹線) comes first in focus order, then 1–9, 更多, 0, ⌫.
    expect(k.slice(7)).toEqual([
      's:副',
      'trunks',
      'd:1',
      'd:2',
      'd:3',
      'd:4',
      'd:5',
      'd:6',
      'd:7',
      'd:8',
      'd:9',
      'more',
      'd:0',
      'bs',
      'os',
      'hide',
      'show',
    ]);
  });
  it('puts the keys in one block and the bar that brings them back after it', () => {
    const h = html({ q: '605' });
    expect(h.startsWith('<div class="rk-keys">')).toBe(true);
    expect(h).toMatch(/<div class="rk-dock"><button type="button" class="rk-key rk-dock-key" data-k="show" aria-label="顯示公車鍵盤">/);
    expect(html({ lang: 'en' })).toContain('aria-label="Show the bus keypad"');
  });
  it("draws the corner keys' and the bar's marks as centred icons in both platform shapes, not font glyphs", () => {
    const h = html({ q: '605' });
    expect(h).not.toMatch(/[⌨⌄⌃]/);
    const btn = (k: string) => h.match(new RegExp(`<button[^>]*data-k="${k}"[^>]*>(.*?)</button>`))?.[1] ?? '';
    for (const k of ['os', 'hide', 'show']) {
      const b = btn(k);
      expect(b).toMatch(/<svg [^>]*aria-hidden="true"/);
      expect(b).toMatch(/class="rk-ic[ "]/); // style.css strokes it with the platform's line ends
    }
    // ⌄ (hide) and ⌃ (the bar's show) are the one chevron, turned.
    expect(btn('hide')).toContain('<path class="rk-ic" d="M6 9l6 6 6-6"/>');
    expect(btn('show')).toContain('<path class="rk-ic" d="M6 15l6-6 6 6"/>');
  });
  it('mirrors only the two lower blocks for digits on the left', () => {
    const k = keys(html({ q: '605', side: 'left' }));
    expect(k.slice(0, 7)).toEqual(['h:紅', 'h:藍', 'h:綠', 'h:棕', 'h:橘', 'h:小', 'h:F']);
    expect(k.slice(7, 19)).toEqual(['d:1', 'd:2', 'd:3', 'd:4', 'd:5', 'd:6', 'd:7', 'd:8', 'd:9', 'more', 'd:0', 'bs']);
    expect(k.slice(19, 21)).toEqual(['s:副', 'trunks']);
  });
  it('keeps three slots, blank ones reserved but not focusable', () => {
    const h = html({ q: '605' });
    expect(h.match(/rk-slot/g)!.length).toBe(3);
    expect(h.match(/rk-slot is-empty" aria-hidden="true"/g)!.length).toBe(2);
  });
  it('dims keys that lead nowhere, and says so in words', () => {
    const h = html({ q: '605' });
    expect(h).toMatch(/class="rk-key rk-digit is-dim" data-k="d" data-v="9" aria-label="9，沒有符合的路線"/);
    expect(h).toMatch(/class="rk-key rk-pre tone-red is-dim"/);
  });
  it('marks nearby keys with a dot and in the label', () => {
    const ctx: KeypadContext = { at: null, distM: new Map([['r4', 80]]), emptyTrunks: [{ id: 'r4', nearby: true }] };
    const h = html({ ctx });
    expect(h).toContain('data-k="t" data-v="r4" aria-label="南京幹線，附近">南京<i class="rk-near"');
    const picker = html({ ctx, panel: 'trunks' });
    expect(picker).toContain('aria-label="南京幹線，附近">南京<i class="rk-near"');
    expect(picker).toContain('aria-label="敦化幹線">敦化</button>');
    expect(picker).toContain('附近路線 · 固定排列');
  });
  it('does not call a route a short walk away nearby', () => {
    // distM reaches as far as a walking time is shown (about 1.1 km); only NEARBY_MAX_M counts as nearby.
    const ctx: KeypadContext = { at: null, distM: new Map([['r4', 900]]), emptyTrunks: [] };
    const picker = html({ ctx, panel: 'trunks' });
    expect(picker).toContain('aria-label="南京幹線">南京</button>');
    expect(picker).not.toContain('附近路線');
  });
  it('labels keys in English in the English UI', () => {
    const h = renderRouteKeypadHtml({ q: '', cat: en, ctx: EMPTY_CONTEXT, side: 'right', panel: 'keys', lang: 'en' });
    expect(h).toContain('aria-label="Prefix R, red">R</button>');
    expect(h).toContain('>Metro Bus</button>');
    expect(renderRouteKeypadHtml({ q: '', cat: en, ctx: EMPTY_CONTEXT, side: 'right', panel: 'trunks', lang: 'en' })).toContain(
      '>Nanjing</button>',
    );
  });
  it('opens 更多 and the picker in the same footprint, with a way back', () => {
    for (const panel of ['trunks', 'more'] as const) {
      const h = html({ panel });
      expect(h).toContain(`class="rk-body rk-panel" data-panel="${panel}"`);
      expect(keys(h)).toContain('back');
      expect(h).not.toContain('data-k="d"');
    }
    expect(keys(html({ panel: 'more' }))).toContain('h:市民小巴');
  });
  it('escapes text from the data', () => {
    const cat = buildRouteKeyCatalog([R('x', '9<b>')], 'zh-Hant');
    expect(renderRouteKeypadHtml({ q: '9', cat, ctx: EMPTY_CONTEXT, side: 'right', panel: 'keys', lang: 'zh-Hant' })).not.toContain('<b>');
  });
});
