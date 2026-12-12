// Exact accounting of what crosses the native renderer bridge, per interaction. It wraps the transport a `NativeRendererClient`
// posts through, so it counts the real messages (the JSON strings handed to the native side), not what a fake renderer saw. For each
// interaction it records the UTF-8 bytes and commits of every channel (the transaction's parts, the context split into its stops, routes,
// highlights and callouts, the fleet into tracks and paths), how many of those were the same as what the renderer already held, how many
// neutral catalog sides crossed (contract §17: none with `stopCatalog`), and the JS time to build and serialise. Tests and the scale
// report (`tests/renderer-scale.test.ts`) use it; it is not wired into the app, where `BridgeTrace` logs the per-interaction summary.
// Native decode and apply and frame gaps are the native probes' (`InteractionProbe`, `NATIVE WINDOW`).
import type { SceneSnapshot, SceneTransaction, StopPresentation, TransitContext } from '../renderer-api';
import { BridgeTrace, utf8Bytes } from './bridge-trace';
import type { NativeRendererBridge } from './native-renderer-client';

export interface ChannelMeasure {
  /** Messages that carried this channel. */
  commits: number;
  /** UTF-8 bytes of the channel's JSON in those messages. */
  bytes: number;
  /** Items in those messages (sides, lines, highlights, callouts, tracks, paths; 1 for a state part). */
  items: number;
  /** Commits whose channel equalled what the renderer already held, and their bytes. */
  unchanged: number;
  unchangedBytes: number;
}

export interface InteractionMeasure {
  label: string;
  /** Every message posted (updates, camera commands, initialize and resume payloads). */
  messages: number;
  bytes: number;
  maxMessageBytes: number;
  /** Scene transactions, and those of them that replaced the context. */
  updates: number;
  contextCommits: number;
  cameraMessages: number;
  /** By channel: `viewport`, `basemap`, …, `context.stops`, `context.routeStops`, `context.routes`, `context.highlights`, `context.callouts`, `fleet.tracks`, `fleet.paths`. */
  channels: Record<string, ChannelMeasure>;
  /** Sides that look neutral (the catalog draws them: no role but `context`, no colour, selection, glow or route occurrence). */
  catalogSides: number;
  catalogBytes: number;
  /** Selection channels (context stops and callouts) and geometry channels (context routes and highlights), in UTF-8 bytes. */
  selectionBytes: number;
  geometryBytes: number;
  /** Channels sent equal to what the renderer held, summed over channels. */
  unchangedEmissions: number;
  unchangedBytes: number;
  /** JSON.stringify time in the client (BridgeTrace), and the whole action's JS time (build, flush and serialise). */
  serializeMs: number;
  jsMs: number;
  /** Differences of the counters passed to `measure` (e.g. the host's citywide walks). */
  counters: Record<string, number>;
}

const CONTEXT_PARTS = ['stops', 'routeStops', 'routes', 'highlights', 'callouts'] as const;

function emptyChannel(): ChannelMeasure {
  return { commits: 0, bytes: 0, items: 0, unchanged: 0, unchangedBytes: 0 };
}

/** A side the base catalog layer draws: nothing about it depends on what is open. */
export function isCatalogSide(s: StopPresentation): boolean {
  return s.role === 'context' && s.colorIndex === undefined && !s.selected && !s.glow && !s.routeOccurrence;
}

export class BridgeMeter {
  /** Pass to the client (`NativeRendererClient` `trace`) for its serialise times. */
  readonly trace: BridgeTrace;
  readonly log: InteractionMeasure[] = [];
  /** What the renderer holds, by channel, as JSON (unchanged detection). */
  private held = new Map<string, string>();
  private current: InteractionMeasure | null = null;
  private traceFrom = 0;
  private clock = 0;

  constructor(private readonly now: () => number = () => performance.now()) {
    this.trace = new BridgeTrace({
      enabled: () => true,
      now: () => ++this.clock,
      log: () => {},
      setTimer: () => undefined,
      verbose: () => false,
    });
  }

  /** The transport, counted. Hand the result to the client in place of `bridge`. */
  wrap(bridge: NativeRendererBridge): NativeRendererBridge {
    return {
      suspend: () => bridge.suspend(),
      dispose: () => bridge.dispose(),
      applyStyleConfig: opts => bridge.applyStyleConfig(opts),
      getDiagnostics: () => bridge.getDiagnostics(),
      resetDiagnostics: () => bridge.resetDiagnostics(),
      subscribeDirect: handler => bridge.subscribeDirect(handler),
      initialize: opts => {
        const p = JSON.parse(opts.payload) as { initialScene: SceneSnapshot };
        this.held.clear(); // a new renderer holds nothing but this scene
        this.message(opts.payload, 'initialize', p.initialScene);
        return bridge.initialize(opts);
      },
      resume: opts => {
        const p = JSON.parse(opts.payload) as { snapshot: SceneSnapshot };
        this.message(opts.payload, 'resume', p.snapshot);
        return bridge.resume(opts);
      },
      postDirect: json => {
        const m = JSON.parse(json) as { kind: string; transaction?: SceneTransaction };
        this.message(json, m.kind, m.transaction?.replace);
        bridge.postDirect(json);
      },
    };
  }

