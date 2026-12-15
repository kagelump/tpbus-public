// features/metro/station: the MRT station sheet (MRT design §2, 2026-12-15): a tap on a station's disc or a station chosen in search opens
// a small card over the free map: the station's name, its lines' discs, plan-a-trip-here, ✕; then one row per line, `淡水 ⇄ 廣慈/奉天宮`
// and `↻ 每 5 分` (the timetable's, grey: never a countdown). Near a last train the row splits per direction; a closed line says when the
// first train is. On the map the station is ringed and its exits drawn (the nearest one filled when the rider is close). The card is
// transient, like a traffic light's: it adds no history.
import './metro.css';
import { tr, type Lang } from '../../core/i18n';
import type { MetroLine, MetroNetwork } from '../../core/metro';
import { metroRowSpoken, metroRowView, metroStationSheet, type MetroStationSheet } from '../../core/metro-station';
import type { MetroMark } from '../../core/metro-style';
import type { MetroSelection } from '../../renderer-api';
import { esc } from '../../ui/cards';
import { ICON_CLOSE } from '../../ui/icons';

const EVERY =
  '<svg class="ms-ic" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M7 7h10v3l4-4-4-4v3H5v6h2V7zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2v4z"/></svg>';
const DIRECTIONS =
  '<svg class="ms-ic" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M21.71 11.29l-9-9a.996.996 0 0 0-1.41 0l-9 9a.996.996 0 0 0 0 1.41l9 9c.39.39 1.02.39 1.41 0l9-9a.996.996 0 0 0 0-1.41zM14 14.5V12h-4v3H8v-4c0-.55.45-1 1-1h5V7.5l3.5 3.5-3.5 3.5z"/></svg>';

/** Lines whose colour is pale: their disc's letters are dark. */
const PALE = new Set(['Y', 'O', 'LB']);
/** The operators' order on the card: Taipei Metro first, the Airport MRT last. */
const OPERATOR_ORDER = ['TRTC', 'NTMC', 'NTDLRT', 'NTALRT', 'TYMC'];
/** The camera comes this close for a tapped station, so its exits show (design §2: about z16.8). */
export const STATION_ZOOM = 16.8;
/** The nearest exit is marked only when the rider is this close (metres). */
const NEAR_EXIT_M = 500;

export const lineDisc = (l: MetroLine, cls = 'ms-disc') =>
  `<span class="${cls}${PALE.has(l.id) ? ' is-pale' : ''}" style="background:${esc(l.colour || '#183d33')}" aria-hidden="true">${esc(l.id)}</span>`;

const order = (l: MetroLine) => {
  const i = OPERATOR_ORDER.indexOf(l.operator);
  return i < 0 ? OPERATOR_ORDER.length : i;
};

/** The card's HTML for `sheet`. `canPlan`: the plan-a-trip-here button shows. */
export function metroCardHtml(sheet: MetroStationSheet, lang: Lang, canPlan: boolean): string {
  const rows = [...sheet.rows].sort((a, b) => order(a.line) - order(b.line) || (a.line.id < b.line.id ? -1 : 1));
  const seen = new Set<string>();
  const discs = rows
    .filter(r => !seen.has(r.line.id) && seen.add(r.line.id))
    .map(r => lineDisc(r.line, 'ms-disc is-small'))
    .join('');
  const spokenLines = [...seen].map(id => rows.find(r => r.line.id === id)!.line).map(l => (lang === 'en' && l.nameEn) || l.nameZh);
  const title = tr(lang, `捷運${sheet.name}站`, `${sheet.name} station`);
  let h =
    `<div class="mc-head ms-head"><div class="ms-titles"><div class="mc-title ms-name" id="mc-title" aria-label="${esc(
      `${title}${tr(lang, '，', ', ')}${spokenLines.join(tr(lang, '、', ', '))}`,
    )}">${esc(sheet.name)}</div><span class="ms-discs">${discs}</span></div><span class="ms-actions">` +
    (canPlan
      ? `<button class="ms-plan" type="button" aria-label="${esc(tr(lang, '到這裡的路線', 'Routes to here'))}">${DIRECTIONS}</button>`
      : '') +
    `<button class="mc-close" type="button" aria-label="${esc(tr(lang, '關閉', 'Close'))}">${ICON_CLOSE}</button></span></div>`;
  h += '<ul class="ms-rows">';
  for (const r of rows) {
    const v = metroRowView(r, lang);
    const label = esc(metroRowSpoken(r, lang));
    if (v.kind === 'line') {
      const trail =
        v.trailTone === 'est'
          ? `<span class="ms-when is-est">${EVERY}${esc(v.trail)}</span>`
          : `<span class="ms-when is-closed">${esc(v.trail)}</span>`;
      h += `<li class="ms-row" aria-label="${label}">${lineDisc(r.line)}<span class="ms-ends" aria-hidden="true">${esc(v.text)}</span>${trail}</li>`;
    } else {
      h += `<li class="ms-row is-dirs" aria-label="${label}">${lineDisc(r.line)}<span class="ms-dirs" aria-hidden="true">${v.dirs
        .map(
          d =>
            `<span class="ms-dir${d.trailTone === 'gone' ? ' is-gone' : ''}"><span class="ms-ends">${esc(d.text)}</span><span class="ms-when is-${
              d.trailTone
            }">${d.trailTone === 'est' ? EVERY : ''}${esc(d.trail)}</span></span>`,
        )
        .join('')}</span></li>`;
    }
  }
  return h + '</ul>';
}

/** The ring and exits the map draws for the open station (the scene's `metro.selected`). `from`: the rider, for the nearest exit. */
export function metroSelection(
  net: MetroNetwork,
  mark: MetroMark,
  complex: string,
  from: { lat: number; lon: number } | null,
): MetroSelection {
  const ids = new Set((net.complexes.get(complex) ?? []).map(s => s.id));
  const exits = net.exits.filter(e => ids.has(e.station));
  // The same exit can be listed for two lines of one interchange (台北車站): draw each place once.
  const seen = new Set<string>();
  const unique = exits.filter(e => {
    const k = `${e.exit}@${e.lon.toFixed(4)},${e.lat.toFixed(4)}`;
    return !seen.has(k) && seen.add(k);
  });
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
    exits: unique.map((e, i) => ({ at: [e.lon, e.lat] as const, label: e.exit, ...(i === near ? { near: true } : {}) })),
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
  const lines = [...new Set(sheet.rows.map(r => (lang === 'en' && r.line.nameEn) || r.line.nameZh))];
  return tr(lang, `捷運${sheet.name}站，${lines.join('、')}`, `${sheet.name} station, ${lines.join(', ')}`);
}

export { metroStationSheet };
