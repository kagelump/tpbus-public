import { describe, expect, it, vi } from 'vitest';
import type { CameraSnapshot, MapFrame, SearchFrame, StopFrame } from '../src/core/navigation';
import { Router, type Screen, type ScreenKind } from '../src/shell/router';

// shell/router (step 1.5a): the one writer of the history, the mounted screen, the epoch and the deferred close.
const cam = (lon = 121.5, lat = 25.03): CameraSnapshot => ({ center: [lon, lat], zoom: 16, pitch: 0, bearing: 0 });
const map = (c = cam()): MapFrame => ({ kind: 'map', camera: c });
const stop = (placeId: string): StopFrame => ({
  kind: 'stop',
  placeId,
  locationId: `${placeId}-1`,
  camera: cam(121.51, 25.031),
  freeCamera: cam(),
  detent: 'half',
  cardsScrollTop: 0,
  cardsScrollLeft: 0,
});
const search = (query: string): SearchFrame => ({
  kind: 'search',
  query,
  camera: cam(),
  resultsScrollTop: 0,
  resultsScrollLeft: 0,
});

describe('router', () => {
  it('starts at its root frame, mounted, at epoch 0', () => {
    const r = new Router(map());
    expect(r.nav.current).toEqual(map());
    expect(r.nav.stack).toEqual([]);
    expect(r.mounted).toBe('map');
    expect(r.epoch).toBe(0);
  });

  it('push, replace, back and closeToMap apply core/navigation', () => {
    const r = new Router(map());
    r.push(stop('a'));
    r.push(search('307'));
    expect(r.nav.current.kind).toBe('search');
    expect(r.nav.stack.map(f => f.kind)).toEqual(['map', 'stop']);
    r.replace(stop('b'));
    expect(r.nav.current).toMatchObject({ kind: 'stop', placeId: 'b' });
    expect(r.nav.stack).toHaveLength(2);
    expect(r.back()).toMatchObject({ changed: true });
    expect(r.nav.current).toMatchObject({ kind: 'stop', placeId: 'a' });
    r.closeToMap(cam(121.6, 25.1));
    expect(r.nav).toEqual({ current: map(cam(121.6, 25.1)), stack: [] });
  });

  it('back at the root changes nothing and says so', () => {
    const r = new Router(map());
    const before = r.nav;
    expect(r.back()).toEqual({ state: before, changed: false });
    expect(r.nav).toBe(before);
  });

  it('update changes the current frame in place; patch only a frame of its kind', () => {
    const r = new Router(map());
    r.push(search('2'));
    r.update(f => (f.kind === 'map' || f.kind === 'search' ? { ...f, camera: cam(1, 2) } : f));
    expect(r.nav.current.camera).toEqual(cam(1, 2));
    r.patch('search', f => ({ ...f, resultsScrollTop: 40 }));
    expect(r.nav.current).toMatchObject({ resultsScrollTop: 40 });
    const before = r.nav.current;
    r.patch('route', f => ({ ...f, detent: 'full' })); // not a route: untouched
    expect(r.nav.current).toEqual(before);
    expect(r.nav.stack).toHaveLength(1);
  });

  it('the epoch moves only when bumped; isCurrent compares with it', () => {
    const r = new Router(map());
    r.push(stop('a'));
    r.mount('stop');
    expect(r.epoch).toBe(0); // a transition bumps it where main.ts always did, not inside push
    const e = r.bumpEpoch();
    expect(e).toBe(1);
    expect(r.isCurrent(1)).toBe(true);
    r.bumpEpoch();
    expect(r.isCurrent(e)).toBe(false);
  });

  it('publishes every write as one store, and a no-op mount does not notify', () => {
    const r = new Router(map());
    const seen: string[] = [];
    r.state.subscribe(s => seen.push(`${s.nav.current.kind}/${s.mounted}/${s.epoch}`));
    r.push(stop('a'));
    r.bumpEpoch();
    r.mount('stop');
    r.mount('stop');
    expect(seen).toEqual(['stop/map/0', 'stop/map/1', 'stop/stop/1']);
  });

  it('a subscriber sees the new current frame right after every kind of history write (bootstrap.ts mirrors `route` this way)', () => {
    const r = new Router(map());
    const seen: boolean[] = [];
    r.state.subscribe(s => seen.push(s.nav.current === r.nav.current));
    const writes: (() => unknown)[] = [
      () => r.push(stop('a')),
      () => r.replace(stop('b')),
      () => r.update(f => f), // even an update that returns the frame unchanged notifies
      () => r.patch('stop', f => ({ ...f, detent: 'full' })),
      () => r.push(search('5')),
      () => r.back(),
      () => r.closeToMap(cam(1, 2)),
      () => r.reset(map()),
    ];
    for (const w of writes) {
      const before = seen.length;
      w();
      expect(seen.length).toBe(before + 1);
      expect(seen.at(-1)).toBe(true);
    }
  });

  describe('screens', () => {
    const recorder = () => {
      const calls: string[] = [];
      const screen = <K extends ScreenKind>(kind: K): Screen<K> => ({
        kind,
        mount: (frame, reason, o) =>
          void calls.push(`${frame.kind}:${reason}${o.detail ? ':detail' : ''}${o.stageCardMotion ? ':staged' : ''}`),
      });
      return { calls, screens: { map: screen('map'), search: screen('search'), stop: screen('stop'), route: screen('route') } };
    };

    it("show calls the frame's own screen with the reason and options, and nothing else", () => {
      const r = new Router(map());
      const { calls, screens } = recorder();
      r.register(screens);
      r.push(stop('a'));
      r.show(r.nav.current, 'navigate');
      r.show(search('7'), 'back'); // a frame not yet in the history (the direction switch shows one before replacing)
      r.show(map(), 'close', { stageCardMotion: true });
      expect(calls).toEqual(['stop:navigate', 'search:back', 'map:close:staged']);
      expect(r.nav.current.kind).toBe('stop'); // showing writes no history; the screen does
    });

    it('show bumps the epoch first, and unmounts the screen last shown only when another kind is shown', () => {
      const r = new Router(map());
      const log: string[] = [];
      const s = <K extends ScreenKind>(kind: K, left?: string): Screen<K> => ({
        kind,
        mount: (f, reason, _o, ctx) => void log.push(`mount ${f.kind} e${ctx.epoch} from ${ctx.from} left ${String(ctx.left)}`),
        ...(left !== undefined ? { capture: () => left } : {}),
        unmount: (next, ctx) => void log.push(`unmount ${kind} → ${next.kind} e${ctx.epoch}`),
      });
      r.register({ map: s('map'), search: s('search'), stop: s('stop', 'side-1'), route: s('route') });
      r.show(stop('a'), 'navigate');
      r.show(stop('b'), 'navigate'); // same kind: an in-place change, nothing unmounts
      r.show(map(), 'back');
      r.mount('search'); // a hand-flipped mount (a typed search) is not a shown screen
      r.show(map(), 'refresh');
      expect(log).toEqual([
        'unmount map → stop e1',
        'mount stop e1 from map left undefined',
        'mount stop e2 from stop left side-1',
        'unmount stop → map e3',
        'mount map e3 from stop left side-1',
        'mount map e4 from map left undefined',
      ]);
      expect(r.epoch).toBe(4);
      expect(r.showing).toBe('map');
    });

    it('a screen that redirects from its mount is unmounted in turn, and the epoch moves twice', () => {
      const r = new Router(map());
      const log: string[] = [];
      const plain = <K extends ScreenKind>(kind: K): Screen<K> => ({
        kind,
        mount: f => void log.push(`mount ${f.kind}`),
        unmount: next => void log.push(`unmount ${kind} → ${next.kind}`),
      });
      r.register({
        map: plain('map'),
        search: plain('search'),
        route: plain('route'),
        stop: {
          kind: 'stop',
          mount: () => {
            log.push('mount stop (no data)');
            r.closeToMap(cam());
            r.show(r.nav.current, 'refresh');
          },
          unmount: next => void log.push(`unmount stop → ${next.kind}`),
        },
      });
      r.push(stop('gone'));
      r.show(r.nav.current, 'navigate');
      expect(log).toEqual(['unmount map → stop', 'mount stop (no data)', 'unmount stop → map', 'mount map']);
      expect(r.epoch).toBe(2);
      expect(r.nav.current.kind).toBe('map');
    });

    it('a redirect passes on what the screen before it captured when the half-mounted screen captures nothing', () => {
      const r = new Router(map());
      const lefts: unknown[] = [];
      r.register({
        map: { kind: 'map', mount: (_f, _r, _o, ctx) => void lefts.push(ctx.left) },
        search: { kind: 'search', mount: () => {} },
        stop: { kind: 'stop', mount: () => {}, capture: () => 'side-1' },
        route: {
          kind: 'route',
          mount: () => {
            r.closeToMap(cam()); // its data is gone
            r.show(r.nav.current, 'back');
          },
        },
      });
      r.show(stop('a'), 'navigate');
      r.show(map(), 'refresh'); // a plain show from a stop: its own capture
      r.show(stop('b'), 'navigate');
      r.show({ kind: 'route', routeId: 'x' } as never, 'back'); // stop → route (no data) → map
      r.show(map(), 'refresh'); // nothing captured, no redirect running
      expect(lefts).toEqual(['side-1', 'side-1', undefined]);
    });

    it('refuses a second registration, a mislabelled screen and a show before registration', () => {
      const r = new Router(map());
      expect(() => r.show(map(), 'refresh')).toThrow(/no screens/);
      const { screens } = recorder();
      expect(() => new Router(map()).register({ ...screens, stop: screens.map } as never)).toThrow(/says it is 'map'/);
      r.register(screens);
      expect(() => r.register(screens)).toThrow(/already/);
    });
  });

  describe('deferred close', () => {
    const timers = () => {
      const pending: (() => void)[] = [];
      const cancels = vi.fn();
      const schedule = (run: () => void) => {
        pending.push(run);
        return cancels;
      };
      return { pending, cancels, schedule };
    };

    it('finishes once when its timer fires', () => {
      const r = new Router(map());
      const t = timers(),
        finish = vi.fn(() => expect(r.closing).toBe(false)); // already cleared when finish runs, as `pendingClose = null` was
      r.deferClose(finish, t.schedule);
      expect(r.closing).toBe(true);
      t.pending[0]!();
      expect(finish).toHaveBeenCalledTimes(1);
      expect(r.closing).toBe(false);
      r.flushClose(); // nothing left to flush
      expect(finish).toHaveBeenCalledTimes(1);
    });

    it('a navigation flushes it first: the timer is cancelled and finish runs now, once', () => {
      const r = new Router(map());
      const t = timers(),
        finish = vi.fn();
      r.deferClose(finish, t.schedule);
      r.flushClose();
      expect(t.cancels).toHaveBeenCalledTimes(1);
      expect(finish).toHaveBeenCalledTimes(1);
      t.pending[0]!(); // a timer that fires anyway does nothing
      expect(finish).toHaveBeenCalledTimes(1);
    });

    it('a new deferred close flushes the earlier one before taking its slot', () => {
      const r = new Router(map());
      const t = timers(),
        order: string[] = [];
      r.deferClose(() => order.push('first'), t.schedule);
      r.deferClose(() => order.push('second'), t.schedule);
      expect(order).toEqual(['first']);
      expect(r.closing).toBe(true);
      t.pending[1]!();
      expect(order).toEqual(['first', 'second']);
    });

    it('a flush from inside finish (the close navigates) does not run it again', () => {
      const r = new Router(map());
      const t = timers();
      let runs = 0;
      r.deferClose(() => {
        runs++;
        r.flushClose();
      }, t.schedule);
      r.flushClose();
      expect(runs).toBe(1);
    });
  });
});
