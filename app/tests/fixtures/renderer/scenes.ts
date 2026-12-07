import type { VehicleKey } from '../../../src/core/prediction/types';
import type { CameraAxes, FleetState, MotionPath, SceneSnapshot, VehicleTrack } from '../../../src/renderer-api';

export const BASE_EPOCH_MS = 1_800_000_000_000;

export const taipeiCamera: CameraAxes = { center: [121.5171, 25.0478], zoom: 17, bearingDeg: 0, tilt: 'flat' };

export const emptyScene: SceneSnapshot = {
  contextEpoch: 1,
  viewport: {
    widthPt: 375,
    heightPt: 812,
    framingInsets: { top: 90, right: 0, bottom: 160, left: 0 },
    inputExclusionRects: [{ x: 0, y: 690, width: 375, height: 122 }],
  },
  basemap: { theme: 'sage', language: 'zh-Hant', landmarkPriority: 'normal' },
  context: { routes: [], stops: [], highlights: [] },
  fleet: { tracks: [] },
  signals: { heads: [] },
  location: { source: 'device', visibility: 'hidden' },
  interaction: { pan: true, zoom: true, rotate: true, pitch: false, doubleTapZoom: true },
  profile: { power: 'normal', visibility: 'visible', detail: 'adaptive', motion: 'standard' },
};

export function makePath(generation: number, id: string, offsetLon = 0): MotionPath {
  return {
    ref: { generation, id },
    points: [
      [121.5171 + offsetLon, 25.0478],
      [121.518 + offsetLon, 25.0478],
    ],
    cumulativeMetres: [0, 90],
  };
}

export function taipeiFleet(
  generation: number,
  opts: { validUntilEpochMs?: number; pathId?: string; vehicleId?: VehicleKey } = {},
): FleetState & { paths: readonly MotionPath[] } {
  const path = makePath(generation, opts.pathId ?? 'tpe:R688:0~0');
  const track: VehicleTrack = {
    id: opts.vehicleId ?? 'tpe:bus-688',
    role: 'focused',
    label: '688',
    colorHex: '#ad480f',
    feedId: 'tpe',
    validUntilEpochMs: opts.validUntilEpochMs ?? BASE_EPOCH_MS + 90_000,
    correction: 'continuous',
    pathRef: path.ref,
    knots: [{ atEpochMs: BASE_EPOCH_MS, distanceMetres: 30, speedMetresPerSecond: 6 }],
  };
  return { paths: [path], tracks: [track] };
}

export function offRouteTrack(id: VehicleKey = 'tpe:bus-off', validUntilEpochMs = BASE_EPOCH_MS + 90_000): VehicleTrack {
  return {
    id,
    role: 'focused',
    label: '307',
    colorHex: '#26598f',
    feedId: 'tpe',
    validUntilEpochMs,
    correction: 'snap',
    pointPosition: { coordinate: [121.5175, 25.0481], headingDeg: 85 },
  };
}
