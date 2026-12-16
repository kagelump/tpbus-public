// Page-wide facts `ui_stall` carries about start-up (measurement/responsiveness.ts), set by their owners as they change: how far the
// map renderer has got, and whether this is the first launch of the installed native build (its shader and style caches are cold).
// Fixed values only; nothing here sends anything.
import { workTurn } from './work';

export const RENDERER_STATES = ['not_started', 'initializing', 'first_frame_pending', 'ready', 'recovering', 'failed', 'unknown'] as const;
export type RendererState = (typeof RENDERER_STATES)[number];
export type FreshBuild = 'yes' | 'no' | 'unknown';

const state: { renderer: RendererState; freshBuild: FreshBuild } = { renderer: 'not_started', freshBuild: 'unknown' };

/** The map host (renderer-host/renderer-map-host.ts) reports each step of its renderer's start-up and recovery. */
export function noteRendererState(s: RendererState): void {
  state.renderer = s;
}

/**
 * The renderer's state from its latest status (the contract's RendererStatus) and whether it has answered `initialize`: before the
 * answer `initializing`; then `first_frame_pending` until the base map is usable (on iOS, its first drawn frame), then `ready` (also when the base map is unavailable, offline).
 */
export function rendererStateOf(
  status: { phase: string; basemap: 'loading' | 'usable' | 'unavailable' } | null,
  started: boolean,
): RendererState {
  if (status?.phase === 'failed') return 'failed';
  if (status?.phase === 'recovering') return 'recovering';
  if (!started || status?.phase === 'initializing') return 'initializing';
  // `unavailable` (no tiles, offline) is a renderer that has finished starting, as `usable` is
  return status?.basemap === 'loading' || !status ? 'first_frame_pending' : 'ready';
}

/** The map host's start-up probe (renderer-host/renderer-map-host.ts `StartupProbe`), wired by app/platform.ts. */
let rendererDown = false;
export const rendererStartup = {
  state(started: boolean, status: Parameters<typeof rendererStateOf>[0], failed?: boolean): void {
    noteRendererState(failed ? 'failed' : rendererStateOf(status, started));
    // Each time the map renderer goes down (the host then replaces it, or falls back): reported as `renderer_failed`.
    const down = !!failed || status?.phase === 'failed';
    if (down && !rendererDown) rendererStartup.onFailed?.();
    rendererDown = down;
  },
  /** Called when the renderer fails (set by the app root, which reports it). */
  onFailed: null as (() => void) | null,
  resumed: () => workTurn('map_init'),
};

export function noteFreshBuild(v: FreshBuild): void {
  state.freshBuild = v;
}

export function startupState(): { renderer_state: RendererState; fresh_build: FreshBuild } {
  return { renderer_state: state.renderer, fresh_build: state.freshBuild };
}

/** Where the last launched native build is kept (this device only). */
export const LAST_BUILD_KEY = 'tpbus.lastNativeBuild';

/**
 * Whether this page load is the first one under the installed native build (`app_build`), and remembers it. `unknown` when the shell
 * did not report a build (also with only `app_version`: kept, it would read as a new build next time) or there is no storage. A second
 * page load of the same build (a reload) is `no`.
 */
export function firstLaunchOfBuild(
  storage: Pick<Storage, 'getItem' | 'setItem'> | null,
  release: { app_version?: string; app_build?: number } | undefined,
): FreshBuild {
  const build = release?.app_build;
  if (build === undefined || !storage) return 'unknown';
  try {
    const id = String(build);
    if (storage.getItem(LAST_BUILD_KEY) === id) return 'no';
    storage.setItem(LAST_BUILD_KEY, id);
    return 'yes';
  } catch {
    return 'unknown';
  }
}

/** For tests. */
export function resetStartupState(): void {
  state.renderer = 'not_started';
  state.freshBuild = 'unknown';
}
