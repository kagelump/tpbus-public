// features/stop/model: the stop screen's pure rules: which boarding side a stop frame shows, which the app root and the L3 kernel
// share (step 4.8), and the detent a stop rests at and the map left behind when it closes (step 6.1). Pure: no DOM, no clock.
import type { StopFrame } from '../../core/navigation';
import type { Camera } from '../../core/scene';
import type { Id, Place, StaticIndex } from '../../core/types';

/** The side with the most route visits: the one a stop opens on when nothing names a side. */
export function busiestLocation(index: Pick<StaticIndex, 'visitsByLocation'>, place: Pick<Place, 'locations'>): Id {
  return [...place.locations].sort((a, b) => (index.visitsByLocation[b.id]?.length ?? 0) - (index.visitsByLocation[a.id]?.length ?? 0))[0]!
    .id;
}

/**
 * The side a stop frame shows when mounted: the frame's own, else the side already selected when the same stop stays mounted, else the
 * busiest side.
 */
export function stopFrameSide(
  index: Pick<StaticIndex, 'visitsByLocation'>,
  place: Pick<Place, 'id' | 'locations'>,
  frameLocationId: Id | null,
  mounted: { placeId: Id | null; locationId: Id | null },
): Id {
  const same = mounted.placeId === place.id;
  return frameLocationId ?? (same && mounted.locationId ? mounted.locationId : busiestLocation(index, place));
}

/** Stop view rests at mid or full only (docs/stop-sheet-peek-design.md): a frame saved at peek comes back at mid. */
export const stopDetent = (d: StopFrame['detent']): StopFrame['detent'] => (d === 'peek' ? 'half' : d);

/** The plain map over a stop being closed: flat and north up, the stop in the middle, as close as the map was (16–17.5). */
export function flatOverStop(l: { lat: number; lon: number }, freeZoom: number | undefined): Camera {
  const zoom = Math.min(17.5, Math.max(16, freeZoom ?? 16.5));
  return { center: [l.lon, l.lat], zoom, pitch: 0, bearing: 0 };
}
