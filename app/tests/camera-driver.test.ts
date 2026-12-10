// The camera half of the native map host (renderer-host/camera-driver.ts) through its deps: a fake presenter that records commands.
import { describe, expect, it } from 'vitest';
import { CameraDriver, type CameraPresenter } from '../src/renderer-host/camera-driver';
import type { CameraAxes, CameraOutcome, Insets } from '../src/renderer-api';
import type { Camera, SceneFrame } from '../src/core/scene';

function setup(o: { continuous?: boolean } = {}) {
  const sent: string[] = [];
  let seq = 0;
  let current: CameraAxes = { center: [121.5, 25], zoom: 15, bearingDeg: 0, tilt: 'flat' };
  /** A renderer that reports each command's end inside the send (the bridge answering synchronously). */
  let inside: CameraOutcome | null = null;
  const presenter = {
    moveCamera: (axes: Partial<CameraAxes>, m: { source: string; durationMs?: number; framingInsets?: Insets; continues?: boolean }) => {
      const id = `m${++seq}`;
      sent.push(
        `${id} move z=${axes.zoom} ${o.continuous ? `b=${axes.bearingDeg} ` : ''}${m.source} ${m.durationMs ?? '-'}ms top=${m.framingInsets?.top}${m.continues ? ' continues' : ''}`,
      );
      if (inside) cam.commandEnded(id, inside);
      return id;
    },
    fitCamera: () => {
      const id = `f${++seq}`;
      sent.push(`${id} fit`);
      return id;
    },
    cancelActiveCamera: () => void sent.push('cancel'),
    get currentCamera() {
      return current;
    },
    continuousCamera: !!o.continuous,
  } as unknown as CameraPresenter;
  let insets: Insets = { top: 0, right: 0, bottom: 0, left: 0 };
  const insetLog: number[] = [];
  let now = 0;
  const cam = new CameraDriver({
    presenter: () => presenter,
    insets: () => insets,
    setInsets: i => {
      if (i.top !== insets.top) insetLog.push(i.top);
      insets = i;
    },
    now: () => now,
  });
  return {
    cam,
    sent,
    insetLog,
    setCurrent: (c: CameraAxes) => (current = c),
    tick: (ms: number) => (now += ms),
    endInside: (o: CameraOutcome) => (inside = o),
  };
}

const frame = (zoom: number, top = 100): SceneFrame => ({
  camera: { center: [121.5, 25], zoom, pitch: 0, bearing: 0 } as Camera,
  paddingTop: top,
  paddingBottom: 0,
  paddingLeft: 0,
  paddingRight: 0,
  sheetTranslateY: 0,
  channels: { stylized: 0, markers: 1, buildings: 0, labels: 1 },
});

