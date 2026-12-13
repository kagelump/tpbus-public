// The cities' vehicle registries: `GetBusVehicleList.gz` in each city's container on the bus-data blob host (CORS-open), gzip bytes of
// PTX/TDX `BusVehicleList` XML, republished once a day (`UpdateInterval` 86400). One `<Vehicle>` per bus: `PlateNumb` (the GPS feed's
// `BusID`), `IsLowFloor`, `HasLiftOrRamp`, and a few fields the app does not read. Measured 2026-12-13: Taipei 4,077 buses (38 KB
// compressed, 2.2 MB of XML), New Taipei 2,946 (30 KB, 1.6 MB); every plate in that evening's GPS feeds was in its city's list, and every
// in-service bus's `IsLowFloor` matched its GPS `CarType`.
//
// Only `HasLiftOrRamp` is read (low-floor already comes with each GPS report). The app keeps just the plates whose bus has one: it shows
// that equipment, and never claims its absence.
import type { KvStore } from '../ports';
import { FETCH_TIMEOUT_MS, fetchGzText } from './gunzip';

export const VEHICLE_LIST_NAME = 'GetBusVehicleList.gz';

/** A tag's text inside one `<Vehicle>` block. */
const tag = (block: string, name: string): string | undefined => {
  const open = `<${name}>`,
    s = block.indexOf(open);
  if (s < 0) return undefined;
  const e = block.indexOf('<', s + open.length);
  return e < 0 ? undefined : block.slice(s + open.length, e).trim();
};

/** The plates (`PlateNumb`, as the GPS feed's `BusID`) whose bus has a wheelchair lift or ramp. Throws on a body that is not a BusVehicleList. */
export function parseLiftRampPlates(xml: string): string[] {
  if (!xml.includes('<BusVehicleList')) throw new Error('vehicle list: not a BusVehicleList');
  const out: string[] = [];
  const open = '<Vehicle>',
    close = '</Vehicle>';
  for (let at = 0; ;) {
    const s = xml.indexOf(open, at);
    if (s < 0) break;
    const e = xml.indexOf(close, s);
    if (e < 0) break;
    const v = xml.slice(s + open.length, e);
    at = e + close.length;
    const plate = tag(v, 'PlateNumb');
    if (plate && tag(v, 'HasLiftOrRamp') === '1') out.push(plate);
  }
  return out;
}

/** Downloads and parses one city's vehicle list from its blob container (`FEED_HOSTS[city]`). */
export async function fetchLiftRampPlates(host: string, signal?: AbortSignal, timeoutMs = FETCH_TIMEOUT_MS): Promise<string[]> {
  return parseLiftRampPlates(await fetchGzText(`${host}/${VEHICLE_LIST_NAME}`, signal, timeoutMs));
}

/** How long a downloaded list is used before it is fetched again (the cities republish it once a day, overnight). */
export const VEHICLE_LIST_TTL_MS = 20 * 3600_000;
interface CachedList {
  v: 1;
  at: number;
  plates: string[];
}

/** The oldest stored copy used when downloads fail (beyond it the list may describe a different fleet, so nothing is shown). */
export const VEHICLE_LIST_MAX_AGE_MS = 14 * 24 * 3600_000;

/**
 * A city's lift-or-ramp plates, at most one download a day: from the key/value store while the stored copy is under
 * `VEHICLE_LIST_TTL_MS` old, else downloaded and stored. A failed download falls back to a stored copy up to `VEHICLE_LIST_MAX_AGE_MS`
 * old, else null. A store that fails only costs the caching.
 */
export async function loadLiftRampPlates(o: {
  key: string;
  kv: Pick<KvStore, 'get' | 'put'>;
  now: number;
  download(): Promise<string[]>;
}): Promise<ReadonlySet<string> | null> {
  const stored = await o.kv.get<CachedList>(o.key).catch(() => undefined);
  const ok = stored && stored.v === 1 && Array.isArray(stored.plates) && o.now >= stored.at ? stored : null;
  if (ok && o.now - ok.at < VEHICLE_LIST_TTL_MS) return new Set(ok.plates);
  let plates: string[];
  try {
    plates = await o.download();
  } catch {
    return ok && o.now - ok.at < VEHICLE_LIST_MAX_AGE_MS ? new Set(ok.plates) : null;
  }
  await o.kv.put(o.key, { v: 1, at: o.now, plates } satisfies CachedList).catch(() => {});
  return new Set(plates);
}
