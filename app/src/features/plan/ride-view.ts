// features/plan/ride-view: the ride primitive and the walk mark as HTML (design of 2026-12-11, /mnt/project-files/journey-planner/
// ride-primitive/). A ride is WHO (the route chip; interchangeable routes are segments of one chip) · WHEN (live: a dot and a bare
// number; estimate: grey, ↻ and 每, never a bare number) · WHERE (the boarding stop, shown by the caller). Pure: string in, string out.
// Icons are aria-hidden; the caller labels the whole unit.
import { tr, type Lang } from '../../core/i18n';
import { TOKENS } from '../../presentation/tokens';
import { esc } from '../../ui/cards';
import { tierMark } from '../../ui/icons';
import type { Ride, RideWhen } from './model';

const svg = (d: string, cls: string) =>
  `<svg class="pl-ic ${cls}" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="${d}"/></svg>`;

/** Material Symbols paths (Apache 2.0). */
export const ICON = {
  walk: svg(
    'M13.5 5.5c1.1 0 2-.9 2-2s-.9-2-2-2-2 .9-2 2 .9 2 2 2zM9.8 8.9 7 23h2.1l1.8-8 2.1 2v6h2v-7.5l-2.1-2 .6-3C14.8 12 16.8 13 19 13v-2c-1.9 0-3.5-1-4.3-2.4l-1-1.6c-.4-.6-1-1-1.7-1-.3 0-.5.1-.8.1L6 8.3V13h2V9.6l1.8-.7',
    'is-walk',
  ),
  run: svg(
    'M13.49 5.48c1.1 0 2-.9 2-2s-.9-2-2-2-2 .9-2 2 .9 2 2 2zm-3.6 13.9 1-4.4 2.1 2v6h2v-7.5l-2.1-2 .6-3c1.3 1.5 3.3 2.5 5.5 2.5v-2c-1.9 0-3.5-1-4.3-2.4l-1-1.6c-.4-.6-1-1-1.7-1-.3 0-.5.1-.8.1l-5.2 2.2v4.7h2v-3.4l1.8-.7-1.6 8.1-4.9-1-.4 2 7 1.4z',
    'is-run',
  ),
  every: svg('M7 7h10v3l4-4-4-4v3H5v6h2V7zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2v4z', 'is-every'),
  play: svg('M8 5v14l11-7z', 'is-play'),
};

export const paletteColor = (i: number) => TOKENS.palette[i % TOKENS.palette.length];

/** A walk: the walker and its minutes, always approximate (a straight-line estimate). Compact: "~8"; row: "約 8 分". */
export function walkMarkHtml(min: number, lang: Lang, size: 'compact' | 'row', note = ''): string {
  const text = size === 'compact' ? `~${min}` : tr(lang, `約 ${min} 分`, `~${min} min`);
  return `<span class="pl-wk is-${size}">${ICON.walk}<span>${esc(text + note)}</span></span>`;
}

const tightWord = (lang: Lang, size: 'compact' | 'row') =>
  size === 'row' ? `<span class="pl-tight-word">${esc(tr(lang, '可能趕不上', 'might miss it'))}</span>` : '';

