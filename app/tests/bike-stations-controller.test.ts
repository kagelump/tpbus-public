import { describe, expect, it, vi } from 'vitest';
import { BikeStationsController, labelEms, type BikeStationsDeps } from '../src/features/bikes/controller';
import { parseBikeCatalog, type BikeStation } from '../src/core/bike-stations';
import type { BikeLiveTable } from '../src/core/bike-live';
import type { BikeCountsState, BikeStationsState } from '../src/renderer-api';

const catalog = parseBikeCatalog({
  snapshot: 's',
  license: 'l',
  stations: [
    ['TPE1', 121.5, 25.0, '甲', 'A', 10, '', ''],
    ['TPE2', 121.6, 25.2, '乙', 'B', 20, '', ''], // ~24 km away
    ['TPE3', 121.5, 25.0, '丙', 'Taiwan Traditional Theatre Center (WenLin Rd. & DeXing W. Rd. Intersection)', 10, '', ''],
  ],
})!;
const flush = () => new Promise(r => setTimeout(r, 0));
const NOW = 1_800_000_000_000;
const HERE = [121.5, 25.0] as const;

function make(allowed = true, drawn = true, countsDrawn = true) {
  const states: BikeStationsState[] = [];
  const counts: BikeCountsState[] = [];
  const handed: (readonly BikeStation[])[] = [];
  const spoken: string[] = [];
  const eased: [number, number][] = [];
  let bounds = { west: 121.49, south: 24.99, east: 121.51, north: 25.01 };
  let feed: ((t: BikeLiveTable) => void) | null = null;
  let tick: (() => void) | null = null;
  let now = NOW;
  let focus: 'normal' | 'dim' | 'hidden' = 'normal';
  const source = { setActive: vi.fn(), force: vi.fn() };
  const deps: BikeStationsDeps = {
    allowed: vi.fn(async () => allowed),
    load: vi.fn(async () => catalog),
    drawn: () => drawn,
    countsDrawn: () => countsDrawn,
    map: {
      setBikes: s => states.push(s),
      setBikeCatalog: s => handed.push(s),
      setBikeCounts: c => counts.push(c),
      signalBounds: () => bounds,
    },
    camera: { request: async i => (eased.push(i.target.center as [number, number]), 'done' as never) },
    live: vi.fn((onData, onTick) => {
      feed = onData;
      tick = onTick;
      return source;
    }),
    announce: t => spoken.push(t),
    lang: () => 'en',
    now: () => now,
    focus: () => focus,
  };
  const c = new BikeStationsController(deps);
  return {
    c,
    deps,
    states,
    counts,
    handed,
    spoken,
    eased,
    setBounds: (b: typeof bounds) => (bounds = b),
    setFocus: (f: typeof focus) => (focus = f),
    source,
    feed: (t: BikeLiveTable) => feed!(t),
    tickNoCall: (ms: number) => {
      now += ms;
    },
    tick: (ms: number) => {
      now += ms;
      tick!();
    },
  };
}

