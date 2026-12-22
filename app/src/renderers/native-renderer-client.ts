// Shared generation-scoped client; platform transport and style compilation details are injected.
import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import {
  isPlanHighlight,
  FleetPathSync,
  RENDERER_PROTOCOL_VERSION,
  mergeContext,
  type BasemapState,
  type CameraCommand,
  type FleetState,
  type PathRef,
  type RendererCapabilities,
  type RendererConfig,
  type RendererDiagnostics,
  type RendererDiagnosticsSnapshot,
  type RendererEvent,
  type RendererStyleConfig,
  type SemanticHighlight,
  type SceneReplay,
  type SceneSnapshot,
  type SceneTransaction,
  type TPBusRenderer,
  type VehicleTrack,
} from '../renderer-api';
import { defaultBridgeTrace, type BridgeRecord, type BridgeTrace } from './bridge-trace';
import { loadBaseStyle, withoutLocalCjk } from '../data/base-style';
import { tileIndex } from '../data/tile-cache';
import { work } from '../measurement/work';
import type { TileHost } from '../data/tile-hosts';
import { isThemeId, themeStyle, THEMES } from '../core/theme';
import { nativeMetroInjector, type NativeMetroInjector } from './native-metro';

export interface NativeRendererBridge {
  initialize(opts: { payload: string }): Promise<{
    protocolVersion: number;
    closeUpVehicleQuads: boolean;
    tiltLevels: readonly ('flat' | 'tilted')[];
    persistentOfflineBasemap: boolean;
    /** Absent from older native binaries without a bundled stop catalog. */
    stopCatalog?: boolean;
    /** Absent from natives without the app's road shapes (Android today). */
    routeShapes?: boolean;
    /** The native reads a track's knots as columns (`motion`). Absent: knot objects only (Android today). A wire detail, not a capability. */
    compactMotion?: boolean;
    /** The native draws the YouBike stations from the app's catalog (contract §20). Absent: older binaries and Android. */
    bikeStations?: boolean;
    bikeCounts?: boolean;
    /** The native switches the MRT layer's style layers by the scene's `metro` part (contract §21). Absent: older binaries and Android. */
    metroLayer?: boolean;
    /** The native knows the journey planner's 'planLeg' highlight kind. Absent: an Android binary that refuses it (iOS draws any kind). */
    planLegs?: boolean;
    /** The native knows the trip's marks ('planStop', 'planStart', 'planDestination'; contract §22). Absent: as for `planLegs`. */
    planMarks?: boolean;
  }>;
  suspend(): Promise<void>;
  resume(opts: { payload: string }): Promise<void>;
  dispose(): Promise<void>;
  applyStyleConfig(opts: { payload: string }): Promise<{ accepted: boolean; clamped: boolean; effectiveJson: string }>;
  getDiagnostics(): Promise<RendererDiagnosticsSnapshot>;
  resetDiagnostics(): Promise<void>;
  postDirect(json: string): void;
  subscribeDirect(handler: (event: RendererEvent) => void): () => void;
}

interface NativeRendererPlugin extends Omit<NativeRendererBridge, 'postDirect' | 'subscribeDirect'> {
  submit(opts: { payload: string }): Promise<void>;
  addListener(name: 'rendererEvent', fn: (event: RendererEvent) => void): Promise<PluginListenerHandle>;
}

export const nativeRendererPlugin = registerPlugin<NativeRendererPlugin>('TPBusRenderer');

/**
 * The compiled style's root `metadata` key that carries the map theme's zebra-crossing colour (core/theme.ts `marks.zebra`) to the
 * Android renderer, which draws the crossings in it (TransitStyle.kt). The theme is the page's: this keeps a new or recoloured one OTA.
 */
export const NATIVE_ZEBRA_METADATA = 'tpbus:zebra';

/**
 * Inline global-state defaults and strip local CJK font stacks so MapLibre Native compiles the style cleanly. The root `metadata` also
 * names the map theme's zebra colour (NATIVE_ZEBRA_METADATA).
 */
