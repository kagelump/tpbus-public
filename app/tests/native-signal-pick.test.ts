// @vitest-environment happy-dom
// A tapped signal head on the native map opens its card: NativeSignalCoordinator's `open`, `repick` and `select`
// (renderer-host/signal-coordinator.ts) on a made-up two-stage controller, and the app's binding of the host's `onSignalTap` (app/platform.ts).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NativeSignalCoordinator, type NativeSignalPick, type SignalHost } from '../src/renderer-host/signal-coordinator';
import type { DirBundle } from '../src/core/signals/direction';
import { Frame } from '../src/core/geometry/frame';
import { PolylinePath, RouteAnchor } from '../src/core/route-anchor';
import type { SignalHead } from '../src/renderer-api';
import type { PickedLight } from '../src/backends/gl-js/signal-layer';
import { withSignalCards } from '../src/app/platform';
import type { RendererMapHost } from '../src/renderer-host/renderer-map-host';

// The card reads a native pick as the GL map's picked light.
const _sameShape = (p: NativeSignalPick): PickedLight => p;
void _sameShape;

const junction = [121.56, 25.03] as const;
// One controller, two stages every 100 s: northbound straight on, then eastbound; each with an OSM road arm.
const bundle: DirBundle = {
  v: 1,
  timezone: 'Asia/Taipei',
  eps: 0,
  transitionCycles: 0,
  controllers: [
    {
      id: 'X1',
      n: 'Test  Rd /  Example St',
      lo: junction[0],
      la: junction[1],
      s: [[[1, 2, 3, 4, 5, 6, 7], [[0, '1']]]],
      p: { '1': ['A', 100, 0, [40, 5, 5, 40, 5, 5]] },
      o: {
        A: [
          [
            [0, 2, 1],
            [180, 2, 1],
          ],
          [
            [90, 2, 1],
            [270, 2, 1],
          ],
        ],
      },
      a: { '0': 'v', '90': 'v', '180': 'v', '270': 'v' },
      b: { '0': 0, '90': 90, '180': 180, '270': 270 },
    },
  ],
};

function setup(deps: { detail?: () => boolean; everywhere?: boolean } = {}, routeContext = true) {
  vi.useFakeTimers({
    now: Date.parse('2026-12-02T10:00:07+08:00'),
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
  });
  const pushes: (readonly SignalHead[])[] = [];
  const host: SignalHost = {
    pushSignals: h => void pushes.push(h),
    camera: () => ({ zoom: 17 }),
    visibleBounds: () => ({ west: junction[0] - 0.003, south: junction[1] - 0.003, east: junction[0] + 0.003, north: junction[1] + 0.003 }),
  };
  const signals = new NativeSignalCoordinator(host, { deviceNow: () => Date.now(), ...deps });
  signals.setDirBundle(bundle);
  signals.setRouteContext(routeContext);
  signals.setEnabled(true);
  const picks: NativeSignalPick[] = [];
  signals.onPick = p => picks.push(p);
  return { signals, pushes, picks };
}

describe('NativeSignalCoordinator signal cards', () => {
  afterEach(() => vi.useRealTimers());

  it('opens the card of a head it sent, focused on the approach the head stands for', () => {
    const { signals, pushes, picks } = setup();
    const heads = pushes.at(-1)!;
    expect(heads.length).toBeGreaterThan(1);
    const head = heads[1]!;
    signals.open(head.id);
    expect(picks).toHaveLength(1);
    const p = picks[0]!;
    expect(p).toMatchObject({ id: 'd:X1', kind: 'h', name: 'Test Rd / Example St', devices: ['X1'], lon: head.coordinate[0] });
    expect(p.dir.id).toBe('X1');
    expect(p.dir.views.length).toBe(heads.length); // every approach of the controller
    expect(p.dir.focus).not.toBeNull();
    expect(p.heading).toBe(head.bearingDeg); // the head's own approach
    signals.dispose();
  });

  it('opens nothing for a head it no longer sends', () => {
    const { signals, picks } = setup();
    signals.open('d:nope:0');
    signals.setEnabled(false);
    signals.open(`d:X1:0`);
    expect(picks).toEqual([]);
    signals.dispose();
  });

  it('re-describes the open card at each reconcile, until it closes', () => {
    const { signals, pushes, picks } = setup();
    const refreshed: (NativeSignalPick | null)[] = [];
    signals.setOnRefresh(() => refreshed.push(signals.repick()));
    expect(signals.repick()).toBeNull(); // no card open
    signals.open(pushes.at(-1)![0]!.id);
    const sent = pushes.length;
    vi.advanceTimersByTime(1000);
    expect(refreshed).toHaveLength(1); // every second while it is open, as the GL map's card
    expect(refreshed[0]!.dir.atMs).toBe(picks[0]!.dir.atMs + 1000);
    expect(pushes).toHaveLength(sent); // without resending the heads
    signals.select(null); // the card closed
    expect(signals.repick()).toBeNull();
    const n = refreshed.length;
    vi.advanceTimersByTime(2000);
    expect(refreshed).toHaveLength(n);
    signals.dispose();
  });

  it('closes an open card when the heads go', () => {
    const { signals, pushes } = setup();
    const refreshed: (NativeSignalPick | null)[] = [];
    signals.setOnRefresh(() => refreshed.push(signals.repick()));
    signals.open(pushes.at(-1)![0]!.id);
    signals.setRouteContext(false); // leaving the route view
    expect(refreshed.at(-1)).toBeNull(); // bootstrap.ts closes a card whose repick is null
    signals.dispose();
  });
});

