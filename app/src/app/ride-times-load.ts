// Loads the journey planner's measured ride times (scripts/build-ride-times.ts from observed GPS: public/geo/ride-times.json, and
// ride-times-ntpc.json in the private build) for features/plan: its own small chunk, fetched with the first plan. Null when no file can
// be read (the planner keeps its estimates).
import { mergeRideTimes, parseRideTimes, type RideTimes } from '../core/planner/ride-times';
import { liveGeoFetch } from '../platform/assets';

/** One file per city: Taipei's, and New Taipei's where the build has it (the private repo's data). */
const FILES = ['/geo/ride-times.json', '/geo/ride-times-ntpc.json'];

async function one(path: string): Promise<RideTimes | null> {
  try {
    const r = await liveGeoFetch(path, { timeoutMs: 20_000 });
    return r.ok ? parseRideTimes(JSON.parse(await r.text())) : null;
  } catch {
    return null;
  }
}

export async function loadRideTimes(): Promise<RideTimes | null> {
  return mergeRideTimes(await Promise.all(FILES.map(one)));
}
