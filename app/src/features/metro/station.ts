// features/metro/station: the MRT station sheet (MRT design §2, 2026-12-15): a tap on a station's disc or a station chosen in search opens
// a small card over the free map: the station's name, its lines' discs, plan-a-trip-here, ✕; then one row per line, `淡水 ⇄ 廣慈/奉天宮`
// and `↻ 每 5 分` (the timetable's, grey: never a countdown). Near a last train the row splits per direction; a closed line says when the
// first train is. On the map the station is ringed and its exits drawn (the nearest one filled when the rider is close). The card is
// transient, like a traffic light's: it adds no history.
import './metro.css';
import { tr, type Lang } from '../../core/i18n';
import type { MetroLine, MetroNetwork } from '../../core/metro';
import {
  metroFullName,
  metroRowSpoken,
  metroRowView,
  metroStationSheet,
  type MetroSearchRow,
  type MetroStationSheet,
} from '../../core/metro-station';
import { metroMarkName, type MetroMark } from '../../core/metro-style';
import type { MetroSelection } from '../../renderer-api';
import { buttonNameHtml } from '../../ui/button-name';
import { esc } from '../../ui/cards';
import { isPaleLine } from '../../core/planner/rail';
import { ICON_CLOSE } from '../../ui/icons';

const EVERY =
  '<svg class="ms-ic" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M7 7h10v3l4-4-4-4v3H5v6h2V7zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2v4z"/></svg>';
const DIRECTIONS =
  '<svg class="ms-ic" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M21.71 11.29l-9-9a.996.996 0 0 0-1.41 0l-9 9a.996.996 0 0 0 0 1.41l9 9c.39.39 1.02.39 1.41 0l9-9a.996.996 0 0 0 0-1.41zM14 14.5V12h-4v3H8v-4c0-.55.45-1 1-1h5V7.5l3.5 3.5-3.5 3.5z"/></svg>';

/** The operators' order on the card: Taipei Metro first, the Airport MRT last. */
const OPERATOR_ORDER = ['TRTC', 'NTMC', 'NTDLRT', 'NTALRT', 'TYMC'];
/** The camera comes this close for a tapped station, so its exits show (design §2: about z16.8). */
export const STATION_ZOOM = 16.8;
/** The nearest exit is marked only when the rider is this close (metres). */
const NEAR_EXIT_M = 500;
/** Two exits with one label this close are one (an interchange's lines list it twice). */
const SAME_EXIT_M = 25;

export const lineDisc = (l: MetroLine, cls = 'ms-disc') =>
  `<span class="${cls}${isPaleLine(l.id) ? ' is-pale' : ''}" style="background:${esc(l.colour || '#183d33')}" aria-hidden="true">${esc(l.id)}</span>`;

const order = (l: MetroLine) => {
  const i = OPERATOR_ORDER.indexOf(l.operator);
  return i < 0 ? OPERATOR_ORDER.length : i;
};

/** The lines in the card's order (Taipei Metro first, the Airport MRT last), each once. Search rows use the same order. */
export function lineOrder<T extends { line: MetroLine } | MetroLine>(xs: readonly T[]): T[] {
  const l = (x: T) => ('line' in x ? x.line : x) as MetroLine;
  return [...xs].sort((a, b) => order(l(a)) - order(l(b)) || (l(a).id < l(b).id ? -1 : 1));
}

/** A station's search row inside its button, the same in search and in the trip planner's picker: the spoken name and lines, the 捷運
 *  chip, then the name over its lines' discs. `text`: the class of the visible text (each list styles its own). */
export function metroHitHtml(r: Pick<MetroSearchRow, 'name' | 'lines'>, lang: Lang, text = 'search-hit-text'): string {
  const lines = lineOrder(r.lines);
  const spoken = `${metroFullName(r.name, lang)}${tr(lang, '，', ', ')}${lines.map(l => (lang === 'en' && l.nameEn) || l.nameZh).join(tr(lang, '、', ', '))}`;
  return `${buttonNameHtml(spoken)}<em aria-hidden="true">${tr(lang, '捷運', 'MRT')}</em><span class="${text}" aria-hidden="true">${esc(r.name)}<span class="ms-hit-lines">${lines
    .map(l => lineDisc(l, 'ms-disc is-hit'))
    .join('')}</span></span>`;
}

/** The card's HTML for `sheet`. `canPlan`: the plan-a-trip-here button shows. Everything spoken is in `.sr-only` text: the visible parts
 *  are hidden from screen readers (an `aria-label` on a plain element is often not read). */
