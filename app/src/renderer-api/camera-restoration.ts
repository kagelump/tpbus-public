// Camera checkpoint restoration and sticky user-preference ownership (Renderer Contract §4 & pre-freeze decisions).
import type { CameraAxes, CameraCheckpoint, CameraEvent } from './index';

export interface StickyCameraPreferences {
  /** User-chosen zoom preference during Smart Follow; never overwritten by automatic zoom-out. */
  followZoom?: number;
  /** True when manual pan suspended automatic centering until explicit recenter/resume. */
  followPanSuspended: boolean;
  /** User-chosen bearing preserved unless a command explicitly claims the bearing axis. */
  manualBearingDeg?: number;
}

export interface RestorationSeedInput {
  /** Same-instance rebuild / resume preserves the live camera without overriding it. */
  sameInstanceLiveCamera?: CameraAxes | null;
  /** Latest persisted checkpoint across renderer instances. */
  checkpoint?: CameraCheckpoint | null;
  /** Current shared interaction context epoch. */
  contextEpoch: number;
  /** Explicit selection or recenter command pending for a newer context. */
  explicitContextCamera?: CameraAxes | null;
  /** Fallback initial framing when no compatible checkpoint exists. */
  initialFallback: CameraAxes;
}

function materialChange(a: CameraAxes, b: CameraAxes): boolean {
  if (a.tilt !== b.tilt) return true;
  if (Math.abs(a.zoom - b.zoom) >= 0.01) return true;
  if (Math.abs(a.bearingDeg - b.bearingDeg) >= 0.25) return true;
  return Math.hypot(a.center[0] - b.center[0], a.center[1] - b.center[1]) >= 1e-6;
}

/**
 * Resolve the camera used when attaching or restoring a renderer instance:
 * 1. In-place style rebuild / same-instance resume retains the live camera.
 * 2. Explicit selection/recenter for a newer context takes precedence over an older checkpoint.
 * 3. Fresh instance seeds from the most recent compatible checkpoint from the same contextEpoch.
 * 4. Otherwise fall back to initial framing.
 */
export function resolveRestorationCamera(input: RestorationSeedInput): CameraAxes {
  if (input.sameInstanceLiveCamera) return input.sameInstanceLiveCamera;
  if (input.checkpoint && input.checkpoint.contextEpoch === input.contextEpoch) {
    return input.checkpoint.axes;
  }
  if (input.explicitContextCamera) return input.explicitContextCamera;
  return input.initialFallback;
}

/** Tracks actual camera checkpoints and sticky user axis preferences from renderer camera events. */
export class CameraStateTracker {
  checkpoint: CameraCheckpoint | null = null;
  sticky: StickyCameraPreferences = { followPanSuspended: false };

  constructor(initial?: CameraCheckpoint | null) {
    this.checkpoint = initial ?? null;
  }

  /** Record a camera event from the renderer. Returns true if the checkpoint materially changed. */
  onCameraEvent(event: CameraEvent, inSmartFollow = false): boolean {
    if (event.kind === 'cameraGestureStarted' || event.kind === 'cameraGestureAxesChanged') {
      if (inSmartFollow && event.axes.includes('center')) {
        this.sticky.followPanSuspended = true;
      }
      return false;
    }
    if (event.kind === 'cameraGestureEnded') {
      if (inSmartFollow) {
        if (event.axes.includes('center')) this.sticky.followPanSuspended = true;
        if (event.axes.includes('zoom')) this.sticky.followZoom = event.checkpoint.axes.zoom;
      }
      if (event.axes.includes('bearing')) {
        this.sticky.manualBearingDeg = event.checkpoint.axes.bearingDeg;
      }
      return this.commitCheckpoint(event.checkpoint);
    }
    // cameraCommandEnded: persist checkpoint on terminal command with material change,
    // WITHOUT overwriting sticky followZoom (automatic zoom-out never erases user preference).
    if (event.checkpoint) {
      return this.commitCheckpoint(event.checkpoint);
    }
    return false;
  }

  /** Explicit user recenter/resume clears suspended pan and restores sticky follow ownership. */
  resumeFollow(): void {
    this.sticky.followPanSuspended = false;
  }

  /** Clear sticky zoom/bearing when leaving Smart Follow or changing top-level mode. */
  resetFollowPreferences(): void {
    this.sticky.followZoom = undefined;
    this.sticky.followPanSuspended = false;
  }

  private commitCheckpoint(next: CameraCheckpoint): boolean {
    if (this.checkpoint && this.checkpoint.contextEpoch === next.contextEpoch && !materialChange(this.checkpoint.axes, next.axes)) {
      return false;
    }
    this.checkpoint = {
      contextEpoch: next.contextEpoch,
      axes: { ...next.axes, center: [next.axes.center[0], next.axes.center[1]] },
    };
    return true;
  }
}
