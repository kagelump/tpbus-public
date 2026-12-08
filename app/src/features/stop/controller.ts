// features/stop/controller: the open stop's session, headless (step 6.1, so the page and the L3 kernel hold it the same way): the
// mounted place, its selected boarding side and its arrivals session (features/stop/arrivals, a `stop` watch of services/arrivals).
// No DOM, no navigation: the stop screen (features/stop/screen's apply, open, side and close paths, and the kernel's headless stop
// screen) decides when a stop enters, changes side, is left and is released; this owns what those writes do to the session.
//
// Moved from main.ts (the `place` and `selLoc` bindings, the session lines of `applyStopFrame`, `selectLocation`, `closePlace`,
// `closePlaceNow` and `releaseStopState`, and the `stopArrivals` construction) with the bodies unchanged; the kernel's copy of the same
// lines (its `place`, `selLoc` and `releaseStop`) now calls it too.

import type { Id, Place } from '../../core/types';
import { StopArrivalsController, type StopArrivalsDeps } from './arrivals';
import { stopFrameSide } from './model';

/** The arrivals session's Deps, but for the mounted place, which the controller supplies. */
export type StopControllerDeps = Omit<StopArrivalsDeps, 'placeId'>;

export class StopController {
  private _place: Place | null = null;
  private _selLoc: Id | null = null;
  /** The open stop's arrivals session: its watch, last result and error, and the ↻ state. */
  readonly arrivals: StopArrivalsController;

  constructor(private readonly d: StopControllerDeps) {
    this.arrivals = new StopArrivalsController({ ...d, placeId: () => this._place?.id ?? null });
  }

  /** The mounted stop, or null (none, or one being closed: see `leave`). */
  get place(): Place | null {
    return this._place;
  }
  /** The selected boarding side; kept through `leave` (Back to the map ranks the zero-state sheet around it). */
  get selLoc(): Id | null {
    return this._selLoc;
  }

  /**
   * A stop frame mounts `p` (apply's session half): another stop's arrivals are dropped first, so Stop B is never painted with Stop A's
   * arrivals or source clock while B's first poll is in flight; the side is the frame's, else the side already selected when the same
   * stop stays mounted, else the busiest. Does not start the watch (`arrivals.start`).
   */
  enter(p: Place, frameLocationId: Id | null): { same: boolean; locationId: Id } {
    const same = this._place?.id === p.id;
    if (!same) this.arrivals.clear();
    const nextLoc = stopFrameSide(this.d.index(), p, frameLocationId, {
      placeId: this._place?.id ?? null,
      locationId: this._selLoc,
    });
    this._place = p;
    this._selLoc = nextLoc;
    return { same, locationId: nextLoc };
  }
  /** Another side of the open stop. False (nothing changed) with no stop open or the side already selected. */
  selectSide(id: Id): boolean {
    if (!this._place || id === this._selLoc) return false;
    this._selLoc = id;
    return true;
  }
  /** The stop is closing (its close movement runs): the watch stops and no stop is open; the side and the results stay until `release`. */
  leave(): void {
    this.arrivals.stop();
    this._place = null;
  }
  /** The stop's session is over: no watch, no stop, no side, no results. */
  release(): void {
    this.arrivals.stop();
    this._place = null;
    this._selLoc = null;
    this.arrivals.clear();
  }
}