export function metroCardHtml(sheet: MetroStationSheet, lang: Lang, canPlan: boolean): string {
  const rows = lineOrder(sheet.rows);
  const seen = new Set<string>();
  const lines = rows.filter(r => !seen.has(r.line.id) && seen.add(r.line.id)).map(r => r.line);
  // One line: its disc is on the row already, so the title has none.
  const discs =
    lines.length > 1 ? `<span class="ms-discs" aria-hidden="true">${lines.map(l => lineDisc(l, 'ms-disc is-small')).join('')}</span>` : '';
  const spokenLines = lines.map(l => (lang === 'en' && l.nameEn) || l.nameZh);
  const title = metroFullName(sheet.name, lang);
  let h =
    `<div class="mc-head ms-head"><div class="ms-titles"><div class="mc-title ms-name" id="mc-title">${buttonNameHtml(
      `${title}${tr(lang, '，', ', ')}${spokenLines.join(tr(lang, '、', ', '))}`,
    )}<span aria-hidden="true">${esc(sheet.name)}</span></div>${discs}</div><span class="ms-actions">` +
    (canPlan
      ? `<button class="ms-plan" type="button" aria-label="${esc(tr(lang, '到這裡的路線', 'Routes to here'))}">${DIRECTIONS}</button>`
      : '') +
    `<button class="mc-close" type="button" aria-label="${esc(tr(lang, '關閉', 'Close'))}">${ICON_CLOSE}</button></span></div>`;
  h += '<ul class="ms-rows">';
  for (const r of rows) {
    const v = metroRowView(r, lang);
    const spoken = buttonNameHtml(metroRowSpoken(r, lang));
    if (v.kind === 'line') {
      const trail =
        v.trailTone === 'est'
          ? `<span class="ms-when is-est">${EVERY}${esc(v.trail)}</span>`
          : `<span class="ms-when is-closed">${esc(v.trail)}</span>`;
      h += `<li class="ms-row">${spoken}<span class="ms-vis" aria-hidden="true">${lineDisc(r.line)}<span class="ms-ends">${esc(v.text)}</span>${trail}</span></li>`;
    } else {
      h += `<li class="ms-row is-dirs">${spoken}<span class="ms-vis" aria-hidden="true">${lineDisc(r.line)}<span class="ms-dirs">${v.dirs
        .map(
          d =>
            `<span class="ms-dir${d.trailTone === 'gone' ? ' is-gone' : ''}"><span class="ms-ends">${esc(d.text)}</span><span class="ms-when is-${
              d.trailTone
            }">${d.trailTone === 'est' ? EVERY : ''}${esc(d.trail)}</span></span>`,
        )
        .join('')}</span></span></li>`;
    }
  }
  return h + '</ul>';
}

/** An exit's label as riders see it on the station's signs: `A1-E3` → `3`, `LB01-3` → `3`, `M8` stays; an unnumbered exit (`0`) none. */
export function exitLabel(raw: string): string {
  const s = raw.replace(/^.*-E?/, '');
  return s === '0' ? '' : s;
}

/** The ring, name and exits the map draws for the open station (the scene's `metro.selected`). `from`: the rider, for the nearest exit. */
export function metroSelection(
  net: MetroNetwork,
  mark: MetroMark,
  complex: string,
  from: { lat: number; lon: number } | null,
  lang: Lang,
): MetroSelection {
  const ids = new Set((net.complexes.get(complex) ?? []).map(s => s.id));
  const exits = net.exits.filter(e => ids.has(e.station));
  // The same exit can be listed for two lines of one interchange (台北車站 M8, a few metres apart): one disc per label within 25 m.
  const unique: typeof exits = [];
  for (const e of exits) {
    const label = exitLabel(e.exit);
    if (label && unique.some(u => exitLabel(u.exit) === label && metres(u, e) <= SAME_EXIT_M)) continue;
    unique.push(e);
  }
  let near = -1;
  if (from) {
    let best = NEAR_EXIT_M;
    unique.forEach((e, i) => {
      const d = metres(from, e);
      if (d < best) {
        best = d;
        near = i;
      }
    });
  }
  return {
    at: [mark.lon, mark.lat],
    name: metroMarkName(mark, lang),
    exits: unique.map((e, i) => ({ at: [e.lon, e.lat] as const, label: exitLabel(e.exit), ...(i === near ? { near: true } : {}) })),
  };
}

function metres(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const k = Math.PI / 180;
  return Math.hypot((b.lon - a.lon) * k * Math.cos(((a.lat + b.lat) / 2) * k), (b.lat - a.lat) * k) * 6_371_000;
}

/** The card's text changes at most once a minute (a frequency window, a last train): this often it is redrawn while open. */
export const CARD_REFRESH_MS = 30_000;

/** The spoken announcement when a station opens: its name and lines. */
export function metroAnnounce(sheet: MetroStationSheet, lang: Lang): string {
  const lines = [...new Set(lineOrder(sheet.rows).map(r => (lang === 'en' && r.line.nameEn) || r.line.nameZh))];
  return `${metroFullName(sheet.name, lang)}${tr(lang, '，', ', ')}${lines.join(tr(lang, '、', ', '))}`;
}

export { metroStationSheet };
