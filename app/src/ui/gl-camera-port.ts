// The GL JS host's camera port (step 3.5b): the director's moves (presentation/camera-director.ts) as MapLibre calls, the same calls
// main.ts made directly before: `jumpTo` for an instant move, `easeTo` for an ease (even a 0 ms one), `easeId` for a chain, `stop`.
//
// Every move is tagged as the app's own. MapLibre hands a call's event data to every event the move fires, and GL's user-move checks
// read `originalEvent` there (MapAdapter's route gesture and moveend, main.ts's `userMovedMap` and locate cycle, view-hook's recorder):
// the port's event data never carries one, so an app move never reads as a gesture. The one exception is a move the intent marks as the
// person's own (`byUser`, the compass on a route), which carries `{ type: <source> }` as the compass always did. The port does not set
// MapAdapter's `applying` and does not call `appCamera.moved()`: neither did the direct calls, so a jump's `moveend` still reaches
// `onFreeMove`/`onStopMove` as the app's own move, as before.
import type { Camera } from '../core/scene';
import type { CameraHostPort, CameraMove, CameraOutcome } from '../presentation/camera-director';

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
}

const linear = (t: number) => t;

/** Whether the camera stands on the move's target (within float noise; bearings compared round the circle). */
function reached(map: GlCameraMap, t: Partial<Camera>): boolean {
  if (t.center) {
    const c = map.getCenter();
    if (Math.abs(c.lng - t.center[0]) > 1e-7 || Math.abs(c.lat - t.center[1]) > 1e-7) return false;
  }
  if (t.zoom !== undefined && Math.abs(map.getZoom() - t.zoom) > 1e-6) return false;
  if (t.pitch !== undefined && Math.abs(map.getPitch() - t.pitch) > 1e-6) return false;
  if (t.bearing !== undefined && Math.abs(((((map.getBearing() - t.bearing) % 360) + 540) % 360) - 180) > 1e-6) return false;
  return true;
}

export class GlCameraPort implements CameraHostPort {
  private seq = 0;
  /** The move whose `moveend` has not come yet. */
  private pending: { done: boolean; end: (o: CameraOutcome) => void } | null = null;

  /** `map`: the adapter's MapLibre map, or undefined before it is built (a move is then rejected). */
  constructor(private readonly map: () => GlCameraMap | undefined) {}

  /**
   * The outcome, as well as GL can tell: the move's own `moveend` (MapLibre fires it at the end, and when the move is interrupted by a
   * gesture, `stop` or another move) is `completed` when the camera stands on the target, else `interrupted` (a zoom MapLibre clamped
   * reads as interrupted too). A move a chained ease carries on, whose `moveend` never comes, is `superseded`.
   */
  moveCamera(m: CameraMove): Promise<CameraOutcome> {
    const map = this.map();
    if (!map) return Promise.resolve('rejected');
    const id = `app-${++this.seq}`;
    const eventData: MoveEvent = m.byUser ? { originalEvent: { type: m.source }, [CAMERA_MOVE_TAG]: id } : { [CAMERA_MOVE_TAG]: id };
    const before = this.pending;
    return new Promise<CameraOutcome>(resolve => {
      const entry = {
        done: false,
        end: (o: CameraOutcome) => {
          if (entry.done) return;
          entry.done = true;
          map.off('moveend', onEnd);
          if (this.pending === entry) this.pending = null;
          resolve(o);
        },
      };
      // Listening before the call: a jump, or a 0 ms ease, fires its moveend inside it.
      const onEnd: Listener = e => {
        if (e?.[CAMERA_MOVE_TAG] === id) entry.end(reached(map, m.target) ? 'completed' : 'interrupted');
      };
      this.pending = entry;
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
        entry.end('rejected');
      }
      // The move before this one either ended inside the call (its moveend came first) or is carried on by it (a chain): its moveend
      // will not come.
      before?.end('superseded');
    });
  }

  stopCamera(): void {
    this.map()?.stop();
  }
}
