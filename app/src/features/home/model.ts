// features/home/model: the zero-state sheet's pure decisions that moved out of main.ts with it (step 6.2). The sheet's ranking, origin
// and map marks are core/zero-state.ts; this holds what its controller and chrome decide from the screen state.

import type { Id } from '../../core/types';

/** What the free map's lane highlight is decided from (bootstrap.ts's syncCardLanes reads). */
export interface CardLanesInput {
  /** The map screen is mounted (`router.mounted === 'map'`). */
  mapMounted: boolean;
  /** A stop is open (the stop session's `place`). */
  stopOpen: boolean;
  /** The stop sheet is leaving for the free map. */
  leaving: boolean;
  /** The zero-state sheet is shown. */
  shown: boolean;
  /** A search's results or its full panel are up: they mark their own stops on the map. */
  searching: boolean;
  /** The carousel card in view's side. */
  cardInView: Id | null;
  /** An MRT station's card is open: the station is the one selected thing on the map. */
  stationOpen?: boolean;
}

/** The side whose lanes the free map draws: the card in view, only on the plain map (no stop, route or search, not while a stop closes). */
export function cardLanesSide(s: CardLanesInput): Id | null {
  return s.mapMounted && !s.stopOpen && !s.leaving && s.shown && !s.searching && !s.stationOpen ? s.cardInView : null;
}

/** How far the FABs have faded on a sheet `h` px tall at progress `p` (1 peek, 0 mid, −1 full): none up to mid, gone 60% of the way to full. */
export function homeFabFade(h: number, p: number): number {
  return h ? Math.min(1, Math.max(0, -p * 2 - 0.2)) : 0;
}
