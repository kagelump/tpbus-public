// Launch view, until someone touches the app: centre on a cached or coarse fix and follow its refinement, then on the first good fix
// centre on you (inside the covered area). core/launch decides each step; this keeps the state and moves the camera through its deps.
// The zero-state sheet puts a starred side near you first; launch only centres the map, it never opens a stop by itself.
import { distM } from '../../core/geo';
import { launchStep, LAUNCH_RECENTER_M, LAUNCH_START, type LaunchFix, type LaunchState } from '../../core/launch';
import type { LatLon } from '../../core/nearby';

export interface LaunchDeps {
  /** A stop or a route is open: launch has nothing to centre. */
  busy(): boolean;
  /** Where the map is now. */
  view(): { lat: number; lon: number; zoom: number };
  inCoverage(at: LatLon): boolean;
  /** Ease the map onto `at`, top-down. */
  centre(at: LatLon): void;
  now(): number;
}

export class LaunchView {
  private live = true;
  /** `stop` was called: someone has used the app since it opened. */
  used = false;
  private state: LaunchState = LAUNCH_START;
  constructor(private readonly deps: LaunchDeps) {}
  /** Still waiting to centre: no touch, no link, no route or stop opened yet. */
  get pending() {
    return this.live;
  }
  /** Someone is already using the app (a touch, a link, a notification): never move the map for launch again. */
  stop() {
    this.used = true;
    this.live = false;
  }
  /** The map opens on the view you left: a provisional fix near it does not move the map. */
  startFrom(centred: LatLon) {
    this.state = { centred, deadline: null };
  }
  fix(f: LaunchFix) {
    if (!this.live) return;
    if (this.deps.busy()) {
      this.live = false;
      return;
    }
    const step = launchStep(this.state, f, this.deps.now()),
      here = { lat: f.lat, lon: f.lon };
    if (step.kind === 'wait') return;
    if (step.kind === 'preview') {
      this.state = step.state;
      this.centre(here);
      return;
    }
    this.live = false;
    if (step.kind === 'expire') return;
    this.centre(here);
  }
  private centre(here: LatLon) {
    const v = this.deps.view(); // already showing where you are (the view you left): leave it as you left it
    if (distM(v.lat, v.lon, here.lat, here.lon) < LAUNCH_RECENTER_M && v.zoom >= 14) return;
    if (this.deps.inCoverage(here)) this.deps.centre(here);
  }
}
