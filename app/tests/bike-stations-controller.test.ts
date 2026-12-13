import { describe, expect, it, vi } from 'vitest';
import { BikeStationsController, type BikeStationsDeps } from '../src/features/bikes/controller';
import { parseBikeCatalog, type BikeStation } from '../src/core/bike-stations';
import type { BikeStationsState } from '../src/renderer-api';

const catalog = parseBikeCatalog({ snapshot: 's', license: 'l', stations: [['TPE1', 121.5, 25.0, '甲', 'A', 10, '', '']] })!;
const flush = () => new Promise(r => setTimeout(r, 0));

function make(allowed = true, drawn = true) {
  const states: BikeStationsState[] = [];
  const handed: (readonly BikeStation[])[] = [];
  const spoken: string[] = [];
  const deps: BikeStationsDeps = {
    allowed: vi.fn(async () => allowed),
    load: vi.fn(async () => catalog),
    drawn: () => drawn,
    map: { setBikes: s => states.push(s), setBikeCatalog: s => handed.push(s) },
    announce: t => spoken.push(t),
    lang: () => 'en',
  };
  const c = new BikeStationsController(deps);
  return { c, deps, states, handed, spoken };
}

describe('BikeStationsController', () => {
  it('loads nothing until the map is zoomed in near the stations, then shows them once', async () => {
    const t = make();
    t.c.zoomed(12);
    await flush();
    expect(t.deps.load).not.toHaveBeenCalled();
    t.c.zoomed(14.2);
    t.c.zoomed(15);
    await flush();
    expect(t.deps.load).toHaveBeenCalledTimes(1);
    expect(t.handed).toEqual([catalog.stations]);
    expect(t.states).toEqual([{ visible: true }]);
  });

  it('never loads or shows the stations where they are not allowed (an older app binary)', async () => {
    const t = make(false);
    t.c.zoomed(16);
    await flush();
    expect(t.deps.load).not.toHaveBeenCalled();
    expect(t.states).toEqual([]);
  });

  it('labels a tapped station on the map, says it aloud, and drops the label on the next tap elsewhere', async () => {
    const t = make();
    t.c.zoomed(16);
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

  it('clears the label on a second tap on the same station', async () => {
    const t = make();
    t.c.zoomed(16);
    await flush();
    t.c.tap('TPE1');
    t.c.tap('TPE1');
    expect(t.states.at(-1)).toEqual({ visible: true });
    expect(t.c.selectedId).toBeUndefined();
  });

  it('loads nothing for a map that cannot draw the stations', async () => {
    const t = make(true, false);
    t.c.zoomed(16);
    await flush();
    expect(t.deps.load).not.toHaveBeenCalled();
  });
});