describe('BikeStationsController', () => {
  it('loads nothing until the map is zoomed in near the stations, then shows them once', async () => {
    const t = make();
    t.c.moved(12, HERE);
    await flush();
    expect(t.deps.load).not.toHaveBeenCalled();
    t.c.moved(14.2, HERE);
    t.c.moved(15, HERE);
    await flush();
    expect(t.deps.load).toHaveBeenCalledTimes(1);
    expect(t.handed).toEqual([catalog.stations]);
    expect(t.states).toEqual([{ visible: true }]);
  });

  it('never loads or shows the stations where they are not allowed (an older app binary)', async () => {
    const t = make(false);
    t.c.moved(16, HERE);
    await flush();
    expect(t.deps.load).not.toHaveBeenCalled();
    expect(t.states).toEqual([]);
  });

  it('labels a tapped station on the map, says it aloud, and drops the label on the next tap elsewhere', async () => {
    const t = make(true, true, false);
    t.c.moved(16, HERE);
    await flush();
    t.c.tap('TPE1');
    expect(t.states.at(-1)).toEqual({ visible: true, selectedId: 'TPE1', label: 'A\nYouBike 2.0 · 10 docks' });
    expect(t.spoken).toEqual(['YouBike 2.0 A, 10 docks in total (no live bike count)']);
    expect(t.c.clear()).toBe(true);
    expect(t.states.at(-1)).toEqual({ visible: true });
    expect(t.c.clear()).toBe(false);
    t.c.tap('unknown');
    expect(t.states).toHaveLength(3);
  });

  it('brings a station near the edge across so its label fits, and leaves a central one alone', async () => {
    const t = make();
    t.c.moved(16, HERE);
    await flush();
    t.c.tap('TPE1'); // at the centre
    expect(t.eased).toEqual([]);
    t.c.clear();
    t.setBounds({ west: 121.483, south: 24.99, east: 121.503, north: 25.01 }); // the station now sits near the right edge
    t.c.moved(16, [121.493, 25.0]);
    t.c.tap('TPE1');
    expect(t.eased).toEqual([[121.5, 25.0]]);
  });

  it('leaves room for half the label: a long name wraps at 14 em, so it fits at 67% across and slides in at 75%', async () => {
    const t = make();
    t.setBounds({ west: 121.4866, south: 24.99, east: 121.5066, north: 25.01 }); // the station at 67% across
    t.c.moved(16, [121.4966, 25.0]);
    await flush();
    t.c.tap('TPE3');
    expect(t.eased).toEqual([]);
    t.c.clear();
    t.setBounds({ west: 121.485, south: 24.99, east: 121.505, north: 25.01 }); // at 75%
    t.c.tap('TPE3');
    expect(t.eased).toEqual([[121.5, 25.0]]);
  });

  it('measures labels by their widest line, CJK as full width, capped at the wrap width', () => {
    expect(labelEms('ab\nabcd')).toBeCloseTo(2.4);
    expect(labelEms('甲乙')).toBe(2);
    expect(labelEms('x'.repeat(100))).toBe(14);
  });

  it('dims the stations while a stop or route is open, hides them on a ride, and polls only on the free map', async () => {
    const t = make();
    t.c.moved(16, HERE);
    await flush();
    t.c.moved(16, HERE);
    expect(t.source.setActive).toHaveBeenLastCalledWith(true);
    t.setFocus('dim');
    t.c.refocus();
    expect(t.states.at(-1)).toEqual({ visible: true, dim: true });
    expect(t.source.setActive).toHaveBeenLastCalledWith(false);
    t.c.tap('TPE1');
    expect(t.states.at(-1)).toMatchObject({ visible: true, selectedId: 'TPE1', dim: true });
    expect(t.source.setActive).toHaveBeenLastCalledWith(true); // a label's count keeps ageing (and refreshing) while dimmed
    t.c.clear();
    expect(t.source.setActive).toHaveBeenLastCalledWith(false);
    t.c.tap('TPE1');
    t.setFocus('hidden');
    t.c.refocus();
    expect(t.states.at(-1)).toEqual({ visible: false });
    expect(t.c.selectedId).toBeUndefined();
    t.setFocus('normal');
    t.c.refocus();
    expect(t.states.at(-1)).toEqual({ visible: true });
    expect(t.source.setActive).toHaveBeenLastCalledWith(true);
  });

  it('clears the label on a second tap on the same station', async () => {
    const t = make();
    t.c.moved(16, HERE);
    await flush();
    t.c.tap('TPE1');
    t.c.tap('TPE1');
    expect(t.states.at(-1)).toEqual({ visible: true });
    expect(t.c.selectedId).toBeUndefined();
  });

  it('loads nothing for a map that cannot draw the stations', async () => {
    const t = make(true, false);
    t.c.moved(16, HERE);
    await flush();
    expect(t.deps.load).not.toHaveBeenCalled();
  });
});

