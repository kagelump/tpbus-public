// Loads the journey planner's measured ride times (public/geo/ride-times.json, scripts/build-ride-times.ts from observed GPS) for
// features/plan: its own small chunk, fetched with the first plan. Null when the file cannot be read (the planner keeps its estimates).
import { parseRideTimes, type RideTimes } from '../core/planner/ride-times';
import { liveGeoFetch } from '../platform/assets';

export async function loadRideTimes(): Promise<RideTimes | null> {
  try {
    const r = await liveGeoFetch('/geo/ride-times.json', { timeoutMs: 20_000 });
    return r.ok ? parseRideTimes(JSON.parse(await r.text())) : null;
  } catch {
    return null;
  }
}
