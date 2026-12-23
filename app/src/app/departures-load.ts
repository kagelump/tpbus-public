// The day's published departures for the journey planner (core/planner/departures.ts), from the feeds the route sheet's timetable reads,
// in throwaway workers so a phone does not stop to parse them. Null when neither city's could be read; one city's alone still counts.
import type { CityDays } from '../core/planner/departures';
import { taipeiServiceDay, type CityDay } from '../core/timetable';
import type { City } from '../core/types';
import { FEED_HOSTS } from '../data/transit-feeds';
import type { DeparturesRequest } from './departures-worker';

async function read(req: DeparturesRequest): Promise<CityDay | null> {
  const worker = new Worker(new URL('./departures-worker.ts', import.meta.url), { type: 'module' });
  try {
    const msg = await new Promise<{ city?: CityDay; error?: string }>((res, rej) => {
      worker.onmessage = e => res(e.data);
      worker.onerror = e => rej(new Error(e.message));
      worker.postMessage(req);
    });
    if (!msg.city) throw new Error(msg.error ?? 'no departures');
    return msg.city;
  } catch (err) {
    console.warn('[tpbus] published departures not used for planning', req.base, err);
    return null;
  } finally {
    worker.terminate();
  }
}

/** The day's departures of the cities not in `have`. `hosts` as features/route/timetable takes them: null where timetables are off, undefined for the live feeds. */
export async function load(
  { at, have }: { at: number; have: CityDays },
  hosts?: Readonly<Record<'tpe' | 'ntpc', string>> | null,
): Promise<CityDays | null> {
  if (hosts === null) return null;
  const from: Readonly<Record<string, string>> = hosts ?? FEED_HOSTS;
  const day = taipeiServiceDay(at);
  const of = (c: City) => read({ base: new URL(from[c]!, location.href).href, day, operatorPlan: c === 'tpe' });
  const [tpe, ntpc] = await Promise.all([have.tpe ? null : of('tpe'), have.ntpc ? null : of('ntpc')]);
  return tpe || ntpc ? { ...(tpe ? { tpe } : {}), ...(ntpc ? { ntpc } : {}) } : null;
}
