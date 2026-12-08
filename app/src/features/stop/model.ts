// features/stop/model: the stop screen's pure rules that the app root and the L3 kernel share (step 4.8): which boarding side a stop
// frame shows. Pure: no DOM, no clock. The rest of the stop screen (cards, tabs, the sheet) stays in main.ts until step 6.1.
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
