// Perf scenario builds only (VITE_PERF_SCENARIO): the app root's hooks for the scripted scenarios (ui/perf-runner), moved out of
// bootstrap.ts unchanged (#137). bootstrap calls `startPerfScenarios` behind `PERF_SCENARIO`, so every other build drops this code; the
// runner itself loads lazily. The hooks drive the raw MapLibre map: the one listed exception to the camera director (eslint.config.js).
import type { Camera } from '../core/scene';
import type { Direction, Place, StaticIndex } from '../core/types';
import type { VehicleKey } from '../core/prediction/types';
import type { FleetLine } from '../core/synthetic-fleet';
import type { RendererMapHost } from '../renderer-host/renderer-map-host';
import type { FollowController } from '../features/follow';
import type { GlBackend, MapKind } from './platform';

/** A next-bus pick's candidates, as much of `FleetService.nextBusToStop`'s answer as the ride hook reads. */
interface NextBusCandidates {
  candidates: readonly { reason: string; distanceM: number | null; vehicle: VehicleKey }[];
}

export interface PerfScenarioDeps {
  mapHost: Pick<RendererMapHost, 'whenIdle' | 'frames' | 'phaseExtras' | 'signals'>;
  /** The GL JS backend's own objects (null on native). */
  gl: GlBackend | null;
  mapKind: MapKind;
  /** Where the scenarios start: the fixture view. */
  home: Camera;
  index(): StaticIndex;
  places(): readonly Place[];
  /** The synthetic fleet's lines for the current index. */
  fleet(): FleetLine[];
  follow: Pick<FollowController, 'riding' | 'fabVehicle' | 'start'>;
  /** Whether the route screen is mounted. */
  routeMounted(): boolean;
  /** The next-bus pick for the open route's selected stop, or null/undefined with no route or no stop. */
  nextBus(): NextBusCandidates | null | undefined;
  selectPlace(id: string): void;
  openRoute(routeId: string, dir: Direction, contextLocationId: string): void;
  closeToMap(): void;
  /** The build's scenarios (`VITE_PERF_SCENARIO`). */
  scenario: string;
}

/** Perf builds run gl (app/platform.ts): the raw MapLibre map the perf hooks measure. */
function glMapOf(gl: GlBackend | null) {
  const m = gl?.map();
  if (!m) throw new Error('perf scenarios need the GL map');
  return m;
}

/** Perf scenario builds: once the map has settled after boot, play the scenarios (ui/perf-runner). */
export async function startPerfScenarios(d: PerfScenarioDeps): Promise<void> {
  const { mapHost, gl: glBackend, follow } = d;
  /** The bus nearest the selected stop among those approaching it on the open route, estimate or not. */
  const perfRideCandidate = (): VehicleKey | undefined =>
    d
      .nextBus()
      ?.candidates.filter(c => c.reason === 'approaching' && c.distanceM !== null)
      .sort((a, b) => a.distanceM! - b.distanceM!)[0]?.vehicle;
  await mapHost.whenIdle(10_000);
  await new Promise(r => setTimeout(r, 3000));
  const { runPerfScenarios } = await import('../ui/perf-runner');
  await runPerfScenarios(
    {
      // The dev perf hooks drive the map directly: the one listed exception to the camera director (eslint.config.js). Perf builds run
      // gl (app/platform.ts), so they measure MapLibre's own call.
      // eslint-disable-next-line no-restricted-syntax -- perf scenarios measure the raw map call
      jumpTo: c => void glMapOf(glBackend).jumpTo(c),
      // eslint-disable-next-line no-restricted-syntax -- perf scenarios measure the raw map call
      easeTo: (c, ms) => void glMapOf(glBackend).easeTo({ ...c, duration: ms }),
      frames: () => mapHost.frames(),
      phaseExtras: async () => ({
        ...(await mapHost.phaseExtras()),
        cdShown: mapHost.signals?.takeCountdownsShown() ?? -1,
        smart: follow.riding ? 1 : 0,
      }),
      buses: 'on' as const,
      home: { ...d.home, center: [d.home.center[0], d.home.center[1]] },
      index: () => d.index(),
      places: () => d.places(),
      fleet: () => d.fleet(),
      selectPlace: id => d.selectPlace(id),
      openRoute: (id, dir, loc) => d.openRoute(id, dir, loc),
      rideReady: () => d.routeMounted() && !follow.riding && !!(follow.fabVehicle ?? perfRideCandidate()),
      riding: () => follow.riding,
      startRide: () => {
        const via = follow.fabVehicle ? 'button' : 'nearest-approaching';
        follow.fabVehicle ??= perfRideCandidate();
        follow.start();
        return via;
      },
      closeToMap: () => d.closeToMap(),
      mapMode: d.mapKind === 'native' ? 'native' : import.meta.env.VITE_PERF_MAP === 'none' ? 'none' : 'gl',
      glCalls: glBackend ? () => glBackend.glCalls() ?? 0 : undefined,
    },
    d.scenario,
    String(import.meta.env.VITE_PERF_BUILD_ID ?? 'unset'),
  );
}
