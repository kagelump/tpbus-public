// Generation-scoped fleet path synchronization, immutable IDs, pinning awareness and missing-path resync (Contract §7).
import type { FleetState, MotionPath, PathRef, RoadShapeKey, VehicleTrack } from './index';

export interface PathGeometrySource {
  readonly points: readonly (readonly [number, number])[];
  readonly cumulativeMetres: readonly number[];
  /** The road shape the points are (MotionPath.shape). */
  readonly shape?: RoadShapeKey;
}

/** Default bound on retained shapes (the native path cache holds 160; the sender keeps a little more, pinning active ones). */
export const DEFAULT_MAX_RETAINED_SHAPES = 256;

interface ShapeEntry {
  key: string;
  geometry: PathGeometrySource;
  /** Monotonic use stamp for LRU eviction. */
  used: number;
}

/**
 * The sender side of Contract §7 path synchronisation.
 *
 * - Identity: a path is identified by a stable shape key chosen by the caller (route pattern plus shape version). Every track on the
 *   same shape shares one immutable PathRef in a generation, however many times it is pushed; a changed shape must use a new key.
 * - Authority: shape geometry is kept independently of any renderer generation. A new generation re-mints refs for the same shapes
 *   (`remint`) and replays every required path atomically (`prepareFullReplay`).
 * - Delivery: per generation, which IDs the renderer has been sent. `markMissing` forgets IDs the renderer reports evicted.
 * - Retention: at most `maxShapes` shapes are kept; the least recently used shape not referenced by the latest tracks is dropped.
 */
export class FleetPathSync {
  private generation: number;
  private readonly maxShapes: number;
  private clock = 0;
  private counter = 0;
  /** Authoritative geometry by shape key (survives generations). */
  private shapes = new Map<string, ShapeEntry>();
  /** Current generation: shape key → minted path. */
  private byKey = new Map<string, MotionPath>();
  /** Current generation: path ID → shape key. */
  private keyOfId = new Map<string, string>();
  /** Earlier generations' `generation:id` → shape key, so tracks holding an old ref can be re-minted. */
  private oldKeyOfId = new Map<string, string>();
  private delivered = new Set<string>();
  /** Shape keys referenced by the most recently prepared tracks (never evicted). */
  private pinnedKeys = new Set<string>();

  constructor(generation: number, opts: { maxShapes?: number } = {}) {
    this.generation = generation;
    this.maxShapes = Math.max(1, opts.maxShapes ?? DEFAULT_MAX_RETAINED_SHAPES);
  }

  get currentGeneration(): number {
    return this.generation;
  }

  /** Number of shapes retained (bounded by `maxShapes`, plus pinned overflow). */
  get retainedShapeCount(): number {
    return this.shapes.size;
  }

  /** Number of path IDs minted in the current generation. */
  get mintedPathCount(): number {
    return this.byKey.size;
  }

  /** Reset delivery knowledge for a recreated renderer instance; shape geometry is kept so refs can be re-minted. */
  resetForGeneration(generation: number): void {
    for (const [id, key] of this.keyOfId) this.oldKeyOfId.set(`${this.generation}:${id}`, key);
    this.generation = generation;
    this.counter = 0;
    this.byKey.clear();
    this.keyOfId.clear();
    this.delivered.clear();
  }

  /**
   * The immutable PathRef for a shape in the current generation, minting one on first use. `geometry` may be a factory so callers
   * need not rebuild coordinate arrays for a shape already known. A key always maps to the geometry it was first given.
   */
  refFor(shapeKey: string, geometry: PathGeometrySource | (() => PathGeometrySource)): PathRef {
    let shape = this.shapes.get(shapeKey);
    if (!shape) {
      shape = { key: shapeKey, geometry: typeof geometry === 'function' ? geometry() : geometry, used: 0 };
      this.shapes.set(shapeKey, shape);
    }
    shape.used = ++this.clock;
    let path = this.byKey.get(shapeKey);
    if (!path) {
      const id = `${shapeKey}~${this.generation}.${this.counter++}`;
      const g = shape.geometry;
      path = {
        ref: { generation: this.generation, id },
        points: g.points,
        cumulativeMetres: g.cumulativeMetres,
        ...(g.shape ? { shape: g.shape } : {}),
      };
      this.byKey.set(shapeKey, path);
      this.keyOfId.set(id, shapeKey);
    }
    return path.ref;
  }