/** WHEN: live and estimate are separate families (colour, weight, icon, the word 每), so a frequency never reads as a countdown. */
export function whenHtml(w: RideWhen, lang: Lang, size: 'compact' | 'row'): string {
  switch (w.kind) {
    case 'live':
      return w.tight
        ? `<span class="pl-rwhen is-tight">${ICON.run}<b>${w.min}</b>${esc(tr(lang, ' 分', ' min'))}${tightWord(lang, size)}</span>`
        : `<span class="pl-rwhen is-live"><i class="pl-dot"></i><b>${w.min}</b>${esc(tr(lang, ' 分', ' min'))}</span>`;
    case 'every':
      return `<span class="pl-rwhen is-est">${ICON.every}${esc(tr(lang, `每 ${w.min} 分`, `every ${w.min} min`))}</span>`;
    case 'first':
      return `<span class="pl-rwhen is-est">${ICON.every}${esc(tr(lang, '等首班', 'first train'))}</span>`;
    case 'unknown':
      // Never a bare "?": compact shows nothing (the chip alone), the timeline row says it in words.
      return size === 'row'
        ? `<span class="pl-rwhen is-est">${ICON.every}${esc(tr(lang, '班距未公布', 'Frequency not published'))}</span>`
        : '';
    case 'last':
      return `<span class="pl-rwhen is-est is-last${w.soon ? ' is-soon' : ''}">${esc(tr(lang, `末班 ${w.clock}`, `last ${w.clock}`))}</span>`;
    case 'lastBus':
      return `<span class="pl-rwhen is-est is-last${w.soon ? ' is-soon' : ''}">${w.every && size === 'row' ? esc(tr(lang, `每 ${w.every} 分 · `, `every ${w.every} min · `)) : ''}${esc(tr(lang, `末班約 ${w.clock}`, `last ~${w.clock}`))}</span>`;
    case 'sched':
      // By the timetable, on the first ride: about how many minutes, with the clock mark every timetable time has (no live dot).
      return `<span class="pl-rwhen ${w.tight ? 'is-tight' : 'is-est'}">${w.tight ? ICON.run : ''}${esc(
        w.min < 1 ? tr(lang, '即將', 'Soon') : tr(lang, `約 ${w.min} 分`, `~${w.min} min`),
      )}${tierMark('scheduled')}${w.tight ? tightWord(lang, size) : ''}</span>`;
    case 'at':
      return `<span class="pl-rwhen ${w.tight ? 'is-tight' : 'is-est'} is-at">${w.tight ? ICON.run : ''}${esc(
        tr(lang, `約 ${w.clock}`, `~${w.clock}`),
      )}${w.listed ? tierMark('scheduled') : ''}${w.tight ? tightWord(lang, size) : ''}</span>`;
  }
}

/**
 * How many more buses do the ride than the `shown` ones on its chip, in words: "或另外 2 條路線". '' when there are none. A bare "+2" said
 * nothing to riders.
 */
export function othersText(r: Ride, shown: number, lang: Lang): string {
  const n = r.rail ? 0 : r.routes.length - shown;
  return n > 0 ? tr(lang, `或另外 ${n} 條路線`, `or ${n} other ${n === 1 ? 'route' : 'routes'}`) : '';
}

/** WHO: one chip, the planned route first, interchangeable routes as segments, `max` at most (othersText says how many more). */
export function routeChipHtml(r: Ride, max: number): string {
  // A train: a round disc in the line's official colour (MRT design §4), so shape tells train from bus.
  if (r.rail)
    return `<span class="pl-rchip is-rail${r.rail.pale ? ' is-pale' : ''}" style="--pl-c:${esc(r.rail.colour || '#183d33')}"><span class="pl-rseg">${esc(
      r.routes[0] ?? '',
    )}</span></span>`;
  return `<span class="pl-rchip" style="--pl-c:${paletteColor(r.colorIndex)}">${r.routes
    .slice(0, max)
    .map(n => `<span class="pl-rseg">${esc(n)}</span>`)
    .join('')}</span>`;
}

/** The ride at compact size (an option row, the Start button): one route and WHEN, as one unit. */
export function rideCompactHtml(r: Ride, lang: Lang): string {
  // An unknown wait has no compact form: the route chip stands alone.
  const w = r.when;
  const tight = (w?.kind === 'live' || w?.kind === 'sched') && w.tight;
  const fam = !w || w.kind === 'unknown' ? '' : tight ? ' is-tight' : w.kind === 'live' ? ' is-live' : ' is-est';
  return `<span class="pl-rp${fam}${r.rail ? ' is-rail' : ''}">${routeChipHtml(r, 1)}${r.when ? whenHtml(r.when, lang, 'compact') : ''}</span>`;
}

/** A station exit as a small ring beside the station's name (`中山 ③`, MRT design §4). */
export function exitRingHtml(exit: string | undefined): string {
  return exit ? `<span class="pl-exit" aria-hidden="true">${esc(exit)}</span>` : '';
}
