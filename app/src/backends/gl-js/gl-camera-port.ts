// The GL JS host's camera port (step 3.5b): the director's moves (presentation/camera-director.ts) as MapLibre calls, through the map's
// driver (backends/gl-js/gl-map-driver.ts, step 3.6a), which makes the calls main.ts made directly before: `jumpTo` for an instant move,
// `easeTo` for an ease (even a 0 ms one), `easeId` for a chain, `stop`, every move tagged as the app's own but for one the intent marks
// as the person's (`byUser`, the compass on a route). Interactivity (step 3.5d) and the ride's gesture policy (step 3.5e) are
// MapAdapter's `setInteractive` and `setRideGestures`, which hand them to the driver too.
//
// The port does not set MapAdapter's `applying` and does not call `appCamera.moved()`: neither did the direct calls, so a jump's
// `moveend` still reaches `onFreeMove`/`onStopMove` as the app's own move, as before. GlJsRenderer replaces this port (steps 3.6c, 3.7).
import type { CameraHostPort, CameraMove, CameraOutcome } from '../../presentation/camera-director';
import type { MapLibreDriver } from './gl-map-driver';

export class GlCameraPort implements CameraHostPort {
  /**
   * `adapter`: MapAdapter. Its `driver` is read at each call (undefined before the map is built: a move is then rejected); its
   * `setInteractive` and `setRideGestures` apply interactivity and the ride's gesture policy.
   */
  constructor(
    private readonly adapter: {
      readonly driver?: Pick<MapLibreDriver, 'move' | 'stopCamera'>;
      setInteractive(on: boolean): void;
      setRideGestures(on: boolean): void;
    },
  ) {}

  /** The move's own end (`MapLibreDriver.move`); supersession is the director's. */
  moveCamera(m: CameraMove): Promise<CameraOutcome> {
    return this.adapter.driver?.move(m) ?? Promise.resolve('rejected');
  }

  stopCamera(): void {
    this.adapter.driver?.stopCamera();
  }

  setInteractive(on: boolean): void {
    this.adapter.setInteractive(on);
  }

  setRideGestures(on: boolean): void {
    this.adapter.setRideGestures(on);
  }
}
