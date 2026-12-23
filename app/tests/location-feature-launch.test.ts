import { describe, expect, it } from 'vitest';
import { LaunchView } from '../src/features/location/launch';
import { LAUNCH_REFINE_MS } from '../src/core/launch';

function setup(o: { busy?: boolean; view?: { lat: number; lon: number; zoom: number }; covered?: boolean } = {}) {
  let now = 1_000_000;
  const centred: { lat: number; lon: number }[] = [];
  const v = new LaunchView({
    busy: () => !!o.busy,
    view: () => o.view ?? { lat: 25.0, lon: 121.0, zoom: 12 },
    inCoverage: () => o.covered ?? true,
    centre: at => centred.push(at),
    now: () => now,
  });
  return { v, centred, tick: (ms: number) => (now += ms), now: () => now };
}
const here = { lat: 25.05, lon: 121.52 };

describe('LaunchView', () => {
  it('a good fix centres once and settles', () => {
    const t = setup();
    t.v.fix({ ...here, accuracy: 20 });
    expect(t.centred).toEqual([here]);
    expect(t.v.pending).toBe(false);
    t.v.fix({ lat: 25.1, lon: 121.6, accuracy: 20 });
    expect(t.centred).toHaveLength(1);
  });
  it('a coarse fix previews and keeps waiting; a near one does not move it again; it expires after the refine window', () => {
    const t = setup();
    t.v.fix({ ...here, accuracy: 900 });
    expect(t.centred).toEqual([here]);
    expect(t.v.pending).toBe(true);
    t.v.fix({ lat: here.lat + 0.0001, lon: here.lon, accuracy: 900 });
    expect(t.centred).toHaveLength(1);
    t.tick(LAUNCH_REFINE_MS + 1);
    t.v.fix({ lat: here.lat + 0.005, lon: here.lon, accuracy: 900 });
    expect(t.centred).toHaveLength(1);
    expect(t.v.pending).toBe(false);
  });
  it('opened in another city: the saved position never settles, and the first real fix there moves the map, however late', () => {
    for (const lateMs of [1000, LAUNCH_REFINE_MS + 5000]) {
      const t = setup();
      t.v.fix({ ...here, accuracy: 10, takenAt: t.now() - 5000, saved: true });
      expect(t.v.pending).toBe(true);
      t.tick(lateMs);
      const taichung = { lat: 24.162, lon: 120.6483 };
      t.v.fix({ ...taichung, accuracy: 15, takenAt: t.now() });
      expect(t.centred).toEqual([here, taichung]);
      expect(t.v.pending).toBe(false);
    }
  });
  it('in another city, someone already using the app keeps the map where it is', () => {
    const t = setup();
    t.v.fix({ ...here, accuracy: 10, saved: true });
    t.v.stop();
    t.v.fix({ lat: 24.162, lon: 120.6483, accuracy: 15 });
    expect(t.centred).toEqual([here]);
  });
  it('a stop or route already open ends launch without moving', () => {
    const t = setup({ busy: true });
    t.v.fix({ ...here, accuracy: 20 });
    expect(t.centred).toEqual([]);
    expect(t.v.pending).toBe(false);
  });
  it('knows whether anyone has used the app, also once it has centred by itself', () => {
    const t = setup();
    t.v.fix({ ...here, accuracy: 20 });
    expect([t.v.pending, t.v.used]).toEqual([false, false]);
    t.v.stop();
    expect(t.v.used).toBe(true);
  });
  it('stop() ends it', () => {
    const t = setup();
    t.v.stop();
    t.v.fix({ ...here, accuracy: 20 });
    expect(t.centred).toEqual([]);
  });
  it('leaves a map already showing you, and never centres outside coverage', () => {
    const shown = setup({ view: { ...here, zoom: 15 } });
    shown.v.fix({ ...here, accuracy: 20 });
    expect(shown.centred).toEqual([]);
    const far = setup({ covered: false });
    far.v.fix({ ...here, accuracy: 20 });
    expect(far.centred).toEqual([]);
    expect(far.v.pending).toBe(false);
  });
  it('startFrom: a provisional fix near the saved view waits', () => {
    const t = setup();
    t.v.startFrom(here);
    t.v.fix({ lat: here.lat + 0.0001, lon: here.lon, accuracy: 900 });
    expect(t.centred).toEqual([]);
    expect(t.v.pending).toBe(true);
  });
});
