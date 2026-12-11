// A GlMapDriver in memory for GlJsRenderer (its camera, the scene parts it is handed, taps, gestures and frames), with a flat projection: the renderer's
// tests (gl-js-renderer.test.ts) and the renderer host's on the gl kind (renderer-map-host-scene, renderer-scale).
import type { CameraAxes, CameraAxis, HitTarget, SignalHead } from '../../src/renderer-api';
import type { GlMapDriver } from '../../src/renderers/gl-js-renderer';
import type { FleetTrack } from '../../src/core/fleet-motion';

export function createMockGlDriver(initial: CameraAxes) {
  let camera: CameraAxes = { ...initial, center: [initial.center[0], initial.center[1]] };
  let insets = { top: 0, right: 0, bottom: 0, left: 0 };
  const size = { w: 375, h: 812 }; // emptyScene.viewport
  // Flat projection with the camera centre at the framing band's centre (MapLibre padding semantics), turned by the bearing, 512-pt
  // tiles.
  const mPerPt = () => (78271.517 * Math.cos((camera.center[1] * Math.PI) / 180)) / 2 ** camera.zoom;
  const centre = () => ({
    x: insets.left + (size.w - insets.left - insets.right) / 2,
    y: insets.top + (size.h - insets.top - insets.bottom) / 2,
  });
  const cosLat = () => Math.cos((camera.center[1] * Math.PI) / 180);
  let gestureCbs: { onStart: (axes: CameraAxis[], cam: CameraAxes) => void; onEnd: (axes: CameraAxis[], cam: CameraAxes) => void } | null =
    null;
  let frameCb: (() => void) | null = null;
  let fleetFrameCb: (() => void) | null = null;
  let usableCb: (() => void) | null = null;
  let tapCb: ((pt: { x: number; y: number }, coord: [number, number], hits: HitTarget[]) => void) | null = null;
  /** Each scene part handed over, in order. */
  const draws: [part: 'context' | 'viewport' | 'location' | 'basemap' | 'profile', value: unknown][] = [];
  /** Each committed fleet handed over, in order (the bus layer draws the last). */
  const fleets: (readonly FleetTrack[])[] = [];
  /** Each set of signal heads handed over, in order (the signal layer draws the last). */
  const signals: (readonly SignalHead[])[] = [];

  const driver: GlMapDriver = {
    getCamera: () => ({ ...camera, center: [camera.center[0], camera.center[1]] }),
    setCamera: (axes, nextInsets, durationMs, onEnd) => {
      camera = { ...axes, center: [axes.center[0], axes.center[1]] };
      insets = { ...nextInsets };
      frameCb?.();
      if (durationMs === 0) onEnd?.();
    },
    stopCamera: () => {},
    setInteraction: () => {},
    drawContext: c => void draws.push(['context', c]),
    setViewport: v => void draws.push(['viewport', v]),
    setLocation: l => void draws.push(['location', l]),
    setBasemap: b => void draws.push(['basemap', b]),
    setProfile: p => void draws.push(['profile', p]),
    setVisible: () => {},
    onGesture: cbs => {
      gestureCbs = cbs;
      return () => {
        gestureCbs = null;
      };
    },
    onTap: cb => {
      tapCb = cb;
      return () => {
        tapCb = null;
      };
    },
    onBasemapUsable: cb => {
      usableCb = cb;
      return () => {
        usableCb = null;
      };
    },
    onFrame: cb => {
      frameCb = cb;
      return () => {
        frameCb = null;
      };
    },
    project: ll => {
      const east = ((ll[0] - camera.center[0]) * 111_320 * cosLat()) / mPerPt(),
        north = ((ll[1] - camera.center[1]) * 111_320) / mPerPt();
      const b = (camera.bearingDeg * Math.PI) / 180;
      return { x: centre().x + east * Math.cos(b) - north * Math.sin(b), y: centre().y - (east * Math.sin(b) + north * Math.cos(b)) };
    },
    unproject: p => {
      const x = p.x - centre().x,
        y = centre().y - p.y;
      const b = (camera.bearingDeg * Math.PI) / 180;
      const east = x * Math.cos(b) + y * Math.sin(b),
        north = -x * Math.sin(b) + y * Math.cos(b);
      return [camera.center[0] + (east * mPerPt()) / (111_320 * cosLat()), camera.center[1] + (north * mPerPt()) / 111_320];
    },
    setFleet: f => void fleets.push(f),
    setSignals: h => void signals.push(h),
    onFleetFrame: cb => {
      fleetFrameCb = cb;
      return () => {
        fleetFrameCb = null;
      };
    },
    dispose: () => {},
  };

  return {
    driver,
    draws,
    /** The contexts handed over, in order. */
    contexts: () => draws.filter(d => d[0] === 'context').map(d => d[1]),
    fleets,
    signals,
    /** One map frame (MapLibre's render event). */
    frame: () => frameCb?.(),
    /** One frame of the driver's own bus drawing (no map frame). */
    fleetFrame: () => fleetFrameCb?.(),
    markUsable: () => usableCb?.(),
    emitTap: (coord: [number, number], hits: HitTarget[]) => tapCb?.({ x: 100, y: 100 }, coord, hits),
    simulateGesture: (axes: readonly CameraAxis[], next: Partial<CameraAxes>) => {
      const startCam = driver.getCamera();
      gestureCbs?.onStart([...axes], startCam);
      camera = {
        ...camera,
        ...next,
        center: next.center ? [next.center[0], next.center[1]] : [camera.center[0], camera.center[1]],
      };
      frameCb?.();
      gestureCbs?.onEnd([...axes], driver.getCamera());
    },
  };
}
