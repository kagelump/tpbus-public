// Loads the walking graph (tpbus-geodata walkpack, `osm.TPE-NWT.walk.bin`) and wraps it as the routed WalkProvider. Not wired yet:
// the journey planner calls it when it plans, and keeps straightWalks() until it resolves (or if it fails). About 4.7 MB to
// download (Brotli), 12 MB in memory as the file plus about 14 MB of search tables, built in ~0.25 s (Node).
import { WalkGraph } from '../core/walking/graph';
import { readWalkPack } from '../core/walking/pack';
import { routedWalks, type WalkProvider } from '../core/walking/provider';
import { fetchPlaceFile } from './places-fetch';

export const WALK_PACK = 'osm.TPE-NWT.walk.bin';

export async function loadWalkProvider(base: string, brotli: boolean): Promise<WalkProvider> {
  const bytes = await fetchPlaceFile(base, WALK_PACK, brotli);
  // readWalkPack makes typed-array views over the bytes, which must start on a 4-byte boundary of their own buffer
  const own = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength && bytes.buffer instanceof ArrayBuffer;
  const buf = own ? (bytes.buffer as ArrayBuffer) : bytes.slice().buffer;
  return routedWalks(new WalkGraph(readWalkPack(buf)));
}
