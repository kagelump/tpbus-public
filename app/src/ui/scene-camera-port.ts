// The camera port the director talks to (step 3.5c): the map host's own port (backends/gl-js/gl-camera-port.ts on gl-legacy, RendererMapHost on native and gl)
// for a move of the map's camera, and SceneController for a scene move (presentation/camera-director's `SceneMove`: the open place's
// camera). SceneController is the animator of the place's camera on both hosts, as it was: its per-frame tween on GL JS, one
// `animateCamera` command on native, either way keeping `ctl.stop`/`ctl.free` (what the sheet frames at every detent) true. The move goes
// where it went before: the port routes on the move's kind, never on whether a place is open (the compass on a route is a map move).
// Interactivity (step 3.5d) and the ride's gesture policy (step 3.5e) are the map host's alone: they go to the host's port.
import type { Camera } from '../core/scene';
import { copyCamera } from '../core/navigation';
import type { CameraHostPort, CameraMove, CameraOutcome, CameraStopScope } from '../presentation/camera-director';

/** What the port uses of SceneController. */
export interface SceneAnimator {
  /** A route fit: the stop and free cameras from `from` to `to` (GL's tween; native: one command). `ms` 0: at once. */
  easeCameraFrom(from: Camera, to: Camera, ms: number): Promise<CameraOutcome>;
  /** The stop view's camera alone, tweened to `to` (`ms` 0: at once). */
  moveTarget(to: Camera, ms: number): Promise<CameraOutcome>;
  /** Open a place at `target`: the sheet rises into the stop view in one settle of `ms`. */
  enterStop(target: Camera, free: Camera | undefined, ms: number): void;
  /** End a route fit's tween where it is (not the map's own motion). */
  cancelCameraAnimation(): void;
}

export interface SceneCameraPortDeps {
  /** The host's own port: GL's over the adapter's map, or the native host. */
  host: CameraHostPort;
  scene: SceneAnimator;
  /** The map host: `stopRouteMotion` ends the map's motion and a route gesture with it, as the app's own (MapAdapter, RendererMapHost). */
  routeMotion: { stopRouteMotion(): void };
}

export class SceneCameraPort implements CameraHostPort {
  constructor(private readonly d: SceneCameraPortDeps) {}

  moveCamera(m: CameraMove): Promise<CameraOutcome> {
    const scene = m.scene;
    if (!scene) return this.d.host.moveCamera(m);
    // The director passes a scene move only with every axis owned, its target already a copy (ownedTarget).
    const to = m.target as Camera;
    const ms = m.durationMs ?? 0;
    if (scene.kind === 'fit') return this.d.scene.easeCameraFrom(copyCamera(scene.from), to, ms);
    if (scene.kind === 'anchor') return this.d.scene.moveTarget(to, ms);
    this.d.scene.enterStop(to, scene.free ? copyCamera(scene.free) : undefined, ms);
    return Promise.resolve('completed');
  }

  stopCamera(scope: CameraStopScope = 'map'): void {
    if (scope === 'scene') this.d.scene.cancelCameraAnimation();
    else if (scope === 'gesture') this.d.routeMotion.stopRouteMotion();
    else this.d.host.stopCamera();
  }

  setInteractive(on: boolean): void {
    this.d.host.setInteractive(on);
  }

  setRideGestures(on: boolean): void {
    this.d.host.setRideGestures(on);
  }
}
