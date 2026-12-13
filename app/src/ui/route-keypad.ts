// Pure renderer for the bus route keypad: query + catalog + context -> HTML. The keypad's DOM controller
// (features/search/keypad.ts) owns events and state; this only draws.
//
// Layout (digits on the right; `side: 'left'` mirrors the two lower blocks, never the digit order):
//   紅 藍 綠 棕 橘 小 F           fixed prefix row
//   [slot] 1 2 3                  three adaptive slots (suffixes after a number, trunks for an empty query)
//   [slot] 4 5 6
//   [slot] 7 8 9
//   幹線   更多 0 ⌫                幹線 is always there
// DOM order follows the displayed order, so focus moves the way the keys are laid out.
import { type Lang, tr } from '../core/i18n';
import {
  adaptiveKeys,
  liveKeys,
  nearbyBoost,
  TOP_PREFIXES,
  trunkGroups,
  trunkKeyLabel,
  type AdaptiveKey,
  type KeypadContext,
  type RouteKeyCatalog,
} from '../core/route-keys';
import type { KeypadSide } from '../core/settings';
import { esc } from './cards';
import { svg } from './icons';

export type KeypadPanel = 'keys' | 'trunks' | 'more';
export interface KeypadRenderInput {
  q: string;
  cat: RouteKeyCatalog;
  ctx: KeypadContext;
  side: KeypadSide;
  panel: KeypadPanel;
  lang: Lang;
}

/** A key's action, read back by the controller: d digit, h head, s suffix, t trunk (route id), and the fixed controls (`show` is the
 *  bar that brings a put-away keypad back). */
export type KeyAction = 'd' | 'h' | 's' | 't' | 'bs' | 'more' | 'trunks' | 'back' | 'os' | 'hide' | 'show';

const key = (k: KeyAction, label: string, aria: string, cls = '', v?: string) =>
  `<button type="button" class="rk-key${cls ? ' ' + cls : ''}" data-k="${k}"${v !== undefined ? ` data-v="${esc(v)}"` : ''} aria-label="${esc(aria)}">${label}</button>`;
const noMatch = (lang: Lang) => tr(lang, '，沒有符合的路線', ', no matching route');
const nearbyNote = (lang: Lang) => tr(lang, '，附近', ', nearby');
const dot = '<i class="rk-near" aria-hidden="true"></i>';

function adaptiveKey(a: AdaptiveKey | undefined, lang: Lang): string {
  if (!a) return '<span class="rk-key rk-slot is-empty" aria-hidden="true"></span>';
  const aria =
    a.kind === 'trunk'
      ? a.text + (a.nearby ? nearbyNote(lang) : '')
      : tr(lang, `加上「${a.label}」`, `Add “${a.label}”`) + (a.nearby ? nearbyNote(lang) : '');
  const wide = [...a.label].length > 3 ? ' is-long' : '';
  return key(
    a.kind === 'trunk' ? 't' : 's',
    `${esc(a.label)}${a.nearby ? dot : ''}`,
    aria,
    `rk-slot${wide}`,
    a.kind === 'trunk' ? a.routeIds[0] : a.text,
  );
}

function keysPanel(i: KeypadRenderInput): string {
  const { q, cat, ctx, side, lang } = i;
  const live = liveKeys(q, cat);
  const prefixes = cat.prefixes
    .map((p, n) => {
      const t = TOP_PREFIXES[n]!;
      const on = live.heads.get(p.head) !== false;
      const aria = tr(lang, `字首 ${p.head}`, `Prefix ${p.head}, ${t.en}`) + (on ? '' : noMatch(lang));
      return key('h', esc(p.head), aria, `rk-pre tone-${p.tone}${on ? '' : ' is-dim'}`, p.head);
    })
    .join('');
  const digit = (d: number) =>
    key('d', String(d), String(d) + (live.digits[d] ? '' : noMatch(lang)), `rk-digit${live.digits[d] ? '' : ' is-dim'}`, String(d));
  const pad =
    [1, 2, 3, 4, 5, 6, 7, 8, 9].map(digit).join('') +
    key('more', esc(tr(lang, '更多', 'More')), tr(lang, '更多字首', 'More prefixes'), 'rk-fn') +
    digit(0) +
    key('bs', '<span aria-hidden="true">⌫</span>', tr(lang, '刪除', 'Delete'), 'rk-fn');
  const slots = adaptiveKeys(q, cat, ctx);
  const col =
    [0, 1, 2].map(n => adaptiveKey(slots[n], lang)).join('') +
    key('trunks', esc(tr(lang, '幹線', 'Metro Bus')), tr(lang, '幹線公車', 'Metro Bus routes'), 'rk-fn rk-trunk');
  const colHtml = `<div class="rk-col" role="group" aria-label="${esc(tr(lang, '路線變化與幹線', 'Route variants and Metro Bus'))}">${col}</div>`;
  const padHtml = `<div class="rk-pad" role="group" aria-label="${esc(tr(lang, '數字', 'Digits'))}">${pad}</div>`;
  return (
    `<div class="rk-prefix" role="group" aria-label="${esc(tr(lang, '字首', 'Prefixes'))}">${prefixes}</div>` +
    `<div class="rk-main">${side === 'right' ? colHtml + padHtml : padHtml + colHtml}</div>`
  );
}

function panelHead(title: string, lang: Lang): string {
  return `<div class="rk-panel-head"><h2>${esc(title)}</h2>${key('back', esc(tr(lang, '返回', 'Back')), tr(lang, '返回公車鍵盤', 'Back to the keypad'), 'rk-back')}</div>`;
}