export function compileNativeBaseStyle(
  rawStyle: Record<string, unknown>,
  theme: string,
  stopTheme?: string,
  language?: BasemapState['language'],
  host: TileHost = tileIndex().host(),
  metro: NativeMetroInjector | null = null,
): string {
  const themed = themeStyle(rawStyle as never, { map: theme as never, stop: (stopTheme ?? theme) as never }) as unknown as Record<
    string,
    unknown
  >;
  metro?.(themed as never); // the MRT layer (§21): its layers below the base labels, the base map's own subway hidden under it
  const stateObj = (themed.state ?? {}) as Record<string, { default?: unknown }>;
  const defaults = Object.fromEntries(Object.entries(stateObj).map(([k, v]) => [k, v?.default ?? null]));
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) {
      if (v[0] === 'global-state' && typeof v[1] === 'string' && v.length === 2) {
        return defaults[v[1]] ?? null;
      }
      return v.map(walk);
    }
    if (v && typeof v === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
        out[k] = k === 'text-font' ? withoutLocalCjk(val as never) : walk(val);
      }
      return out;
    }
    return v;
  };
  const { state: _drop, ...rest } = themed;
  const compiled = walk(rest) as Record<string, unknown>;
  if (compiled.sprite !== undefined) compiled.sprite = 'asset://public/map/sprite/ofm'; // the public stand-in style has no icon sheet
  // The map host (data/tile-hosts.ts) this device draws from now; MapLibre Native reads its index and glyphs itself.
  compiled.glyphs = host.glyphs;
  const sources = compiled.sources as Record<string, { type?: string; url?: string }> | undefined;
  if (sources?.openmaptiles?.type === 'vector') sources.openmaptiles = { type: 'vector', url: host.index };
  if (isThemeId(theme)) {
    const metadata = compiled.metadata && typeof compiled.metadata === 'object' ? (compiled.metadata as Record<string, unknown>) : {};
    compiled.metadata = { ...metadata, [NATIVE_ZEBRA_METADATA]: THEMES[theme].marks.zebra };
  }
  if (language) {
    for (const layer of (compiled.layers ?? []) as { layout?: Record<string, unknown> }[]) {
      const layout = layer.layout;
      if (!layout || !Array.isArray(layout['text-field'])) continue;
      const sourceName =
        language === 'en'
          ? ['coalesce', ['get', 'name_en'], ['get', 'name:en'], ['get', 'name']]
          : ['coalesce', ['get', 'name:zh-Hant'], ['get', 'name:nonlatin'], ['get', 'name']];
      const localize = (v: unknown): unknown => {
        if (!Array.isArray(v)) return v;
        if (v[0] === 'get' && v[1] === 'name') return sourceName;
        if (v[0] === 'case' && Array.isArray(v[1]) && v[1][0] === 'has' && v[1][1] === 'name:nonlatin') return sourceName;
        return v.map(localize);
      };
      layout['text-field'] = localize(layout['text-field']);
    }
  }
  return JSON.stringify(compiled);
}

export class NativeRendererClient implements TPBusRenderer, RendererDiagnostics {
  private bridge: NativeRendererBridge;
  private listeners = new Set<(event: RendererEvent) => void>();
  private unsubBridge: (() => void) | null = null;
  private generation = 0;
  private lastRevision = 0;
  private disposed = false;
  /** The renderer reported `routeShapes` at initialize (contract §17). */
  private routeShapes = false;
  /** The native reads knots as columns (`compactMotion` at initialize). */
  private compactMotion = false;
  /** An Android binary from before the planner refuses a whole transaction with a 'planLeg' highlight: send those as 'lane'. */
  private planLegsAsLanes = false;
  /** An Android binary from before the trip's marks refuses them the same way: they are not sent. */
  private dropPlanMarks = false;
  private readonly platform: () => string;
  /** Shape keys this generation's renderer could not resolve (`missingRouteShape`): their lines go with their points. */
  private unresolvedShapes = new Set<string>();
  private latestSnapshot: SceneSnapshot | null = null;
  private pathCache = new Map<string, NonNullable<FleetState['paths']>[number]>();
  private resyncBudget = 0;
  private styleLoader: ((theme: string, stopTheme?: string) => Promise<string | undefined>) | null;
  /** Dev and perf builds: what crosses the bridge (bridge-trace.ts). */
  private trace: BridgeTrace | null;

  constructor(
    bridge: NativeRendererBridge,
    opts: {
      loadBaseStyleJson?: (theme: string, stopTheme?: string) => Promise<string | undefined>;
      trace?: BridgeTrace | null;
      /** The native platform (tests pass one); default Capacitor's. */
      platform?: () => string;
    } = {},
  ) {
    this.bridge = bridge;
    this.platform = opts.platform ?? (() => Capacitor.getPlatform());
    this.trace = opts.trace === undefined ? defaultBridgeTrace() : opts.trace;
    this.styleLoader =
      opts.loadBaseStyleJson ??
      (async (theme, stopTheme) => {
        try {
          void tileIndex().check(); // a failover takes effect on the next style compile (resume, relaunch)
          const [base, metro] = await Promise.all([loadBaseStyle(fetch), nativeMetroInjector()]);
          return work('base_style', () =>
            compileNativeBaseStyle(base as unknown as Record<string, unknown>, theme, stopTheme, undefined, undefined, metro),
          );
        } catch {
          return undefined; // Native plugin falls back to bundled public/style-liberty.json
        }
      });
  }

