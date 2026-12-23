import { describe, expect, it } from 'vitest';
import { HOME_RERANK_M } from '../src/core/zero-state';
import { RETURN_AWAY_MS, RETURN_NEAR_M, RETURN_WAIT_MS } from '../src/core/launch-return';
import { store } from '../src/core/store';
import { watchReturns } from '../src/features/location/return';
import type { DeviceFix, LocationState } from '../src/ports/location';
import { Channel } from '../src/shell/events';

const TAIPEI = { lat: 25.0478, lon: 121.517 },
  TAICHUNG = { lat: 24.162, lon: 120.6483 };
const km = (at: { lat: number; lon: number }, n: number) => ({ lat: at.lat + n / 111.2, lon: at.lon });

function setup(o: { source?: DeviceFix['source']; map?: { lat: number; lon: number } } = {}) {
  let now = 1_000_000_000;
  const doc = Object.assign(new EventTarget(), { hidden: false });
  const fixOf = (at: { lat: number; lon: number }, over: Partial<DeviceFix> = {}): DeviceFix =>
    ({ ...at, accuracyM: 10, takenAt: now, courseDeg: null, source: 'watch', ...over }) as DeviceFix;
  const location = store<LocationState>({
    fix: fixOf(TAIPEI, { source: o.source ?? 'watch' }),
    heading: null,
    permission: 'granted',
    watching: true,
  });
  const touched = new Channel<[]>();
  const app = { bare: true, launch: { pending: false, used: true }, following: false, covered: true, map: o.map ?? TAIPEI };
  const centred: unknown[] = [],
    ranked: unknown[] = [],
    said: string[] = [],
    region: string[] = []; // all the live region was given, the clearing too
  const stop = watchReturns(
    {
      location,
      touched,
      launch: app.launch,
      bare: () => app.bare,
      view: () => [app.map.lon, app.map.lat],
      following: () => app.following,
      inCoverage: () => app.covered,
      centre: at => centred.push(at),
      rankFrom: f => ranked.push(f),
      announce: t => {
        region.push(t);
        if (t) said.push(t);
      },
      lang: () => 'en',
      now: () => now,
    },
    doc as unknown as Document,
  );
  const show = (hidden: boolean) => {
    doc.hidden = hidden;
    doc.dispatchEvent(new Event('visibilitychange'));
  };
  const tick = (ms: number) => (now += ms);
  return {
    app,
    centred,
    ranked,
    said,
    region,
    touched,
    stop,
    tick,
    touch: (ev = 'pointerdown') => doc.dispatchEvent(new Event(ev)),
    leave: () => show(true),
    comeBack: () => show(false),
    away(ms = RETURN_AWAY_MS) {
      show(true);
      tick(ms);
      show(false);
    },
    fix: (at: { lat: number; lon: number }, over: Partial<DeviceFix> = {}) => location.set({ ...location.get(), fix: fixOf(at, over) }),
  };
}

