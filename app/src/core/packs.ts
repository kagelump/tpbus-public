// Static data packs (Phase 4 step 4.4a; decisions D4, D5, D10 in docs/architecture/README.md; renderer contract §19.3): the stop data
// as regional, versioned packs. A pack is one region's static index with a version; the page's catalog is built from the packs loaded.
// This module holds the pure parts: the regions, a pack's identity and record, when its daily check is due (R4), and whether a
// downloaded pack may be staged (R7). services/static-packs.ts owns the packs and their records; the data worker runs it.
import type { StaticIndex } from './types';

/** A region of static data (D10). Not a source: a region's pack can hold several sources' stops and routes. */
export type RegionId = string;

export interface RegionDef {
  id: RegionId;
  /** The sources whose static data this region's pack holds. */
  sources: readonly string[];
}
/**
 * The regions. One today: the Taipei metropolitan area (Taipei and New Taipei), which is also the default region and the baked baseline
 * (the bundled seed). A region is data: another one is a row here, its own baseline (optional) and its published pack.
 */
export const REGIONS: readonly RegionDef[] = [{ id: 'taipei', sources: ['tpe', 'ntpc'] }];
export const DEFAULT_REGION: RegionId = 'taipei';

/** A loaded pack's identity: what the catalog was built from, and what a renderer's local dataset must match (#270). */
export interface PackRef {
  region: RegionId;
  /** A published pack's content hash; a pack built on the device (the live-feed refresh) or the bundled seed: `local-<builtAt>`. */
  version: string;
  /** Orders versions (they are hashes and cannot be ordered, R2). ISO time. */
  builtAt: string;
}
export const localVersion = (builtAt: number): string => `local-${builtAt}`;
export const packRef = (region: RegionId, index: StaticIndex, version = localVersion(index.builtAt)): PackRef => ({
  region,
  version,
  builtAt: new Date(index.builtAt).toISOString(),
});

/** What a pack check ended with (R6). `unreachable` (offline, DNS, timeout) did not reach the publisher and does not use the window. */
export type PackOutcome = 'unchanged' | 'activated' | 'failed' | 'rejected' | 'unreachable';

/** A region's record, persisted next to its pack (R6). */
export interface PackRecord {
  activeVersion: string;
  activeBuiltAt: number;
  previousVersion: string | null;
  previousBuiltAt?: number;
  /** Written before a check's first request goes out, so a crash or a kill during it still counts (R4). */
  lastAttemptAt: number | null;
  lastOutcome: PackOutcome | null;
  reason?: string;
  lastSuccessAt: number | null;
  /** The publisher's validator for the manifest (an ETag), for a conditional check. */
  etag?: string;
  /** The app version that last loaded this record: a different one may bring a newer baked baseline (R8). */
  appVersion?: string;
}

/** At most one check per rolling 24 h (D5, R4). */
export const PACK_CHECK_MS = 24 * 3600_000;
/** A check that could not reach the publisher is tried again no sooner than this (R4, Q3). */
export const PACK_UNREACHABLE_RETRY_MS = 3600_000;

/**
 * Milliseconds until a region's next check is due (0 = due now). Never checked: due. A `lastAttemptAt` in the future (the clock went
 * back) counts as expired. After an unreachable attempt: an hour; after any other: 24 h.
 */
export function packCheckIn(record: Pick<PackRecord, 'lastAttemptAt' | 'lastOutcome'> | undefined, now: number): number {
  const at = record?.lastAttemptAt;
  if (at == null || at > now) return 0;
  const wait = record!.lastOutcome === 'unreachable' ? PACK_UNREACHABLE_RETRY_MS : PACK_CHECK_MS;
  return Math.max(0, at + wait - now);
}

/** What a publisher offers: one entry per region, the newest pack. Small; a check fetches it first (R2). */
export interface PackManifest {
  format: 1;
  packs: readonly PackManifestEntry[];
}
export interface PackManifestEntry {
  region: RegionId;
  /** The sha256 (hex) of the pack file's bytes. */
  version: string;
  builtAt: string;
  /** The pack file, relative to the manifest. */
  path: string;
}
/** A pack file: one region's index, as `scripts/build-packs.mjs` writes it (gzip JSON). */
export interface PackFile {
  format: 1;
  region: RegionId;
  index: StaticIndex;
}

/**
 * Why a downloaded pack may not be staged (R7), or null when it may: its bytes must hash to the version offered, it must be a pack of
 * that region in the index format, every location's id must be its key, and New Taipei's ids must keep their `ntpc:` prefix. Whether it
 * is close enough to the active one (counts, sources) is the caller's (data/cache's `refreshOutcome`, the same as the index refresh).
 */
export function packProblem(entry: PackManifestEntry, file: unknown, sha256: string): string | null {
  if (sha256 !== entry.version) return `hash ${sha256.slice(0, 12)} is not the version offered (${entry.version.slice(0, 12)})`;
  const f = file as Partial<PackFile> | null;
  if (!f || f.format !== 1 || f.region !== entry.region) return 'not a pack of this region';
  const index = f.index as Partial<StaticIndex> | undefined;
  if (!index || index.version !== 1 || typeof index.builtAt !== 'number' || !index.locations || !index.routes || !index.sequences)
    return 'not a static index';
  for (const [id, loc] of Object.entries(index.locations)) if (loc?.id !== id) return `location ${id} has another id`;
  for (const [id, route] of Object.entries(index.routes)) if (route?.id !== id) return `route ${id} has another id`;
  if ((index.sources ?? []).includes('ntpc')) {
    const ntpcRoute = Object.values(index.routes).some(r => r.id.startsWith('ntpc:'));
    if (!ntpcRoute) return 'New Taipei ids lost their ntpc: prefix';
  }
  return null;
}
