import type { StaticIndex, Id } from './types';
import { type Lang, englishName, tr } from './i18n';
import { isPassBy } from './pass-by';
/**
 * Boarding sides are named by the next station most of their routes head to ("往 X"), with the way buses there travel in front when the
 * feed gives it ("往西 X"): the station tells sides apart, the compass word tells you which way that is on the street.
 */
export interface NextStopLabel {
  next: string | null;
  short: string | null;
  nextEn: string | null;
  shortEn: string | null;
  agree: number;
  total: number;
}
/**
 * Labels by index, then side. An index is never changed in place (a new catalog or overlay is a new object), so a label holds for as long
 * as its index does. The home sheet's recents and the stop sheet ask for the same sides on every ETA tick, and each label scans the
 * sequence of every route at the side.
 */
const labels = new WeakMap<StaticIndex, Map<Id, NextStopLabel>>();
export function nextStopLabel(index: StaticIndex, locationId: Id): Readonly<NextStopLabel> {
  let byLocation = labels.get(index);
  if (!byLocation) labels.set(index, (byLocation = new Map()));
  let lab = byLocation.get(locationId);
  if (!lab) byLocation.set(locationId, (lab = Object.freeze(computeNextStopLabel(index, locationId))));
  return lab;
}
function computeNextStopLabel(index: StaticIndex, locationId: Id): NextStopLabel {
  const counts = new Map<string, { zh: string; english: Map<string, number>; n: number }>();
  let total = 0;
  for (const v of index.visitsByLocation[locationId] ?? []) {
    const seq = index.sequences[`${v.routeId}:${v.direction}`] ?? [],
      i = seq.findIndex(x => x.stopId === v.stopId),
      next = seq.find((x, j) => j > i && !isPassBy(x));
    total++;
    if (!next) continue;
    const en = englishName(next.nameEn ?? (next.locationId ? index.locations[next.locationId]?.nameEn : undefined));
    let hit = counts.get(next.name);
    if (!hit) {
      hit = { zh: next.name, english: new Map(), n: 0 };
      counts.set(next.name, hit);
    }
    hit.n++;
    if (en) hit.english.set(en, (hit.english.get(en) ?? 0) + 1);
  }
  let best: { zh: string; english: Map<string, number>; n: number } | null = null;
  for (const c of [...counts.values()].sort((a, b) => a.zh.localeCompare(b.zh))) if (!best || c.n > best.n) best = c;
  const shortZh = best ? best.zh.replace(/\(.*?\)/g, '').trim() : null;
  const en = best ? ([...best.english].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'en'))[0]?.[0] ?? null) : null;
  const shortEn = en ? en.replace(/\(.*?\)/g, '').trim() : null;
  return {
    next: best?.zh ?? null,
    short: shortZh || null,
    nextEn: en,
    shortEn: shortEn || null,
    agree: best?.n ?? 0,
    total,
  };
}

/** The feed's 8-way travel bearing as a word: 往西 / Westbound. */
export const COMPASS: Record<string, readonly [string, string]> = {
  N: ['北', 'Northbound'],
  NE: ['東北', 'Northeastbound'],
  E: ['東', 'Eastbound'],
  SE: ['東南', 'Southeastbound'],
  S: ['南', 'Southbound'],
  SW: ['西南', 'Southwestbound'],
  W: ['西', 'Westbound'],
  NW: ['西北', 'Northwestbound'],
};

/**
 * Display phrase for a boarding side. A side with a next stop reads "往 X" / "to X", or with the side's travel `bearing` (StopLocation's
 * 8-way code) "往西 X" / "Westbound to X". When no route has a next stop here (every route at this side ends at it) there is nothing to
 * head toward, so it says so instead of a bare compass word. `name` is the already-language-picked short or full next-stop name.
 */
export function directionPhrase(name: string | null | undefined, lab: Pick<NextStopLabel, 'total'>, lang: Lang, bearing?: string): string {
  if (name?.trim()) {
    const c = bearing ? COMPASS[bearing] : undefined;
    return c ? tr(lang, `往${c[0]} ${name}`, `${c[1]} to ${name}`) : tr(lang, `往 ${name}`, `to ${name}`);
  }
  return lab.total > 0 ? tr(lang, '終點站', 'Terminus') : '';
}
