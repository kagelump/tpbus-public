// The journey's candidate routes (D9; app/docs/architecture/active-journey.md, "Candidate watches"), the smallest source step 5.4's
// scenario needs: every route and direction that stops at the boarding stop and later at the get-off stop, keyed by their displayed
// occurrences (as the bell and the reminder key them). Ranking by catchability (arrivals, the fleet, the rider's distance) is separate
// work: the order is the index's, and nothing is known about the next buses yet.
import type { CandidateWatch } from './journey-controller';
import type { Lang } from './i18n';
import { buildRouteDetail } from './route-detail';
import type { Id, StaticIndex } from './types';

/** The routes from stop location `from` to stop location `to`, each with the first visit of `from` and the next visit of `to` after it. */
export function journeyCandidates(index: StaticIndex, from: Id, to: Id, lang: Lang): CandidateWatch[] {
  const seen = new Set<string>();
  const list: CandidateWatch[] = [];
  for (const visit of index.visitsByLocation[from] ?? []) {
    const key = `${visit.routeId}:${visit.direction}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const detail = buildRouteDetail(index, visit.routeId, lang);
    const stops = detail?.directions[visit.direction].stops ?? [];
    const boarding = stops.findIndex(s => s.locationId === from);
    const alighting = boarding < 0 ? -1 : stops.findIndex((s, i) => i > boarding && s.locationId === to);
    if (alighting < 0) continue;
    list.push({
      key: { routeId: visit.routeId, direction: visit.direction, boarding, alighting },
      rank: list.length,
      catchability: 'unknown',
      nextVehicles: [],
    });
  }
  return list;
}