describe('coming back to an app left open', () => {
  it('in another city: the map and the sheet go to the rider, once', () => {
    const t = setup();
    t.away();
    t.tick(3000);
    t.fix(TAICHUNG);
    expect(t.centred).toEqual([TAICHUNG]);
    expect(t.ranked).toEqual([{ ...TAICHUNG, accuracy: 10 }]);
    expect(t.said).toEqual(['Moved to your current location']);
    t.fix(km(TAICHUNG, 9));
    expect(t.centred).toHaveLength(1);
  });
  it('a map nobody touched goes with the sheet after any absence, near or far and however late, once', () => {
    expect(RETURN_NEAR_M).toBe(HOME_RERANK_M); // the sheet and the map move together
    for (const to of [TAICHUNG, km(TAIPEI, 0.2)]) {
      const t = setup();
      t.app.launch.used = false;
      t.away(90_000);
      t.tick(RETURN_WAIT_MS * 3);
      t.fix(to);
      expect(t.centred).toEqual([to]);
      expect(t.ranked).toEqual([{ ...to, accuracy: 10 }]);
      t.fix(km(to, 9));
      expect(t.centred).toHaveLength(1);
    }
  });
  it.each([
    ['still where the map is', (t: ReturnType<typeof setup>) => t.away(90_000), km(TAIPEI, 0.05)],
    ['touched before the position arrives', (t: ReturnType<typeof setup>) => (t.away(90_000), t.touch()), TAICHUNG],
    ['launch still centring by itself', (t: ReturnType<typeof setup>) => ((t.app.launch.pending = true), t.away(90_000)), TAICHUNG],
    ['never away', () => {}, TAICHUNG],
  ])('a map nobody touched stays: %s', (_what, before, to) => {
    const t = setup();
    t.app.launch.used = false;
    before(t);
    t.fix(to);
    expect(t.centred).toEqual([]);
  });
  it('the words are news again at the next return: the live region is cleared in between', () => {
    const t = setup();
    t.app.launch.used = false;
    t.away(90_000);
    t.fix(TAICHUNG);
    t.app.map = TAICHUNG;
    t.away(90_000);
    t.fix(TAIPEI);
    expect(t.region).toEqual(['', 'Moved to your current location', '', 'Moved to your current location']);
  });
  it('waits for a real position: a saved, old or coarse one decides nothing', () => {
    const t = setup();
    t.away();
    t.fix(TAICHUNG, { source: 'saved' });
    t.fix(TAICHUNG, { takenAt: 1_000_000_000 });
    t.fix(TAICHUNG, { accuracyM: 900 });
    expect(t.centred).toEqual([]);
    t.fix(TAICHUNG);
    expect(t.centred).toHaveLength(1);
  });
  it.each([
    ['away for less than half an hour', (t: ReturnType<typeof setup>) => t.away(RETURN_AWAY_MS - 1)],
    ['a touch before the position arrives', (t: ReturnType<typeof setup>) => (t.away(), t.touch())],
    ['a scroll wheel', (t: ReturnType<typeof setup>) => (t.away(), t.touch('wheel'))],
    ['a screen reader’s tap, only a click', (t: ReturnType<typeof setup>) => (t.away(), t.touch('click'))],
    ['a key', (t: ReturnType<typeof setup>) => (t.away(), t.touch('keydown'))],
    ['gone again before the position arrives', (t: ReturnType<typeof setup>) => (t.away(), t.leave())],
    ['a touch on a native map', (t: ReturnType<typeof setup>) => (t.away(), t.touched.emit())],
    ['something open', (t: ReturnType<typeof setup>) => ((t.app.bare = false), t.away())],
    ['a position that comes too late', (t: ReturnType<typeof setup>) => (t.away(), t.tick(RETURN_WAIT_MS + 1))],
    ['launch still centring by itself', (t: ReturnType<typeof setup>) => ((t.app.launch.pending = true), t.away())],
    ['outside the covered area', (t: ReturnType<typeof setup>) => ((t.app.covered = false), t.away())],
    ['no longer watching', (t: ReturnType<typeof setup>) => (t.stop(), t.away())],
  ])('the map stays: %s', (_what, before) => {
    const t = setup();
    before(t);
    t.fix(TAICHUNG);
    expect([t.centred, t.ranked, t.said]).toEqual([[], [], []]);
  });
  it('what was open on return keeps the map, also once it is closed', () => {
    const t = setup();
    t.app.bare = false;
    t.away();
    t.fix(TAICHUNG);
    t.app.bare = true;
    t.fix(TAICHUNG);
    expect(t.centred).toEqual([]);
  });
  it('a rider who did not travel keeps the other city they were looking at', () => {
    const t = setup({ map: TAICHUNG });
    t.away();
    t.fix(km(TAIPEI, 4.9));
    t.fix(km(TAIPEI, 6)); // decided already: moving about later is not a return
    expect(t.centred).toEqual([]);
  });
  it('a map already showing where they went stays as they left it', () => {
    const t = setup({ map: km(TAICHUNG, 3) });
    t.away();
    t.fix(TAICHUNG);
    expect([t.centred, t.ranked]).toEqual([[], []]);
  });
  it('with only a saved position before leaving, nothing says they travelled', () => {
    const t = setup({ source: 'saved' });
    t.away();
    t.fix(TAICHUNG);
    expect(t.centred).toEqual([]);
  });
  it('in 3D the map follows by itself: only the sheet is ranked again', () => {
    const t = setup();
    t.app.following = true;
    t.away();
    t.fix(TAICHUNG);
    expect(t.centred).toEqual([]);
    expect(t.ranked).toHaveLength(1);
  });
  it('a glance without a touch or a position does not count as a return', () => {
    const t = setup();
    t.away();
    t.tick(5000);
    t.away(60_000);
    t.fix(TAICHUNG);
    expect(t.centred).toEqual([TAICHUNG]);
  });
  it('a return that ran out is over: a short absence after it moves nothing', () => {
    const t = setup();
    t.away();
    t.tick(RETURN_WAIT_MS + 1);
    t.away(60_000);
    t.fix(TAICHUNG);
    expect(t.centred).toEqual([]);
  });
});
