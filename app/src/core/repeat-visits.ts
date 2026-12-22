// core/repeat-visits: telling apart two visits of one route and direction at the same boarding side (kagelump/tpbus#286).
// A loop or figure-eight route can pass one stop location twice in the same direction (New Taipei loops and 幸福巴士 F-routes
// mostly), so the stop sheet shows two cards with the same route name and destination but different ETAs. Each such card gets a short
// hint that tells the visits apart:
// - "經 X" / "via X", X being the nearest stop downstream (the next stop, else the one after it) whose name differs between every
//   visit, so the rider can match the card to the way the bus will go on;
// - otherwise the visit's order along the route, 「第1次經過」/"1st pass".
// Pure: a function of the static index's sequences and the rows shown.
import { tr, englishName, type Lang } from './i18n';
import type { Arrival, StaticIndex, RouteVisit } from './types';

/** How far downstream a "via" stop may be: the next stop or the one after it. Further away it stops helping the rider. */
const VIA_REACH = 2;

export type VisitHint = { kind: 'via'; name: string; nameEn: string | null } | { kind: 'pass'; n: number };

type Row = Pick<Arrival, 'routeId' | 'direction' | 'locationId' | 'stopId'>;

/** The key a row's hint is filed under: one visit of one route direction. */
export const visitKey = (a: Pick<Arrival, 'routeId' | 'direction' | 'stopId'>): string => `${a.routeId}:${a.direction}:${a.stopId}`;

const shortName = (s: string) => s.replace(/\(.*?\)/g, '').trim() || s;

/**
 * Hints for the rows that share a route, direction and location with another row, keyed by `visitKey`. Rows that are the only visit of
 * their route direction at the location get none, nor does a group whose visits the index cannot place.
 */
export function repeatVisitHints(index: Pick<StaticIndex, 'sequences' | 'locations'>, rows: readonly Row[]): Map<string, VisitHint> {
  const groups = new Map<string, Row[]>();
  for (const r of rows) {
    const k = `${r.locationId}|${r.routeId}:${r.direction}`;
    const g = groups.get(k);
    if (!g) groups.set(k, [r]);
    else if (!g.some(x => x.stopId === r.stopId)) g.push(r);
  }
  const hints = new Map<string, VisitHint>();
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const seq = index.sequences[`${group[0]!.routeId}:${group[0]!.direction}`] ?? [];
    const at = group.map(r => seq.findIndex(v => v.stopId === r.stopId));
    if (at.some(i => i < 0)) continue;
    const order = group.map((r, i) => ({ r, i: at[i]! })).sort((x, y) => x.i - y.i);
    const via = viaStops(
      index,
      seq,
      order.map(x => x.i),
    );
    order.forEach(({ r }, n) => hints.set(visitKey(r), via?.[n] ?? { kind: 'pass', n: n + 1 }));
  }
  return hints;
}

/**
 * The nearest downstream stops (within VIA_REACH) whose names, as the card shows them in either language, tell every visit apart, one
 * per visit; null when none do. Names that differ only in a bracketed part read alike on the card, so they don't count.
 */
function viaStops(
  index: Pick<StaticIndex, 'locations'>,
  seq: readonly RouteVisit[],
  at: readonly number[],
): Extract<VisitHint, { kind: 'via' }>[] | null {
  for (let k = 1; k <= VIA_REACH; k++) {
    const stops = at.map(i => seq[i + k]);
    if (stops.some(s => !s)) return null; // a visit near the route's end: order is the honest label
    const hints = stops.map(s => ({
      kind: 'via' as const,
      name: s!.name,
      nameEn: s!.nameEn ?? index.locations[s!.locationId]?.nameEn ?? null,
    }));
    const apart = (lang: Lang) => new Set(hints.map(h => visitHintText(h, lang))).size === hints.length;
    if (apart('zh-Hant') && apart('en')) return hints;
  }
  return null;
}

const ordinal = (n: number) => {
  const tens = n % 100;
  const suffix = tens >= 11 && tens <= 13 ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th');
  return `${n}${suffix}`;
};

/** A hint as the card shows it: 「經 斯馨祠」/"via Sixin Temple", 「第2次經過」/"2nd pass". */
export function visitHintText(h: VisitHint, lang: Lang): string {
  if (h.kind === 'pass') return tr(lang, `第${h.n}次經過`, `${ordinal(h.n)} pass`);
  return tr(lang, `經 ${shortName(h.name)}`, `via ${shortName(englishName(h.nameEn) || h.name)}`);
}
