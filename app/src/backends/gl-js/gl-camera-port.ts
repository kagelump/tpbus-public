// The GL JS host's camera port (step 3.5b): the director's moves (presentation/camera-director.ts) as MapLibre calls, the same calls
// main.ts made directly before: `jumpTo` for an instant move, `easeTo` for an ease (even a 0 ms one), `easeId` for a chain, `stop`.
// Interactivity (step 3.5d) is MapAdapter's `setInteractive`, which switches MapLibre's gesture handlers and keeps the flag its gesture
// provenance reads (a route gesture, a user's `moveend`); the ride's gesture policy (step 3.5e) is MapAdapter's `setRideGestures`.
//
// Every move is tagged as the app's own. MapLibre hands a call's event data to every event the move fires, and GL's user-move checks
// read `originalEvent` there (MapAdapter's route gesture and moveend, main.ts's `userMovedMap` and locate cycle, view-hook's recorder):
// the port's event data never carries one, so an app move never reads as a gesture. The one exception is a move the intent marks as the
// person's own (`byUser`, the compass on a route), which carries `{ type: <source> }` as the compass always did. The port does not set
// MapAdapter's `applying` and does not call `appCamera.moved()`: neither did the direct calls, so a jump's `moveend` still reaches
// `onFreeMove`/`onStopMove` as the app's own move, as before.
import { angleDelta } from '../../core/heading';
import type { Camera } from '../../core/scene';
import type { CameraHostPort, CameraMove, CameraOutcome } from '../../presentation/camera-director';

/** The tag on a move's event data (and so on each of its events). */
export const CAMERA_MOVE_TAG = 'tpbusCameraMove';

type MoveEvent = { [CAMERA_MOVE_TAG]?: string; originalEvent?: unknown };
type Listener = (e: MoveEvent) => void;

/** The MapLibre calls the port makes. */
export interface GlCameraMap {
  jumpTo(options: Partial<Camera>, eventData?: object): unknown;
  easeTo(options: Partial<Camera> & { duration: number; easing?: (t: number) => number; easeId?: string }, eventData?: object): unknown;
  stop(): unknown;
  on(type: 'moveend', listener: Listener): unknown;
  off(type: 'moveend', listener: Listener): unknown;
  getCenter(): { lng: number; lat: number };
  getZoom(): number;
  getPitch(): number;
  getBearing(): number;
  /** MapLibre's limits, which it clamps a move to (outside `AppMap`'s members, so optional: without them nothing is clamped). */
  getMinZoom?(): number;
  getMaxZoom?(): number;
  getMinPitch?(): number;
  getMaxPitch?(): number;
}

const linear = (t: number) => t;
const clamp = (v: number, lo = -Infinity, hi = Infinity) => Math.min(hi, Math.max(lo, v));
/** How near the target counts as on it: the route camera's own sameness (features/route/camera.ts `sameCameraValue`) for the centre. */
const CENTER_EPS_DEG = 2e-4,
  ZOOM_EPS = 1e-3,
  ANGLE_EPS_DEG = 0.01;

/** Whether the camera stands on the move's target, an axis MapLibre clamps (zoom, pitch limits) compared at its limit. */
function reached(map: GlCameraMap, t: Partial<Camera>): boolean {
  if (t.center) {
    const c = map.getCenter();
    if (Math.abs(c.lng - t.center[0]) > CENTER_EPS_DEG || Math.abs(c.lat - t.center[1]) > CENTER_EPS_DEG) return false;
  }
  if (t.zoom !== undefined && Math.abs(map.getZoom() - clamp(t.zoom, map.getMinZoom?.(), map.getMaxZoom?.())) > ZOOM_EPS) return false;
  if (t.pitch !== undefined && Math.abs(map.getPitch() - clamp(t.pitch, map.getMinPitch?.(), map.getMaxPitch?.())) > ANGLE_EPS_DEG)
    return false;
  if (t.bearing !== undefined && Math.abs(angleDelta(t.bearing, map.getBearing())) > ANGLE_EPS_DEG) return false;
  return true;
}

export class GlCameraPort implements CameraHostPort {
  private seq = 0;

  /**
   * `adapter`: MapAdapter. Its `map` is read at each call (undefined before it is built: a move is then rejected); its `setInteractive`
   * and `setRideGestures` apply interactivity and the ride's gesture policy (pass-throughs until GlJsRenderer replaces this port, step
   * 3.6).
   */
  constructor(
    private readonly adapter: { readonly map?: GlCameraMap; setInteractive(on: boolean): void; setRideGestures(on: boolean): void },
  ) {}

  private map(): GlCameraMap | undefined {
    return this.adapter.map;
  }

  /**
   * The move's own end, and nothing else: its `moveend` (MapLibre fires it at the end, and when a gesture, `stop` or another move
   * interrupts it) is `completed` when the camera stands on the target, else `interrupted`. The links of a chain share one tag, since
   * MapLibre fires one `moveend` for the whole chain: each resolves with it. Supersession is the director's.
   */
  moveCamera(m: CameraMove): Promise<CameraOutcome> {
    const map = this.map();
    if (!map) return Promise.resolve('rejected');
    const tag = m.chain ? `chain:${m.chain}` : `move:${++this.seq}`;
    const eventData: MoveEvent = m.byUser ? { originalEvent: { type: m.source }, [CAMERA_MOVE_TAG]: tag } : { [CAMERA_MOVE_TAG]: tag };
    return new Promise<CameraOutcome>(resolve => {
      const end = (o: CameraOutcome) => {
        map.off('moveend', onEnd);
        resolve(o);
      };
      // Listening before the call: a jump, or a 0 ms ease, fires its moveend inside it.
      const onEnd: Listener = e => {
        if (e?.[CAMERA_MOVE_TAG] === tag) end(reached(map, m.target) ? 'completed' : 'interrupted');
      };
      map.on('moveend', onEnd);
      try {
        if (m.durationMs === null) map.jumpTo(m.target, eventData);
        else
          map.easeTo(
            {
              ...m.target,
              duration: m.durationMs,
              ...(m.easing === 'linear' ? { easing: linear } : {}),
              ...(m.chain ? { easeId: m.chain } : {}),
            },
            eventData,
          );
      } catch {
        end('rejected');
      }
    });
  }

  stopCamera(): void {
    this.map()?.stop();
  }

  setInteractive(on: boolean): void {
    this.adapter.setInteractive(on);
  }

  setRideGestures(on: boolean): void {
    this.adapter.setRideGestures(on);
  }
}