  async initialize(config: RendererConfig): Promise<RendererCapabilities> {
    this.generation = config.generation;
    this.lastRevision = 0;
    this.disposed = false;
    this.latestSnapshot = config.initialScene;
    this.pathCache.clear();
    this.rememberPaths(config.initialScene.fleet.paths, config.initialScene.fleet.tracks);

    this.unsubBridge?.();
    this.unsubBridge = this.bridge.subscribeDirect(event => this.onNativeEvent(event));

    const baseStyleJSON = this.styleLoader
      ? await this.styleLoader(config.initialScene.basemap.theme, config.initialScene.basemap.stopTheme)
      : undefined;

    const payload = JSON.stringify({
      protocolVersion: RENDERER_PROTOCOL_VERSION,
      generation: config.generation,
      initialCamera: config.initialCamera,
      // Capabilities come back from this call, so on Android the initial scene (a renderer recreated over an open plan) always sends
      // planner legs as lanes: a new binary draws the two alike.
      initialScene: this.platform() === 'android' ? planLegsToLanes(withoutPlanMarks(config.initialScene)) : config.initialScene,
      ...(config.styleConfig ? { styleConfig: config.styleConfig } : {}),
      ...(baseStyleJSON ? { baseStyleJSON } : {}),
    });

    this.routeShapes = false;
    this.compactMotion = false;
    this.unresolvedShapes.clear();
    const caps = await this.bridge.initialize({ payload });
    if (caps.protocolVersion !== RENDERER_PROTOCOL_VERSION) {
      throw new Error(`TPBusRenderer protocol mismatch: expected ${RENDERER_PROTOCOL_VERSION}, got ${caps.protocolVersion}`);
    }
    this.routeShapes = caps.routeShapes === true;
    this.compactMotion = caps.compactMotion === true;
    this.planLegsAsLanes = this.platform() === 'android' && caps.planLegs !== true;
    this.dropPlanMarks = this.platform() === 'android' && caps.planMarks !== true;
    return {
      closeUpVehicleQuads: caps.closeUpVehicleQuads,
      tiltLevels: caps.tiltLevels,
      persistentOfflineBasemap: caps.persistentOfflineBasemap,
      stopCatalog: caps.stopCatalog === true,
      routeShapes: this.routeShapes,
      bikeStations: caps.bikeStations === true,
      bikeCounts: caps.bikeCounts === true,
      metroLayer: caps.metroLayer === true,
    };
  }

  update(transaction: SceneTransaction): void {
    if (this.disposed) return;
    if (transaction.generation === this.generation && transaction.revision > this.lastRevision) {
      this.lastRevision = transaction.revision;
      if (transaction.replace.fleet?.paths) this.rememberPaths(transaction.replace.fleet.paths, transaction.replace.fleet.tracks);
      if (this.latestSnapshot) {
        this.latestSnapshot = {
          ...this.latestSnapshot,
          ...transaction.replace,
          context: mergeContext(this.latestSnapshot.context, transaction.replace.context),
          contextEpoch: transaction.contextEpoch ?? this.latestSnapshot.contextEpoch,
        };
      }
      this.resyncBudget = 2;
    }
    const t0 = performance.now();
    const wire = this.onWire(transaction);
    const json = JSON.stringify({
      protocolVersion: RENDERER_PROTOCOL_VERSION,
      kind: 'update',
      generation: transaction.generation,
      transaction: wire,
    });
    this.trace?.out('update', json, performance.now() - t0, wire);
    this.bridge.postDirect(json);
  }

  /** The last messages each way (dev and perf builds), for `window.__tpbus.bridgeTrace()`. */
  bridgeRecords(): readonly BridgeRecord[] {
    return this.trace?.records() ?? [];
  }

