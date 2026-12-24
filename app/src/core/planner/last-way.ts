// Whether a plan is the night's last way there, and until when: "Last way there tonight. Leave by 23:55." Found by planning again for a little
// later, so it takes in every change on the way.
import { LAST_NEAR_MS } from './rail';
import type { Itinerary, Plan } from './router';

/** How much later the trip is planned again. Nothing is said when there is still a way after the longest. */
export const LATER_MS = [5, 10, 20, 30].map(min => min * 60_000);

const walkOnly = (it: Pick<Itinerary, 'legs'>) => it.legs.every(l => l.kind === 'walk');

/** Whether one of the trip's rides is near the end of its service. */
export const nearEnd = (it: Pick<Itinerary, 'legs'>): boolean =>
  it.legs.some(l =>
    l.kind === 'bus'
      ? !!l.last || l.lastBusAt !== undefined
      : l.kind === 'rail' && l.lastTrainAt !== undefined && l.lastTrainAt - l.readyAt <= LAST_NEAR_MS,
  );

/** Whether a plan could be the last: every way there is near its end. One on foot is there all night. */
export const mayBeLast = (its: readonly Itinerary[]): boolean => its.length > 0 && its.every(it => !walkOnly(it) && nearEnd(it));

/** A way there that a rider can count on: not one whose bus they may miss. */
const good = (p: Plan) => p.itineraries.some(it => !it.legs.some(l => l.kind === 'bus' && l.tight));

/**
 * The latest start found that still gets there (epoch ms), `departAt` itself when there is none a few minutes later; null when there is
 * one after the longest of `LATER_MS`, or when `on` gave up (null). `on` plans the trip for a later start.
 */
export async function lastStart(departAt: number, on: (at: number) => Promise<Plan | null>): Promise<number | null> {
  let latest = departAt;
  for (const ms of LATER_MS) {
    const p = await on(departAt + ms);
    if (!p) return null;
    if (!good(p)) return latest;
    latest = departAt + ms;
  }
  return null;
}
