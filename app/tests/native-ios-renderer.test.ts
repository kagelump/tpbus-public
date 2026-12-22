import { describe, expect, it } from 'vitest';
import { RENDERER_PROTOCOL_VERSION, type RendererEvent } from '../src/renderer-api';
import { DRAG_TAP_MS, NativeIOSRenderer, themedPosting, withoutDragTaps } from '../src/renderers/native-ios-renderer';
import { THEMES } from '../src/core/theme';
import { cssColorRgba, NATIVE_CROSSING_LAYER } from '../src/renderers/native-theme-paints';
import { createWireMockBridge } from './fixtures/renderer/native-wire';
import { runRendererConformanceSuite } from './fixtures/renderer/conformance';
import { emptyScene, taipeiCamera, taipeiFleet } from './fixtures/renderer/scenes';

runRendererConformanceSuite('NativeIOSRenderer (typed wire bridge)', async (opts = {}) => {
  const { bridge, core } = createWireMockBridge({ maxCachedPaths: opts.maxCachedPaths });
  const renderer = new NativeIOSRenderer({ bridge, loadBaseStyleJson: async () => undefined });
  const events: RendererEvent[] = [];
  renderer.subscribe(e => events.push(e));
  await renderer.initialize({
    generation: opts.generation ?? 1,
    initialCamera: taipeiCamera,
    initialScene: opts.initialScene ?? emptyScene,
  });
  return {
    renderer,
    events,
    simulateGesture: (id, axes, next) => core.simulateGesture(id, axes, next),
    advanceClockMs: ms => core.advanceClockMs(ms),
    reanchorWallClock: epoch => core.reanchorWallClock(epoch),
    activeVehicleIds: () => core.activeVehicles().map(v => v.id),
    cachedPathIds: () => core.cachedPathIds(),
    actualCamera: () => core.actualCamera(),
    maxCachedPaths: opts.maxCachedPaths,
  };
});

describe('withoutDragTaps', () => {
  const ev = (kind: string, more = {}) => ({ kind, ...more }) as unknown as RendererEvent;
  const setup = () => {
    let t = 1000;
    const out: string[] = [];
    const send = withoutDragTaps(
      e => void out.push(e.kind),
      () => t,
    );
    return { out, send, wait: (ms: number) => void (t += ms) };
  };

  it('drops the tap a short drag also counts as: during the gesture or its glide, and just after it', () => {
    const { out, send, wait } = setup();
    send(ev('cameraGestureStarted'));
    send(ev('tap'));
    send(ev('cameraGestureEnded'));
    wait(DRAG_TAP_MS - 1);
    send(ev('tap'));
    expect(out).toEqual(['cameraGestureStarted', 'cameraGestureEnded']);
  });

  it('keeps a tap with no gesture, one of its own after a gesture, and one after a renderer that went away mid-gesture', () => {
    const { out, send, wait } = setup();
    send(ev('tap'));
    send(ev('cameraGestureStarted'));
    send(ev('cameraGestureEnded'));
    wait(DRAG_TAP_MS);
    send(ev('tap'));
    send(ev('cameraGestureStarted'));
    send(ev('status', { status: { phase: 'failed' } }));
    send(ev('tap'));
    // an instant camera command cuts the glide short, with no gesture end
    send(ev('cameraGestureStarted'));
    send(ev('cameraCommandEnded', { outcome: 'interrupted' }));
    send(ev('tap')); // still dragging: dropped
    send(ev('cameraCommandEnded', { outcome: 'completed' }));
    send(ev('tap'));
    expect(out.filter(k => k === 'tap')).toHaveLength(4);
  });
});

describe('NativeIOSRenderer bridge guards', () => {
  it('fails explicitly on native protocol version mismatch (hard cutover)', async () => {
    const { bridge } = createWireMockBridge({ protocolVersion: 999 });
    const renderer = new NativeIOSRenderer({ bridge, loadBaseStyleJson: async () => undefined });
    await expect(renderer.initialize({ generation: 1, initialCamera: taipeiCamera, initialScene: emptyScene })).rejects.toThrow(
      /protocol mismatch/i,
    );
  });

  it('automatically resyncs missing paths from its local generation path cache', async () => {
    const { bridge } = createWireMockBridge();
    const renderer = new NativeIOSRenderer({ bridge, loadBaseStyleJson: async () => undefined });
    const events: RendererEvent[] = [];
    renderer.subscribe(e => events.push(e));
    await renderer.initialize({ generation: 1, initialCamera: taipeiCamera, initialScene: emptyScene });

    const fleet = taipeiFleet(1);
    renderer.update({ generation: 1, revision: 1, replace: { fleet } });
    expect(events.at(-1)).toEqual({ kind: 'sceneApplied', generation: 1, revision: 1 });

    // Trigger resync of remembered path
    const ok = renderer.resyncMissingPaths([fleet.paths[0]!.ref]);
    expect(ok).toBe(true);
    expect(events.at(-1)).toEqual({ kind: 'sceneApplied', generation: 1, revision: 2 });
    await renderer.dispose();
  });
});

describe('NativeIOSRenderer local path memory', () => {
  it('stays bounded while keeping every path the current fleet uses', async () => {
    const posted: string[] = [];
    const renderer = new NativeIOSRenderer({
      bridge: {
        initialize: async () => ({
          protocolVersion: RENDERER_PROTOCOL_VERSION,
          closeUpVehicleQuads: true,
          tiltLevels: ['flat'],
          persistentOfflineBasemap: true,
        }),
        suspend: async () => {},
        resume: async () => {},
        dispose: async () => {},
        applyStyleConfig: async o => ({ accepted: true, clamped: false, effectiveJson: o.payload }),
        getDiagnostics: async () => ({}) as never,
        resetDiagnostics: async () => {},
        postDirect: json => posted.push(json),
        subscribeDirect: () => () => {},
      },
      loadBaseStyleJson: async () => undefined,
    });
    await renderer.initialize({ generation: 1, initialCamera: taipeiCamera, initialScene: emptyScene });
    const keep = taipeiFleet(1, { pathId: 'keep' });
    for (let i = 0; i < 600; i++) {
      const other = taipeiFleet(1, { pathId: `p${i}`, vehicleId: `tpe:b${i}` });
      renderer.update({
        generation: 1,
        revision: i + 1,
        replace: { fleet: { paths: [...keep.paths, ...other.paths], tracks: [...keep.tracks, ...other.tracks] } },
      });
    }
    const cache = (renderer as unknown as { pathCache: Map<string, unknown> }).pathCache;
    expect(cache.size).toBeLessThanOrEqual(NativeIOSRenderer.MAX_REMEMBERED_PATHS);
    expect(cache.has('keep')).toBe(true);
    expect(cache.has('p599')).toBe(true);
    expect(cache.has('p0')).toBe(false);
    await renderer.dispose();
  });
});

describe('themedPosting', () => {
  it("sends the zebra crossings' colour in the map theme with the base map's", async () => {
    const sent: { kind: string; paints: unknown[][] }[] = [];
    const style = { layers: [{ id: 'background', type: 'background', paint: { 'background-color': '#fff' } }] };
    const theme = themedPosting(
      json => sent.push(JSON.parse(json)),
      async () => style,
    );
    theme.follow({ theme: 'classic', stopTheme: 'sage' } as never);
    await new Promise(r => setTimeout(r, 0));
    expect(sent).toHaveLength(1);
    expect(sent[0]!.paints.at(-1)).toEqual([NATIVE_CROSSING_LAYER, 'line-color', ...cssColorRgba(THEMES.classic.marks.zebra)!]);
  });
});
