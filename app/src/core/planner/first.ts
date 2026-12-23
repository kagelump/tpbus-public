// The first ride of the morning, for a trip planned at night. The planner only waits so long for a bus (timing.ts MAX_FIRST_BUS_WAIT_S),
// so between the last buses and the first ones it finds nothing, or strings the few night coaches into a tour of the island that gets
// there after the first train would. This plans the same trip again later and later until it knows the way that arrives soonest. Pure.
import type { TransitNetwork } from './network';
import { plan, type Itinerary, type Plan, type PlannerWalks, type PlanRequest, type RideLeg } from './router';
import { headwayWait, MAX_FIRST_BUS_WAIT_S, taipeiLocal, type WaitProvider } from './timing';

/** Trips leaving between these (22:00 and 07:00) are looked at again: by day, finding nothing means there is no way, not no bus yet. */
const FROM_MIN = 22 * 60;
const UNTIL_MIN = 7 * 60;
/** A way that takes no longer than this is a way to go now, however little runs. */
const LONG_TRIP_MS = 2 * 3600_000;
/** And waiting has to get there this much sooner than it: about as soon, the rider may as well see the way that leaves now. */
const SOONER_MS = 10 * 60_000;
/** Steps no longer than the wait for a first bus: none is stepped over. */
const STEP_MS = MAX_FIRST_BUS_WAIT_S * 1000;
/** Time in hand at the first stop when the trip is planned for its first bus. */
const IN_HAND_MS = 10 * 60_000;

export interface FirstRide {
  /** When to leave for it (epoch ms, a whole minute). */
  leaveAt: number;
  itinerary: Itinerary;
  ride: RideLeg;
}

const soonest = (p: Plan) => Math.min(...p.itineraries.map(it => it.arriveAt));

/** Whether a night plan has no way, or only ones over LONG_TRIP_MS, so that waiting for the morning may be better. */
export function mayWait(p: Plan, departAt: number): boolean {
  return plansAtNight(departAt) && (!p.empty || p.empty === 'noRoute') && soonest(p) - departAt > LONG_TRIP_MS;
}

/** Whether to wait for `first`: `p` has no way, or only ones that arrive well after it. */
export const beats = (first: FirstRide, p: Plan) => first.itinerary.arriveAt + SOONER_MS <= soonest(p);

/** Whether a trip leaving at `at` may find only what runs at night. */
function plansAtNight(at: number): boolean {
  const { minute } = taipeiLocal(at);
  return minute >= FROM_MIN || minute < UNTIL_MIN;
}

/** The first ride is one that is published: a guess is no first departure. */
const published =
  (wait: WaitProvider): WaitProvider =>
  (pattern, pos, readyAt, ctx) => {
    const w = wait(pattern, pos, readyAt, ctx);
    return w?.guess && !ctx?.rides ? null : w;
  };

const firstRide = (it: Itinerary) => it.legs.find((l): l is RideLeg => l.kind !== 'walk');

/**
 * For a night trip whose `now` plan has no way, or only ones over LONG_TRIP_MS: the later departure that arrives soonest, when that is
 * well before the best way now does. Null: go by `now`. `on` gives the network timed for a moment (and lets the page breathe); `top` is
 * the option of a plan the rider will be shown first, so that the ride named is the one they find when they plan for `leaveAt`. `by`: the
 * waits, less the buses the live feed says have stopped for the night (live.ts tonightWait).
 */
export async function firstMorningRide(
  now: Plan,
  req: PlanRequest,
  on: (at: number) => Promise<{ net: TransitNetwork; walks?: PlannerWalks }>,
  top: (p: Plan) => Itinerary | undefined = p => p.itineraries.find(firstRide),
  by: WaitProvider = headwayWait,
): Promise<FirstRide | null> {
  if (!mayWait(now, req.departAt)) return null;
  const wait = published(by);
  const nowAt = soonest(now) - SOONER_MS;
  let best: { at: number; itinerary: Itinerary; ride: RideLeg } | null = null;
  for (let at = req.departAt + STEP_MS; at < (best?.itinerary.arriveAt ?? nowAt) && plansAtNight(at); at += STEP_MS) {
    const { net, walks } = await on(at);
    for (const itinerary of plan(net, { ...req, departAt: at }, { wait, walks, soonest: true }).itineraries) {
      const ride = firstRide(itinerary);
      if (ride && itinerary.arriveAt <= (best?.itinerary.arriveAt ?? nowAt)) best = { at, itinerary, ride };
    }
  }
  if (!best) return null;
  const { at, itinerary, ride } = best;
  const waitMs = ride.departAt - ride.readyAt;
  // Never before `at`: earlier, a later ride of the trip may be further off than the planner waits. On a round five minutes, if the wait
  // leaves room for it.
  const round = Math.ceil(at / 300_000) * 300_000;
  const from = round - at <= waitMs / 2 ? round : Math.ceil(at / 60_000) * 60_000;
  const leaveAt = Math.max(from, Math.floor((at + waitMs - IN_HAND_MS) / 300_000) * 300_000);
  const { net, walks } = await on(leaveAt);
  const shown = top(plan(net, { ...req, departAt: leaveAt }, { wait, walks }));
  const first = shown && firstRide(shown);
  return first ? { leaveAt, itinerary: shown, ride: first } : { leaveAt, itinerary, ride };
}