describe('CameraDriver', () => {
  it('sends a frame only when its camera or band changed', () => {
    const { cam, sent } = setup();
    cam.apply(frame(16));
    cam.apply(frame(16));
    expect(sent).toEqual(['m1 move z=16 selection 0ms top=100']);
    cam.apply(frame(16, 200)); // a new band re-frames the same camera
    cam.apply(frame(17, 200));
    expect(sent.slice(1)).toEqual(['m2 move z=16 selection 0ms top=200', 'm3 move z=17 selection 0ms top=200']);
  });

  it('while a gesture owns the camera, a frame moves only the band; after a stop, an equal frame is sent again', () => {
    const { cam, sent, insetLog } = setup();
    cam.apply(frame(16));
    cam.gestureStarted();
    cam.apply(frame(18, 150));
    expect(sent).toHaveLength(1);
    expect(insetLog).toEqual([100, 150]);
    cam.gestureEnded();
    cam.apply(frame(18, 150));
    cam.stopCamera();
    cam.apply(frame(18, 150));
    expect(sent.slice(1)).toEqual(['m2 move z=18 selection 0ms top=150', 'cancel', 'm3 move z=18 selection 0ms top=150']);
  });

  it('defers frames behind an animated transition and applies the latest when it ends', () => {
    const { cam, sent } = setup();
    let ended = 0;
    cam.animateCamera(frame(16), 400, () => ended++);
    cam.apply(frame(17));
    cam.apply(frame(18));
    expect(sent).toEqual(['m1 move z=16 selection 400ms top=100']);
    cam.commandEnded('m1');
    expect(ended).toBe(1);
    expect(sent.slice(1)).toEqual(['m2 move z=18 selection 0ms top=100']);
  });

  it('after a Smart Follow fit, keeps the fitted camera and takes only the deferred frame band', () => {
    const { cam, sent, setCurrent } = setup();
    const fitted: Camera[] = [];
    const id = cam.fitRide(
      [[121.5, 25]],
      { bearingDeg: 0, tilted: false, zoomRange: { min: 14, max: 18 }, marginPt: 20, durationMs: 600 },
      c => void fitted.push(c),
    );
    expect(id).toBe('f1');
    cam.apply(frame(12, 300)); // carries the camera from before the fit
    setCurrent({ center: [121.6, 25.1], zoom: 17.5, bearingDeg: 30, tilt: 'flat' });
    cam.commandEnded('f1');
    expect(fitted.map(c => c.zoom)).toEqual([17.5]);
    expect(sent.slice(1)).toEqual(['m2 move z=17.5 smartFollow 0ms top=300']);
    // The fitted camera is now the commanded one: the same frame afterwards sends nothing.
    cam.apply({ ...frame(17.5, 300), camera: { center: [121.6, 25.1], zoom: 17.5, pitch: 0, bearing: 30 } });
    expect(sent).toHaveLength(2);
  });

  it('chains eases sharing an id: one at a time, the latest target next; a chain whose end never comes is given up', () => {
    const { cam, sent, tick } = setup();
    cam.easeChained('compass', { bearing: 10 }, 300);
    cam.easeChained('compass', { bearing: 20 }, 300);
    cam.easeChained('compass', { zoom: 16 }, 250);
    expect(sent).toEqual(['m1 move z=15 selection 300ms top=0']);
    cam.commandEnded('m1');
    expect(sent.slice(1)).toEqual(['m2 move z=16 selection 250ms top=0']); // bearing 20 and zoom 16 merged
    tick(250 + 501);
    cam.easeChained('compass', { bearing: 40 }, 300);
    expect(sent).toHaveLength(3);
  });

  it('a renderer that carries on its camera gets every link at once, as a continuing command; each ends with its own outcome (#637 item 5)', async () => {
    const { cam, sent } = setup({ continuous: true });
    const outcomes: string[] = [];
    const turn = (b: number) => cam.easeChained('h', { bearing: b }, 150, o => outcomes.push(`${b}:${o}`));
    turn(10);
    turn(20);
    turn(30);
    expect(sent).toEqual([
      'm1 move z=15 b=10 selection 150ms top=0 continues',
      'm2 move z=15 b=20 selection 150ms top=0 continues',
      'm3 move z=15 b=30 selection 150ms top=0 continues',
    ]);
    cam.commandEnded('m1', 'superseded');
    cam.commandEnded('m2', 'superseded');
    cam.commandEnded('m3');
    await Promise.resolve();
    expect(outcomes).toEqual(['10:superseded', '20:superseded', '30:completed']);
  });

  it('ends every pending command when the renderer is replaced', () => {
    const { cam, sent } = setup();
    let ended = 0;
    cam.animateCamera(frame(16), 400, () => ended++);
    cam.easeChained('compass', { bearing: 10 }, 300);
    cam.rendererReplaced();
    expect(ended).toBe(1);
    cam.apply(frame(16)); // not deferred any more, and sent again (the new renderer's camera is unknown)
    expect(sent.at(-1)).toBe('m3 move z=16 selection 0ms top=100');
  });

  it('the camera director’s outcomes: a jump’s and an ease’s terminal event, rejected with no renderer, interrupted by a new renderer', async () => {
    const { cam } = setup();
    const jump = cam.whenEnded(cam.jumpTo({ zoom: 17 }));
    const ease = cam.whenEnded(cam.easeTo({ zoom: 16 }, 300));
    cam.commandEnded('m1');
    cam.commandEnded('m2', 'interrupted');
    expect(await Promise.all([jump, ease])).toEqual(['completed', 'interrupted']);
    expect(await cam.whenEnded(undefined)).toBe('rejected');
    const lost = cam.whenEnded(cam.easeTo({ zoom: 15 }, 300));
    cam.rendererReplaced();
    expect(await lost).toBe('interrupted');
  });

  it('a chained ease reports its own end; a waiting target replaced by a later one is dropped', () => {
    const { cam, sent } = setup();
    const outcomes: string[] = [];
    const turn = (b: number) => cam.easeChained('h', { bearing: b }, 150, o => outcomes.push(`${b}:${o}`));
    turn(10);
    turn(20);
    turn(30);
    cam.commandEnded('m1');
    expect(sent).toHaveLength(2); // 30 sent once 10 ended; 20 never
    cam.commandEnded('m2');
    expect(outcomes).toEqual(['10:completed', '30:completed']);
    turn(40);
    turn(50);
    cam.rendererReplaced();
    expect(outcomes.slice(2)).toEqual(['50:interrupted', '40:interrupted']);
  });

  it('stopCamera ends a chain: the waiting target is never sent, as MapLibre’s stop ends an easeId chain', () => {
    const { cam, sent } = setup();
    const outcomes: string[] = [];
    const turn = (b: number) => cam.easeChained('h', { bearing: b }, 150, o => outcomes.push(`${b}:${o}`));
    turn(10);
    turn(20);
    cam.stopCamera();
    expect(outcomes).toEqual(['20:interrupted']);
    cam.commandEnded('m1', 'interrupted');
    expect(sent).toEqual(['m1 move z=15 selection 150ms top=0', 'cancel']);
    expect(outcomes).toEqual(['20:interrupted', '10:interrupted']);
    turn(30); // a new chain starts at once
    expect(sent.at(-1)).toBe('m2 move z=15 selection 150ms top=0');
  });

  it('a chain link interrupted by a gesture (or rejected) ends the chain: its waiting target is not sent', () => {
    const { cam, sent } = setup();
    const outcomes: string[] = [];
    cam.easeChained('h', { bearing: 10 }, 150, o => outcomes.push(`10:${o}`));
    cam.easeChained('h', { bearing: 20 }, 150, o => outcomes.push(`20:${o}`));
    cam.commandEnded('m1', 'interrupted');
    expect(sent).toHaveLength(1);
    expect(outcomes).toEqual(['10:interrupted', '20:interrupted']);
  });

  it('an end the renderer reports inside the send is kept for whenEnded and for a chain; ends nobody waits for do not pile up', async () => {
    const { cam, sent, endInside } = setup();
    endInside('completed');
    expect(await cam.whenEnded(cam.jumpTo({ zoom: 17 }))).toBe('completed');
    const outcomes: string[] = [];
    cam.easeChained('h', { bearing: 10 }, 150, o => outcomes.push(`10:${o}`));
    expect(outcomes).toEqual(['10:completed']);
    cam.easeChained('h', { bearing: 20 }, 150, o => outcomes.push(`20:${o}`)); // the chain ended: sent at once
    expect(sent).toHaveLength(3);
    for (let i = 0; i < 50; i++) cam.apply(frame(10 + i / 10)); // scene frames' ends, nobody waiting
    expect((cam as unknown as { unclaimedEnds: Map<string, unknown> }).unclaimedEnds.size).toBeLessThanOrEqual(8);
  });

  it('a SceneController transition (animateCamera) ends with the renderer’s outcome, rejected with no renderer (step 3.5c)', () => {
    const { cam } = setup();
    const ends: (CameraOutcome | undefined)[] = [];
    cam.animateCamera(frame(16), 400, o => ends.push(o));
    cam.commandEnded('m1', 'interrupted');
    cam.animateCamera(frame(17), 400, o => ends.push(o));
    cam.commandEnded('m2');
    const none = new CameraDriver({
      presenter: () => null,
      insets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
      setInsets() {},
      now: () => 0,
    });
    none.animateCamera(frame(16), 400, o => ends.push(o));
    expect(ends).toEqual(['interrupted', 'completed', 'rejected']);
  });

  it('a transition whose end comes inside the send ends at once: its outcome given, frames no longer deferred (step 3.5c review)', () => {
    const { cam, sent, endInside } = setup();
    endInside('completed');
    const ends: CameraOutcome[] = [];
    cam.animateCamera(frame(16), 400, o => ends.push(o));
    expect(ends).toEqual(['completed']);
    cam.apply(frame(17));
    expect(sent.at(-1)).toMatch(/z=17/); // sent, not deferred behind a finished animation
  });

  it('dispose ends every command still waiting', async () => {
    const { cam } = setup();
    const lost = cam.whenEnded(cam.easeTo({ zoom: 15 }, 300));
    cam.dispose();
    expect(await lost).toBe('interrupted');
  });
});
