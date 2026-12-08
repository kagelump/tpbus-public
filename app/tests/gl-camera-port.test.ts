// The GL JS camera port (backends/gl-js/gl-camera-port.ts, step 3.5b): the director's moves go to the map's driver, whose tests
// (gl-map-driver.test.ts, step 3.6a) hold the MapLibre calls, the app-move tag and the outcomes. Interactivity (step 3.5d) and the
// ride's gesture policy (step 3.5e): the port passes them to MapAdapter's `setInteractive` and `setRideGestures`, unchanged.
import { describe, expect, it } from 'vitest';
import { GlCameraPort } from '../src/backends/gl-js/gl-camera-port';
import type { CameraMove, CameraOutcome } from '../src/presentation/camera-director';

const host = (driver?: { move(m: CameraMove): Promise<CameraOutcome>; stopCamera(): void }) => ({
  driver,
  setInteractive() {},
  setRideGestures() {},
});

describe('GlCameraPort', () => {
  it("hands each move and stop to the adapter's driver, and its outcome back", async () => {
    const moves: CameraMove[] = [];
    let stops = 0;
    const port = new GlCameraPort(
      host({
        move: m => {
          moves.push(m);
          return Promise.resolve('completed');
        },
        stopCamera: () => void stops++,
      }),
    );
    const m: CameraMove = { source: 'compass', target: { bearing: 0 }, durationMs: 300, byUser: true };
    expect(await port.moveCamera(m)).toBe('completed');
    port.stopCamera();
    expect(moves).toEqual([m]);
    expect(stops).toBe(1);
  });

  it('no map yet: rejected, and stop does nothing', async () => {
    const port = new GlCameraPort(host());
    expect(await port.moveCamera({ source: 'launch', target: { zoom: 15 }, durationMs: 900, byUser: false })).toBe('rejected');
    expect(() => port.stopCamera()).not.toThrow();
  });
});

describe('GlCameraPort: interactivity (step 3.5d)', () => {
  it('passes each setting to the adapter, every time (the driver skips one that changes nothing)', () => {
    const seen: boolean[] = [];
    const port = new GlCameraPort({ setInteractive: on => void seen.push(on), setRideGestures() {} });
    port.setInteractive(false);
    port.setInteractive(false);
    port.setInteractive(true);
    expect(seen).toEqual([false, false, true]);
  });

  it("passes the ride's gesture policy to the adapter, every time (step 3.5e)", () => {
    const seen: boolean[] = [];
    const port = new GlCameraPort({ setInteractive() {}, setRideGestures: on => void seen.push(on) });
    port.setRideGestures(true);
    port.setRideGestures(false);
    expect(seen).toEqual([true, false]);
  });
});