function trunksPanel(i: KeypadRenderInput): string {
  const { cat, ctx, lang } = i;
  const near = new Set([...ctx.distM].filter(([, d]) => nearbyBoost(d) > 0).map(([id]) => id));
  let anyNear = false;
  const groups = trunkGroups(cat)
    .map(g => {
      const keys = g.routes
        .map(r => {
          const n = near.has(r.id);
          anyNear ||= n;
          const label = trunkKeyLabel(r, lang);
          return key(
            't',
            `${esc(label)}${n ? dot : ''}`,
            r.label + (n ? nearbyNote(lang) : ''),
            `rk-trunk-key tone-${g.id}${[...label].length > 3 ? ' is-long' : ''}`,
            r.id,
          );
        })
        .join('');
      return `<section><h3>${esc(g.title)}</h3><div class="rk-grid" role="group" aria-label="${esc(g.title)}">${keys}</div></section>`;
    })
    .join('');
  const legend = anyNear ? `<p class="rk-legend">${dot}${esc(tr(lang, '附近路線 · 固定排列', 'Nearby · fixed order'))}</p>` : '';
  return panelHead(tr(lang, '幹線公車', 'Metro Bus routes'), lang) + `<div class="rk-scroll">${groups}${legend}</div>`;
}

function morePanel(i: KeypadRenderInput): string {
  const { cat, lang } = i;
  const keys = cat.words
    .map(w =>
      key(
        'h',
        esc(w.label),
        tr(lang, `字首 ${w.label}，${w.count} 條路線`, `Prefix ${w.label}, ${w.count} route${w.count === 1 ? '' : 's'}`),
        `rk-word${[...w.label].length > 5 ? ' is-xlong' : [...w.label].length > 4 ? ' is-long' : ''}`,
        w.head,
      ),
    )
    .join('');
  const note = tr(lang, '其他名稱請用一般鍵盤搜尋', 'Search other names with the standard keyboard');
  return (
    panelHead(tr(lang, '更多字首', 'More prefixes'), lang) +
    `<div class="rk-scroll"><div class="rk-grid" role="group" aria-label="${esc(tr(lang, '更多字首', 'More prefixes'))}">${keys}</div><p class="rk-legend">${esc(note)}</p></div>`
  );
}

const KEYS_ICON =
  '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="currentColor"><rect x="3" y="4" width="5" height="4" rx="1"/><rect x="9.5" y="4" width="5" height="4" rx="1"/><rect x="16" y="4" width="5" height="4" rx="1"/><rect x="3" y="10" width="5" height="4" rx="1"/><rect x="9.5" y="10" width="5" height="4" rx="1"/><rect x="16" y="10" width="5" height="4" rx="1"/><rect x="3" y="16" width="5" height="4" rx="1"/><rect x="9.5" y="16" width="5" height="4" rx="1"/><rect x="16" y="16" width="5" height="4" rx="1"/></svg>';

// The corner keys' and the bar's marks are drawn, not typed: ⌨︎ ⌄ ⌃ are font glyphs whose ink sits off the middle of the line (the
// chevrons ride low and high in their em box, and each platform's font draws them at its own size and weight), so they never centred
// in their keys. Each mark here has its ink centred on (12, 12). One outline for both platforms; style.css strokes it and gives it
// the platform's ends (`.rk-ic`, ui/platform-look): round, as SF Symbols' keyboard and chevron, on iOS; square, as Material's,
// elsewhere. The
// keyboard's keys are zero-length dashes, so the line caps draw them as dots or squares. Hide (⌄) and show (⌃) are one chevron, turned.
const KEYBOARD = svg(
  '<g class="rk-ic rk-kbd"><rect x="2.4" y="5.4" width="19.2" height="13.2" rx="2.4"/><path d="M6 9.4h12M6 12.2h12" stroke-dasharray="0 3"/><path d="M8.5 15h7"/></g>',
);
const chevron = (d: string) => svg(`<path class="rk-ic" d="${d}"/>`);
const CHEVRON_DOWN = chevron('M6 9l6 6 6-6');
const CHEVRON_UP = chevron('M6 15l6-6 6 6');

/** The keys (with the standard-keyboard and hide keys in the bottom corners, either side of the home indicator) and the bar a put-away
 *  keypad leaves at the bottom of the screen. The controller shows one or the other. */
export function renderRouteKeypadHtml(i: KeypadRenderInput): string {
  const body = i.panel === 'trunks' ? trunksPanel(i) : i.panel === 'more' ? morePanel(i) : keysPanel(i);
  const foot =
    key(
      'os',
      `${KEYBOARD}<span>${esc(tr(i.lang, '一般鍵盤', 'Keyboard'))}</span>`,
      tr(i.lang, '改用一般鍵盤', 'Use the standard keyboard'),
      'rk-foot-key',
    ) + key('hide', CHEVRON_DOWN, tr(i.lang, '收起公車鍵盤', 'Hide the bus keypad'), 'rk-foot-key rk-hide');
  const bar = key(
    'show',
    `${KEYS_ICON}<span>${esc(tr(i.lang, '公車鍵盤', 'Bus keypad'))}</span><span class="rk-dock-chev">${CHEVRON_UP}</span>`,
    tr(i.lang, '顯示公車鍵盤', 'Show the bus keypad'),
    'rk-dock-key',
  );
  return (
    `<div class="rk-keys"><div class="rk-body${i.panel === 'keys' ? '' : ' rk-panel'}" data-panel="${i.panel}">${body}</div><div class="rk-foot">${foot}</div></div>` +
    `<div class="rk-dock">${bar}</div>`
  );
}