  /**
   * The transaction as it crosses the bridge: a route line with a shape reference goes without its points when the renderer has the
   * road shapes and has not reported that reference missing (contract §17). The desired scene keeps the points.
   */
  private onWire(transaction: SceneTransaction): SceneTransaction {
    let replace = transaction.replace;
    const context = replace.context;
    if (this.routeShapes && context?.routes?.some(r => r.shape)) {
      const routes = context.routes.map(r => (r.shape && !this.unresolvedShapes.has(r.shape.key) ? { ...r, points: [] } : r));
      replace = { ...replace, context: { ...context, routes } };
    }
    const paths = replace.fleet?.paths;
    if (this.routeShapes && paths?.some(p => p.shape && !this.unresolvedShapes.has(p.shape.key))) {
      // A path on a road shape the renderer holds goes as the reference alone: it builds the points and metres (contract §18).
      const wirePaths = paths.map(p =>
        p.shape && !this.unresolvedShapes.has(p.shape.key) ? { ref: p.ref, shape: p.shape, points: [], cumulativeMetres: [] } : p,
      );
      replace = { ...replace, fleet: { ...replace.fleet!, paths: wirePaths } };
    }
    if (this.dropPlanMarks && context) replace = withoutPlanMarks(replace);
    if (this.planLegsAsLanes && context) replace = planLegsToLanes(replace);
    if (this.compactMotion && replace.fleet?.tracks.length) {
      // Wire-only shape from here on: the transaction is serialised, never read back as a scene.
      const tracks = replace.fleet.tracks.map(compactTrack) as unknown as VehicleTrack[];
      replace = { ...replace, fleet: { ...replace.fleet, tracks } };
    }
    return replace === transaction.replace ? transaction : { ...transaction, replace };
  }

  requestCamera(command: CameraCommand): void {
    if (this.disposed) return;
    const t0 = performance.now();
    const json = JSON.stringify({
      protocolVersion: RENDERER_PROTOCOL_VERSION,
      kind: 'requestCamera',
      generation: command.generation,
      command,
    });
    this.trace?.out('requestCamera', json, performance.now() - t0, undefined, cameraDetail(command));
    this.bridge.postDirect(json);
  }

  cancelCamera(commandId: string): void {
    if (this.disposed) return;
    const json = JSON.stringify({
      protocolVersion: RENDERER_PROTOCOL_VERSION,
      kind: 'cancelCamera',
      generation: this.generation,
      cancelCommandId: commandId,
    });
    this.trace?.out('cancelCamera', json, 0);
    this.bridge.postDirect(json);
  }

