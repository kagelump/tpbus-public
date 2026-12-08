// The camera director (presentation/camera-director.ts, step 3.5b) through a fake port: owned axes only, reduced motion, chains, outcomes.
import { describe, expect, it } from 'vitest';
import {
  CameraDirector,
  EVERY_AXIS,
  ownedTarget,
  type CameraHostPort,
  type CameraIntent,
  type CameraMove,
  type CameraOutcome,
} from '../src/presentation/camera-director';

function setup(o: { reduced?: boolean; port?: boolean } = {}) {
  const moves: CameraMove[] = [];
  const ends: ((x: CameraOutcome) => void)[] = [];
  let stops = 0;
  let reduced = o.reduced ?? false;
  const port: CameraHostPort = {
    moveCamera: m => {
      moves.push(m);
      return new Promise(resolve => ends.push(resolve));
    },
    stopCamera: () => void stops++,
  };
  const director = new CameraDirector({ port: () => (o.port === false ? null : port), reduced: () => reduced });
  return {
    director,
    moves,
    ends,
    stops: () => stops,
    setReduced: (v: boolean) => (reduced = v),
  };
}

const ease = (over: Partial<CameraIntent> = {}): CameraIntent =>
  ({
    source: 'recenter',
    owns: EVERY_AXIS,
    target: { center: [121.5, 25], zoom: 16, pitch: 0, bearing: 0 },
    animation: 'ease',
    durationMs: 700,
    ...over,
  }) as CameraIntent;

describe('CameraDirector', () => {
  it('sends only the owned axes: the others stay as the camera has them', () => {
    const { director, moves } = setup();
    void director.request({
      source: 'reveal',
      owns: ['center'],
      target: { center: [121.5, 25], zoom: 18, pitch: 60, bearing: 30 },
      animation: 'ease',
      durationMs: 450,
    });
    void director.request({ source: 'heading', owns: ['bearing'], target: { bearing: 90, zoom: 3 }, animation: 'ease', durationMs: 150 });
    void director.request({ source: 'selection', owns: ['tilt', 'zoom'], target: { pitch: 60, zoom: 17 }, animation: 'instant' });
    expect(moves.map(m => m.target)).toEqual([{ center: [121.5, 25] }, { bearing: 90 }, { zoom: 17, pitch: 60 }]);
  });

  it('every axis: the whole camera, as an instant jump or an ease of its duration', () => {
    const { director, moves } = setup();
    void director.request({ ...ease(), animation: 'instant' } as CameraIntent);
    void director.request(ease());
    void director.request(ease({ durationMs: 0 } as Partial<CameraIntent>));
    expect(moves.map(m => [m.target, m.durationMs])).toEqual([
      [{ center: [121.5, 25], zoom: 16, pitch: 0, bearing: 0 }, null],
      [{ center: [121.5, 25], zoom: 16, pitch: 0, bearing: 0 }, 700],
      [{ center: [121.5, 25], zoom: 16, pitch: 0, bearing: 0 }, 0], // a 0 ms ease stays an ease (easeTo), not a jump
    ]);
  });

  it('reduced motion: an ease runs at once and is still an ease; an instant move is unchanged', () => {
    const { director, moves, setReduced } = setup({ reduced: true });
    void director.request(ease());
    void director.request({ ...ease(), animation: 'instant' } as CameraIntent);
    setReduced(false); // read at each request, as MapLibre reads it
    void director.request(ease());
    expect(moves.map(m => m.durationMs)).toEqual([0, null, 700]);
  });

  it('passes a chain, the easing and the person’s own moves on; every other move is the app’s', () => {
    const { director, moves } = setup();
    void director.request({
      source: 'heading',
      owns: ['bearing'],
      target: { bearing: 10 },
      animation: 'ease',
      durationMs: 150,
      easing: 'linear',
      chain: 'tpbus-heading',
    });
    void director.request({
      source: 'compass',
      owns: ['bearing'],
      target: { bearing: 0 },
      animation: 'ease',
      durationMs: 300,
      byUser: true,
    });
    void director.request(ease());
    expect(moves.map(({ source, easing, chain, byUser }) => ({ source, easing, chain, byUser }))).toEqual([
      { source: 'heading', easing: 'linear', chain: 'tpbus-heading', byUser: false },
      { source: 'compass', easing: undefined, chain: undefined, byUser: true },
      { source: 'recenter', easing: undefined, chain: undefined, byUser: false },
    ]);
  });

  it('a chained turn supersedes the one before it, and resolves with its own end', async () => {
    const { director, moves, ends } = setup();
    const turn = (b: number) =>
      director.request({ source: 'heading', owns: ['bearing'], target: { bearing: b }, animation: 'ease', durationMs: 150, chain: 'h' });
    const a = turn(10),
      b = turn(20),
      c = turn(30);
    expect(moves.map(m => [m.chain, m.target.bearing])).toEqual([
      ['h', 10],
      ['h', 20],
      ['h', 30],
    ]);
    ends[2]!('completed');
    ends[0]!('completed'); // the port's late word on a superseded move changes nothing
    expect(await Promise.all([a, b, c])).toEqual(['superseded', 'superseded', 'completed']);
  });

  it('outcomes: the port’s own, a newer request’s supersession, stop’s interruption', async () => {
    const { director, ends, stops } = setup();
    const a = director.request(ease());
    ends[0]!('interrupted'); // a gesture took the camera
    expect(await a).toBe('interrupted');
    const b = director.request(ease());
    director.stop();
    expect(stops()).toBe(1);
    expect(await b).toBe('interrupted');
    director.stop(); // nothing in flight: still stops the map (Back cancels whatever moves)
    expect(stops()).toBe(2);
    const c = director.request(ease());
    ends[2]!('completed');
    expect(await c).toBe('completed');
  });

  it('rejects without a port, an owned axis without a value, or no axes; never throws', async () => {
    expect(await setup({ port: false }).director.request(ease())).toBe('rejected');
    const { director, moves } = setup();
    expect(await director.request(ease({ owns: ['zoom'], target: { center: [1, 2] } }))).toBe('rejected');
    expect(await director.request(ease({ owns: ['zoom'], target: { zoom: NaN } }))).toBe('rejected');
    expect(await director.request(ease({ owns: ['center'], target: { center: [NaN, 2] } }))).toBe('rejected');
    expect(await director.request(ease({ owns: [] }))).toBe('rejected');
    expect(moves).toEqual([]);
    const throwing = new CameraDirector({
      port: () => ({
        moveCamera: () => {
          throw new Error('no map');
        },
        stopCamera: () => {},
      }),
      reduced: () => false,
    });
    expect(await throwing.request(ease())).toBe('rejected');
    const failing = new CameraDirector({
      port: () => ({ moveCamera: () => Promise.reject(new Error('lost')), stopCamera: () => {} }),
      reduced: () => false,
    });
    expect(await failing.request(ease())).toBe('rejected');
  });

  it('ownedTarget copies the centre, so a later change to the caller’s array does not move the target', () => {
    const center: [number, number] = [121.5, 25];
    const t = ownedTarget(['center'], { center });
    center[0] = 0;
    expect(t).toEqual({ center: [121.5, 25] });
  });
});
