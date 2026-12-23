// Which side of its mark a trip's stop name takes on the GL JS map: whole on the visible map, clear of the pin and the other names.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nameSides, nameSize, PlanNames } from '../src/backends/gl-js/plan-name-sides';

const around = {
  screen: { x0: 0, y0: 0, x1: 390, y1: 780 },
  sheet: { x0: 0, y0: 390, x1: 390, y1: 780 },
  top: 112,
  pins: [],
  rings: [],
};
const side = (x: number, y: number, name = 'Taipei City Hall', pins: { x: number; y: number }[] = []) =>
  nameSides([{ x, y, name }], { ...around, pins })[0]?.[0];

describe('nameSides', () => {
  it('hangs a name below its mark where there is room', () => {
    expect(side(200, 200)).toBe('top');
  });
  it('turns a name inward at the left and right edges', () => {
    expect(side(350, 192)).toBe('top-right');
    expect(side(40, 192)).toBe('top-left');
  });
  it('puts a name above its mark at the sheet, and beside the pin where that stands on the mark', () => {
    expect(side(200, 375)).toBe('bottom');
    expect(['left', 'right']).toContain(side(200, 375, 'Taipei City Hall', [{ x: 200, y: 375 }]));
  });
  it('leaves out a name that has no whole side: its mark is off the screen or under the sheet', () => {
    expect(side(-30, 200)).toBeUndefined();
    expect(side(200, 420)).toBeUndefined();
  });
  it('still names a stop above the band the trip is framed in', () => {
    expect(side(200, 60)).toBe('top');
  });
  it('makes room for a name at the edge that a neighbour would shut in', () => {
    const marks = [
      { x: 265, y: 278, name: 'Taipei Main' },
      { x: 350, y: 288, name: 'Taipei City Hall' },
    ];
    expect(nameSides(marks, { ...around, pins: [{ x: 350, y: 280 }], rings: marks }).map(s => s?.[0])).toEqual(['bottom', 'top-right']);
  });
  it('names where the trip boards and gets off before the changes, where they cannot all be named', () => {
    const marks = ['One', 'Two', 'Three', 'Four', 'Five', 'Six'].map(n => ({ x: 200, y: 250, name: `${n} Long Street Junction` }));
    const sides = nameSides(marks, around);
    expect(sides[0]).not.toBeNull();
    expect(sides.at(-1)).not.toBeNull();
    expect(sides).toContain(null);
  });
  it('keeps a name off another stop’s ring and off the rider’s dot', () => {
    const marks = [{ x: 200, y: 250, name: 'City Hall' }],
      below = { x: 200, y: 268 };
    expect(nameSides(marks, { ...around, rings: [below] })[0]![0]).toBe('bottom');
    expect(nameSides(marks, { ...around, you: below })[0]![0]).toBe('bottom');
  });
  it('does not put a name beside another stop, whose name it would seem to be', () => {
    const marks = [
      { x: 256, y: 243, name: 'Songjiang Nanjing' },
      { x: 350, y: 248, name: 'Songshan' },
    ];
    const sides = nameSides(marks, { ...around, pins: [{ x: 349, y: 246 }], rings: marks }).map(s => s?.[0]);
    expect(sides[0]).toBeDefined();
    expect(sides[1]).toMatch(/^top/);
  });
  it('keeps clear of a sheet at the side of a wide screen, and uses the whole height beside it', () => {
    const wide = { ...around, screen: { x0: 0, y0: 0, x1: 844, y1: 390 }, sheet: { x0: 321, y0: 8, x1: 844, y1: 390 } };
    expect(nameSides([{ x: 300, y: 340, name: 'Taipei City Hall' }], wide)[0]?.[0]).toBe('top-right');
  });
});

describe('nameSize', () => {
  // Sizes MapLibre drew (width, lines), read from its placement in a browser.
  it.each([
    ['Gongguan', 65, 1],
    ['Songjiang Nanjing', 115, 1],
    ['Taipei Nangang Exhibition Center', 108, 2],
    ['Minquan and Songjiang Intersection', 148, 2],
    ['Taipei Municipal School of Special Education', 104, 3],
    ['市政府', 39, 1],
    ['捷運輔大站(建國一路)', 65, 2],
  ])('is about what the map draws: %s', (name, w, lines) => {
    const size = nameSize(name);
    expect(size.h).toBeCloseTo(lines * 15.6);
    expect(size.w).toBeGreaterThan(w - 2);
    expect(size.w).toBeLessThan(w * 1.12 + 2);
  });
});

describe('PlanNames', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  const setup = () => {
    const on: Record<string, () => void> = {};
    const map = {
      moving: false,
      shift: 0,
      sheetTop: 390,
      on: (type: string, f: () => void) => void (on[type] = f),
      project: ([x, y]: [number, number]) => ({ x: x + map.shift, y }),
      getPadding: () => ({ top: 112, bottom: 390, left: 0, right: 0 }),
      getCanvas: () => ({ clientWidth: 390, clientHeight: 780, getBoundingClientRect: () => ({ left: 0, top: 0 }) }),
      isMoving: () => map.moving,
    };
    const sent: GeoJSON.FeatureCollection[] = [];
    const names = new PlanNames(map as never, m => void sent.push(m), {
      getBoundingClientRect: () => ({ left: 0, right: 390, width: 390, top: map.sheetTop, bottom: 780 }) as DOMRect,
    });
    const sides = () => sent.at(-1)!.features.map(f => f.properties!.sides as unknown[] | undefined);
    return { on, map, sent, names, sides };
  };
  const marks = (...at: [string, number, number][]): GeoJSON.FeatureCollection<GeoJSON.Point> => ({
    type: 'FeatureCollection',
    features: at.map(([label, x, y]) => ({
      type: 'Feature',
      properties: { kind: 'planStop', label },
      geometry: { type: 'Point', coordinates: [x, y] },
    })),
  });

  it('draws at once, then gives each name its side once the camera rests', () => {
    const { names, on, map, sides } = setup();
    names.set(marks(['City Hall', 200, 200]));
    expect(sides()[0]).toHaveLength(16);
    map.moving = true;
    vi.advanceTimersByTime(1000);
    expect(sides()[0]).toHaveLength(16);
    map.moving = false;
    map.shift = 170;
    on.moveend!();
    vi.advanceTimersByTime(1000);
    expect(sides()[0]![0]).toBe('top-right');
    // The same plan again (live times): the name stays where it is.
    names.set(marks(['City Hall', 200, 200]));
    expect(sides()[0]![0]).toBe('top-right');
  });
  it('gives a name with no side none, and does no work without names', () => {
    const { names, on, map, sent, sides } = setup();
    map.shift = -300;
    names.set(marks(['City Hall', 200, 200]));
    vi.advanceTimersByTime(1000);
    expect(sides()).toEqual([undefined]);
    names.set(marks());
    const n = sent.length;
    on.moveend!();
    vi.advanceTimersByTime(1000);
    expect(sent).toHaveLength(n);
  });
  it('moves a name off the sheet when that has moved and the map has not', () => {
    const { names, map, sides } = setup();
    names.set(marks(['City Hall', 200, 104]));
    vi.advanceTimersByTime(1000);
    expect(sides()[0]![0]).toBe('top');
    map.sheetTop = 118; // at full
    names.schedule();
    vi.advanceTimersByTime(1000);
    expect(sides()[0]![0]).not.toMatch(/^top/);
  });
});