  subscribe(listener: (event: RendererEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async suspend(): Promise<void> {
    if (this.disposed) return;
    await this.bridge.suspend();
  }

  async resume(scene: SceneReplay): Promise<void> {
    if (this.disposed) return;
    this.rememberPaths(scene.snapshot.fleet.paths, scene.snapshot.fleet.tracks);
    this.latestSnapshot = scene.snapshot;
    if (scene.revision > this.lastRevision) this.lastRevision = scene.revision;
    const context = this.onWire({ generation: this.generation, revision: scene.revision, replace: { context: scene.snapshot.context } })
      .replace.context!;
    await this.bridge.resume({ payload: JSON.stringify({ ...scene, snapshot: { ...scene.snapshot, context } }) });
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    await this.bridge.dispose();
    this.unsubBridge?.();
    this.unsubBridge = null;
    this.listeners.clear();
  }

  async applyStyleConfig(config: RendererStyleConfig): Promise<{ accepted: boolean; clamped: boolean; effective: RendererStyleConfig }> {
    const res = await this.bridge.applyStyleConfig({ payload: JSON.stringify(config) });
    return {
      accepted: res.accepted,
      clamped: res.clamped,
      effective: JSON.parse(res.effectiveJson) as RendererStyleConfig,
    };
  }

  getDiagnostics(): Promise<RendererDiagnosticsSnapshot> {
    return this.bridge.getDiagnostics();
  }

  resetDiagnostics(): Promise<void> {
    return this.bridge.resetDiagnostics();
  }

  /** Automatic missing-path resync helper when native reports evicted/missing paths we still hold locally. */
  resyncMissingPaths(missing: readonly PathRef[], sync?: FleetPathSync): boolean {
    if (!this.latestSnapshot || this.resyncBudget <= 0) return false;
    const remaining = this.resyncBudget - 1;
    this.resyncBudget = remaining;
    if (sync) sync.markMissing(missing);
    const replayPaths = missing
      .filter(ref => ref.generation === this.generation)
      .map(ref => this.pathCache.get(ref.id))
      .filter((p): p is NonNullable<typeof p> => !!p);
    if (!replayPaths.length) return false;
    const nextRev = this.lastRevision + 1;
    this.update({
      generation: this.generation,
      revision: nextRev,
      replace: {
        fleet: {
          paths: replayPaths,
          tracks: this.latestSnapshot.fleet.tracks,
        },
      },
    });
    this.resyncBudget = remaining;
    return true;
  }

  private rememberPaths(paths: FleetState['paths'], tracks: FleetState['tracks'] = []): void {
    for (const p of paths ?? []) {
      if (p.ref.generation === this.generation) {
        this.pathCache.delete(p.ref.id); // re-insert: the map's order is recency
        this.pathCache.set(p.ref.id, p);
      }
    }
    // Bounded (review P1): keep every path the current fleet references, and drop the oldest others beyond the bound.
    if (this.pathCache.size <= NativeRendererClient.MAX_REMEMBERED_PATHS) return;
    const live = new Set(tracks.flatMap(t => ('pathRef' in t ? [t.pathRef.id] : [])));
    for (const id of this.pathCache.keys()) {
      if (this.pathCache.size <= NativeRendererClient.MAX_REMEMBERED_PATHS) break;
      if (!live.has(id)) this.pathCache.delete(id);
    }
  }

  /** Paths kept for local missing-path resync (the native cache holds 160 by default). */
  static readonly MAX_REMEMBERED_PATHS = 256;

  private onNativeEvent(event: RendererEvent): void {
    // Drop stale-generation callbacks at the boundary (except explicit staleGeneration rejections).
    const eventGen = event.kind === 'status' ? event.status.generation : event.generation;
    this.trace?.in(event);
    if (event.kind !== 'sceneRejected' && eventGen !== this.generation) return;
    // Before the presenter resends the context: those lines then go with their points.
    if (event.kind === 'sceneRejected' && event.reason === 'missingRouteShape' && eventGen === this.generation)
      for (const key of event.missingRouteShapes ?? []) this.unresolvedShapes.add(key);
    for (const fn of [...this.listeners]) fn(event);
  }
}

/** A camera command in a few words, for the bridge trace: `selection axes animate 650ms z16.8 p45 b12`. */
function cameraDetail(c: CameraCommand): string {
  const tr = c.transition.kind === 'animate' ? `animate ${c.transition.durationMs}ms` : c.transition.kind;
  const t = c.target;
  const what =
    t.kind === 'axes'
      ? Object.entries(t.axes)
          .map(
            ([k, v]) => `${k[0]}${Array.isArray(v) ? v.map(n => (n as number).toFixed(5)).join(',') : Math.round((v as number) * 10) / 10}`,
          )
          .join(' ')
      : `${t.kind} ${'targets' in t ? t.targets.length : ''}`;
  return `${c.id} ${c.source} ${t.kind} ${tr} ${what}`;
}

/**
 * A track as it crosses to a native that reads `compactMotion`: its knots as columns (whole ms after the first knot, metres, m/s, and the
 * indices of the breaks), the Swift `WireCompactMotion`. The same motion; about a third of the bytes of a knot object per knot.
 */
export function compactTrack(track: VehicleTrack): VehicleTrack | WireCompactTrack {
  if (!('knots' in track) || !track.knots.length) return track;
  const { knots, ...rest } = track;
  const at = Math.round(knots[0]!.atEpochMs);
  const brk = knots.flatMap((k, i) => (k.breakBefore && i > 0 ? [i] : []));
  return {
    ...rest,
    motion: {
      at,
      t: knots.map(k => Math.round(k.atEpochMs - at)),
      s: knots.map(k => k.distanceMetres),
      v: knots.map(k => k.speedMetresPerSecond),
      ...(brk.length ? { brk } : {}),
    },
  };
}

/** `compactTrack`'s output: a route-matched track with `motion` columns in place of `knots`. */
export type WireCompactTrack = Omit<Extract<VehicleTrack, { knots: unknown }>, 'knots'> & {
  motion: { at: number; t: number[]; s: number[]; v: number[]; brk?: number[] };
};

type HighlightsPart = { context?: { highlights?: readonly SemanticHighlight[] } };

/** The scene part with its planner legs as 'lane' highlights (the same object when it has none). */
function planLegsToLanes<T extends HighlightsPart>(part: T): T {
  const c = part.context;
  if (!c?.highlights?.some(h => h.kind === 'planLeg')) return part;
  return { ...part, context: { ...c, highlights: c.highlights.map(h => (h.kind === 'planLeg' ? { ...h, kind: 'lane' as const } : h)) } };
}

/** The scene part without the trip's marks (the same object when it has none). */
function withoutPlanMarks<T extends HighlightsPart>(part: T): T {
  const c = part.context,
    isMark = (h: SemanticHighlight) => isPlanHighlight(h) && h.kind !== 'planLeg';
  return c?.highlights?.some(isMark) ? { ...part, context: { ...c, highlights: c.highlights.filter(h => !isMark(h)) } } : part;
}