describe('NativeSignalCoordinator for a signalDetail renderer (the web map)', () => {
  afterEach(() => vi.useRealTimers());

  it('sends each head with its look, and sends them again only when what they show changes', () => {
    const { signals, pushes } = setup({ detail: () => true });
    const heads = pushes.at(-1)!;
    expect(heads.length).toBe(4); // every approach, the red ones too
    for (const h of heads) expect(h.look?.ball.state).toMatch(/red|amber|green|unknown/);
    const sent = pushes.length;
    vi.advanceTimersByTime(3000); // evaluated every second; at 10:00:07 the first stage stays green until 10:00:40
    expect(pushes).toHaveLength(sent);
    vi.advanceTimersByTime(35_000); // past the change to amber
    expect(pushes.length).toBeGreaterThan(sent);
    signals.dispose();
  });

  it('a native renderer gets no look, and its heads are resent at each reconcile (3..30 s)', () => {
    const { signals, pushes } = setup();
    expect(pushes.at(-1)!.every(h => h.look === undefined)).toBe(true);
    const n = pushes.length;
    vi.advanceTimersByTime(30_000);
    expect(pushes.length).toBeGreaterThan(n);
    signals.dispose();
  });

  it('keeps no timer while the page is hidden, and reconciles when it shows again', () => {
    const { signals } = setup({ detail: () => true });
    const refresh = vi.spyOn(signals, 'refresh');
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    vi.advanceTimersByTime(1000); // the tick armed before hiding runs once, and arms no other
    const n = refresh.mock.calls.length;
    vi.advanceTimersByTime(60_000);
    expect(refresh.mock.calls.length).toBe(n);
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event('visibilitychange'));
    expect(refresh.mock.calls.length).toBe(n + 1);
    vi.advanceTimersByTime(1000);
    expect(refresh.mock.calls.length).toBe(n + 2); // ticking again
    hidden.mockRestore();
    signals.dispose();
  });

  it('shows the heads off the route view only when asked to (debug builds on the web map)', () => {
    const off = setup({ detail: () => true }, false);
    expect(off.pushes.at(-1) ?? []).toEqual([]);
    off.signals.dispose();
    vi.useRealTimers();
    const on = setup({ detail: () => true, everywhere: true }, false);
    expect(on.pushes.at(-1)!.length).toBeGreaterThan(0);
    on.signals.dispose();
  });

  it('tells which head has its card open (the web map rings it)', () => {
    const { signals, pushes } = setup({ detail: () => true });
    const selected: (string | null)[] = [];
    signals.onSelected = id => selected.push(id);
    const id = pushes.at(-1)![0]!.id;
    signals.open(id);
    signals.select(null);
    expect(selected).toEqual([id, null]);
    signals.dispose();
  });

  it('picks the heads in view again when the camera settles, not during a ride on a route', () => {
    const { signals, pushes } = setup();
    const n = pushes.length;
    signals.cameraSettled();
    expect(pushes.length).toBe(n + 1);
    expect(signals.features()!.filter(f => f.k === 'h').length).toBe(4);
    const frame = new Frame(junction[1], junction[0]);
    const path = new PolylinePath([
      { x: 0, y: -200 },
      { x: 0, y: 200 },
    ]);
    signals.setRide(true, { anchor: new RouteAnchor(path), frame });
    const riding = pushes.length;
    signals.cameraSettled(); // the ride's heads follow the bus, not the camera
    expect(pushes.length).toBe(riding);
    signals.dispose();
  });
});

describe('withSignalCards', () => {
  it("binds the host's signal taps to its signals' cards only where cards are shown", () => {
    const opened: string[] = [];
    const host = () => ({ onSignalTap: null, signals: { open: (id: string) => opened.push(id) } }) as unknown as RendererMapHost;
    expect(withSignalCards(host(), false).onSignalTap).toBeNull();
    const shown = withSignalCards(host(), true);
    shown.onSignalTap!('d:X1:0');
    expect(opened).toEqual(['d:X1:0']);
  });
});