  /** Re-point tracks holding refs from an earlier generation at this generation's refs for the same shapes. Unknown shapes are kept as is. */
  remint(tracks: readonly VehicleTrack[]): VehicleTrack[] {
    return tracks.map(track => {
      if (!('pathRef' in track) || track.pathRef.generation === this.generation) return track;
      const key = this.oldKeyOfId.get(`${track.pathRef.generation}:${track.pathRef.id}`);
      const shape = key ? this.shapes.get(key) : undefined;
      if (!key || !shape) return track;
      return { ...track, pathRef: this.refFor(key, shape.geometry) };
    });
  }

  /** This generation's paths on the given road shapes (MotionPath.shape key), for a renderer that could not resolve those shapes. */
  refsOnRoadShapes(keys: readonly string[]): PathRef[] {
    const want = new Set(keys);
    return [...this.byKey.values()].flatMap(p => (p.shape && want.has(p.shape.key) ? [p.ref] : []));
  }

  /** Mark paths reported missing (e.g. after eviction or renderer recreation) so the next payload resends them. */
  markMissing(missing: readonly PathRef[]): void {
    for (const ref of missing) {
      if (ref.generation === this.generation) this.delivered.delete(ref.id);
    }
  }

  /**
   * A FleetState with every undelivered path `tracks` (and `extraRequired`) reference, marking them delivered. The tracks' shapes
   * become the pinned set: never evicted while they are current.
   */
  prepare(tracks: readonly VehicleTrack[], extraRequired: readonly PathRef[] = []): FleetState {
    const needed: MotionPath[] = [];
    const seen = new Set<string>();
    const pinned = new Set<string>();
    const include = (ref: PathRef) => {
      if (ref.generation !== this.generation || seen.has(ref.id)) return;
      const key = this.keyOfId.get(ref.id);
      const path = key ? this.byKey.get(key) : undefined;
      if (!path) return;
      seen.add(ref.id);
      if (!this.delivered.has(ref.id)) needed.push(path);
    };
    for (const ref of extraRequired) include(ref);
    for (const track of tracks) {
      if (!('pathRef' in track)) continue;
      const key = this.keyOfId.get(track.pathRef.id);
      const shape = key ? this.shapes.get(key) : undefined;
      if (key && shape) {
        pinned.add(key);
        shape.used = ++this.clock;
      }
      include(track.pathRef);
    }
    this.pinnedKeys = pinned;
    for (const p of needed) this.delivered.add(p.ref.id);
    this.evict();
    return needed.length ? { paths: needed, tracks } : { tracks };
  }

  /** A full replay: every path the tracks reference, whatever was delivered before (resume or a new generation). */
  prepareFullReplay(tracks: readonly VehicleTrack[]): FleetState {
    this.delivered.clear();
    return this.prepare(tracks);
  }

  /** Drop least recently used unpinned shapes beyond the bound (run after each prepare, once the pinned set is known). */
  private evict(): void {
    if (this.shapes.size <= this.maxShapes) return;
    const order = [...this.shapes.values()].filter(s => !this.pinnedKeys.has(s.key)).sort((a, b) => a.used - b.used);
    for (const shape of order) {
      if (this.shapes.size <= this.maxShapes) break;
      this.shapes.delete(shape.key);
      const path = this.byKey.get(shape.key);
      if (path) {
        this.byKey.delete(shape.key);
        this.keyOfId.delete(path.ref.id);
        this.delivered.delete(path.ref.id);
      }
      for (const [oldId, key] of this.oldKeyOfId) if (key === shape.key) this.oldKeyOfId.delete(oldId);
    }
  }
}