  begin(label: string): void {
    this.current = {
      label,
      messages: 0,
      bytes: 0,
      maxMessageBytes: 0,
      updates: 0,
      contextCommits: 0,
      cameraMessages: 0,
      channels: {},
      catalogSides: 0,
      catalogBytes: 0,
      selectionBytes: 0,
      geometryBytes: 0,
      unchangedEmissions: 0,
      unchangedBytes: 0,
      serializeMs: 0,
      jsMs: 0,
      counters: {},
    };
    this.traceFrom = this.clock;
  }

  end(): InteractionMeasure {
    const m = this.current;
    if (!m) throw new Error('BridgeMeter.end without begin');
    this.current = null;
    m.serializeMs = this.trace
      .records()
      .filter(r => r.t > this.traceFrom && r.dir === 'out')
      .reduce((s, r) => s + (r.serializeMs ?? 0), 0);
    this.log.push(m);
    return m;
  }

  /**
   * One interaction: run `action`, let the presenter's queued context flush (a microtask), and count what crossed. `counters` is sampled
   * before and after (the host's `perfCounters`, for instance).
   */
  async measure(label: string, action: () => void | Promise<void>, counters?: () => Record<string, number>): Promise<InteractionMeasure> {
    const before = counters?.() ?? {};
    this.begin(label);
    const t0 = this.now();
    await action();
    for (let i = 0; i < 4; i++) await Promise.resolve();
    const jsMs = this.now() - t0;
    const m = this.end();
    m.jsMs = jsMs;
    const after = counters?.() ?? {};
    for (const k of Object.keys(after)) m.counters[k] = (after[k] ?? 0) - (before[k] ?? 0);
    return m;
  }

  private message(json: string, kind: string, replace: SceneTransaction['replace'] | undefined): void {
    const m = this.current;
    const bytes = utf8Bytes(json);
    if (m) {
      m.messages++;
      m.bytes += bytes;
      m.maxMessageBytes = Math.max(m.maxMessageBytes, bytes);
      if (kind === 'update') m.updates++;
      if (kind === 'requestCamera' || kind === 'cancelCamera') m.cameraMessages++;
      if (kind === 'update' && replace?.context) m.contextCommits++;
    }
    if (!replace) return;
    for (const [part, value] of Object.entries(replace)) {
      if (value === undefined || part === 'contextEpoch') continue;
      if (part === 'context') {
        // A snapshot's context is whole (an optional part absent is none); a transaction's carries only the parts it replaces (§19 C1).
        const ctx = value as Partial<TransitContext>;
        for (const sub of CONTEXT_PARTS) if (kind !== 'update' || ctx[sub]) this.channel(`context.${sub}`, ctx[sub] ?? [], m);
        for (const s of ctx.stops ?? [])
          if (isCatalogSide(s) && m) {
            m.catalogSides++;
            m.catalogBytes += utf8Bytes(JSON.stringify(s)) + 1;
          }
      } else if (part === 'fleet') {
        const fleet = value as SceneSnapshot['fleet'];
        this.channel('fleet.tracks', fleet.tracks, m);
        // Paths are delivered once per generation, not held as one list: an absent or empty list is no emission.
        if (fleet.paths?.length) this.channel('fleet.paths', fleet.paths, m, false);
      } else {
        this.channel(part, value, m);
      }
    }
  }

  private channel(name: string, value: unknown, m: InteractionMeasure | null, held = true): void {
    const json = JSON.stringify(value);
    const same = held && this.held.get(name) === json;
    if (held) this.held.set(name, json);
    if (!m) return;
    const c = (m.channels[name] ??= emptyChannel());
    const bytes = utf8Bytes(json);
    c.commits++;
    c.bytes += bytes;
    c.items += Array.isArray(value) ? value.length : 1;
    if (name === 'context.stops' || name === 'context.routeStops' || name === 'context.callouts') m.selectionBytes += bytes;
    if (name === 'context.routes' || name === 'context.highlights') m.geometryBytes += bytes;
    if (same) {
      c.unchanged++;
      c.unchangedBytes += bytes;
      m.unchangedEmissions++;
      m.unchangedBytes += bytes;
    }
  }
}