describe('BikeStationsController live counts', () => {
  const table = (at: number, bikes = 7, off = false): BikeLiveTable =>
    new Map([
      ['TPE1', { bikes, docks: 3, off, at }],
      ['TPE2', { bikes: 1, docks: 1, off: false, at }],
    ]);

  it('polls only while the stations show, and sends fresh counts for the stations near the camera', async () => {
    const t = make();
    t.c.moved(16, HERE);
    await flush();
    expect(t.source.setActive).toHaveBeenLastCalledWith(true);
    t.feed(table(NOW - 60_000));
    expect(t.counts.at(-1)).toEqual({ ids: ['TPE1'], n: [7], tone: [0] });
    t.c.moved(14, HERE);
    expect(t.source.setActive).toHaveBeenLastCalledWith(false);
  });

  it('leaves stale counts off (plain badge), tones empty and out-of-service stations', async () => {
    const t = make();
    t.c.moved(16, HERE);
    await flush();
    t.feed(table(NOW - 9 * 60_000));
    expect(t.counts.at(-1)).toEqual({ ids: [], n: [], tone: [] });
    t.feed(table(NOW, 0));
    expect(t.counts.at(-1)!.tone).toEqual([1]);
    t.feed(table(NOW, 4, true));
    expect(t.counts.at(-1)!.tone).toEqual([2]);
  });

  it('labels a tapped station with its live count, and asks for a fresh one when the count is old', async () => {
    const t = make();
    t.c.moved(16, HERE);
    await flush();
    t.c.tap('TPE1');
    expect(t.source.force).toHaveBeenCalledTimes(1); // no count yet
    t.feed(table(NOW - 60_000));
    expect(t.states.at(-1)!.label).toBe('A\n7 bikes · 3 free docks');
    t.c.clear();
    t.c.tap('TPE1');
    expect(t.source.force).toHaveBeenCalledTimes(1); // fresh enough
  });

  it('drops counts and the label’s live line once they go stale, even with no new data', async () => {
    const t = make();
    t.c.moved(16, HERE);
    await flush();
    t.feed(table(NOW));
    t.c.tap('TPE1');
    expect(t.states.at(-1)!.label).toBe('A\n7 bikes · 3 free docks');
    t.tick(3 * 60_000);
    expect(t.states.at(-1)!.label).toBe('A\n7 bikes · 3 free docks · 3 min ago');
    t.tick(6 * 60_000);
    expect(t.counts.at(-1)).toEqual({ ids: [], n: [], tone: [] });
    expect(t.states.at(-1)!.label).toBe('A\nYouBike 2.0 · 10 docks');
  });

  it('drops counts that aged while zoomed out as soon as the stations show again', async () => {
    const t = make();
    t.c.moved(16, HERE);
    await flush();
    t.feed(table(NOW));
    t.c.moved(13, HERE);
    t.tickNoCall(10 * 60_000);
    t.c.moved(16, HERE);
    expect(t.counts.at(-1)).toEqual({ ids: [], n: [], tone: [] });
  });

  it('asks for fresh counts only for Taipei stations, and only when the table is old', async () => {
    const t = make();
    t.c.moved(16, HERE);
    await flush();
    t.feed(table(NOW - 10 * 60_000)); // station reports old, but the table just arrived
    t.c.tap('TPE1');
    expect(t.source.force).not.toHaveBeenCalled();
    t.c.clear();
    t.c.tap('TPE2'); // far away, but still Taipei
    t.c.clear();
    t.tickNoCall(3 * 60_000);
    t.c.tap('TPE1');
    expect(t.source.force).toHaveBeenCalledTimes(1);
  });

  it('polls nothing where the renderer draws no counts', async () => {
    const t = make(true, true, false);
    t.c.moved(16, HERE);
    await flush();
    expect(t.deps.live).not.toHaveBeenCalled();
  });
});
