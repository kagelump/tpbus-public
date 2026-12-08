import { describe, expect, it, vi } from 'vitest';
import {
  BUS_HALF,
  HOME_DWELL_MS,
  chooseSide,
  layoutRouteFocus,
  sideRect,
  squareAt,
  type FocusLayoutIn,
  type Placement,
} from '../src/core/focusplace';
import { dropNamedStops, placeStopLabels, segHitsRect, type Cand, type Rect } from '../src/core/stoplabels';
import { RouteFocus } from '../src/backends/gl-js/route-focus';

const band: Rect = { x0: 0, y0: 0, x1: 400, y1: 400 };
const pill = (x: number, y: number, key = 'selected:a') => ({ key, x, y, dotHalf: 12, gap: 4, size: { w: 120, h: 26 } });
const chip = (x: number, y: number) => ({ x, y, size: { w: 90, h: 22 } });
const input = (patch: Partial<FocusLayoutIn>): FocusLayoutIn => ({
  band,
  chrome: [],
  dots: [],
  bus: null,
  pills: [],
  chip: null,
  nowMs: 0,
  ...patch,
});
const overlaps = (a: Rect, b: Rect) => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;

describe('route view pill and chip placement', () => {
  it('puts the pill above its stop and the chip below the bus when nothing is in the way', () => {
    const out = layoutRouteFocus(input({ pills: [pill(300, 200)], chip: chip(100, 200) }));
    expect(out.pills.get('selected:a')!.side).toBe('top');
    expect(out.chip!.side).toBe('bottom');
  });

  it('moves the chip off the pill when the bus is just above the stop', () => {
    const stop = pill(200, 230),
      bus = squareAt(190, 160, BUS_HALF);
    const out = layoutRouteFocus(
      input({ pills: [stop], dots: [{ key: stop.key, rect: squareAt(200, 230, 12) }], bus, chip: chip(190, 160) }),
    );
    const placed = out.pills.get(stop.key)!.rect;
    expect(out.chip!.side).not.toBe('bottom');
    expect(overlaps(out.chip!.rect, placed)).toBe(false);
  });

  it('moves the pill off the next bus', () => {
    const out = layoutRouteFocus(input({ pills: [pill(200, 200)], bus: squareAt(200, 165, BUS_HALF) }));
    expect(out.pills.get('selected:a')!.side).toBe('bottom');
  });

  it('keeps texts inside the visible map and off its controls', () => {
    expect(layoutRouteFocus(input({ chip: chip(200, 390) })).chip!.side).toBe('top');
    expect(layoutRouteFocus(input({ pills: [pill(200, 20)] })).pills.get('selected:a')!.side).toBe('bottom');
    expect(layoutRouteFocus(input({ chip: chip(10, 200) })).chip!.rect.x0).toBe(0);
    const caption = { x0: 100, y0: 220, x1: 300, y1: 260 };
    expect(overlaps(layoutRouteFocus(input({ chrome: [caption], chip: chip(200, 200) })).chip!.rect, caption)).toBe(false);
  });

  it('keeps the context pill off the selected one, which is placed first', () => {
    const out = layoutRouteFocus(input({ pills: [pill(200, 200), pill(210, 200, 'context:b')] }));
    expect(out.pills.get('selected:a')!.side).toBe('top');
    expect(overlaps(out.pills.get('context:b')!.rect, out.pills.get('selected:a')!.rect)).toBe(false);
  });

  const choose = (blocker: Rect[], prev: Placement | undefined, nowMs: number, frozen = false) =>
    chooseSide(['top', 'bottom'], side => sideRect(200, 200, 12, 12, { w: 100, h: 20 }, side, 4), blocker, band, prev, nowMs, frozen);

  it('does not flap while an obstacle hovers at a boundary', () => {
    let at: Placement | undefined,
      changes = 0;
    for (let frame = 0; frame < 20; frame++) {
      const edge = 160 + (frame % 2 ? 6 : 3); // the top box starts at y=164: overlapping by 2, then clearing by -1
      const next = choose([{ x0: 150, y0: 100, x1: 250, y1: edge }], at, frame * 100);
      if (at && next.side !== at.side) changes++;
      at = next;
    }
    expect(changes).toBeLessThanOrEqual(1);
  });

  it('returns to the usual side only once it has been clear for a while, and never while the map is being dragged', () => {
    const blocked = choose([{ x0: 150, y0: 150, x1: 250, y1: 190 }], undefined, 0);
    expect(blocked.side).toBe('bottom');
    expect(choose([], blocked, HOME_DWELL_MS - 1).side).toBe('bottom');
    expect(choose([], blocked, HOME_DWELL_MS).side).toBe('top');
    expect(choose([], blocked, HOME_DWELL_MS, true).side).toBe('bottom');
  });

  it('takes the least covered side when nothing fits', () => {
    const everywhere = [
      { x0: 0, y0: 0, x1: 400, y1: 199 },
      { x0: 190, y0: 200, x1: 200, y1: 400 },
    ];
    expect(choose(everywhere, undefined, 0).side).toBe('bottom');
  });
});

describe('route view pill state', () => {
  const element = () => ({ offsetWidth: 120, offsetHeight: 26, style: { transform: '' } }) as unknown as HTMLElement;
  const setup = () => {
    const moved = vi.fn(),
      focus = new RouteFocus(
        ([x, y]) => ({ x, y }),
        () => false,
        moved,
      );
    const el = element();
    focus.setPills([{ key: 'selected:a', calloutId: 'route-stop:0:3', lid: 'a', occurrence: 3, lngLat: [200, 200], el, selected: true }]);
    return { focus, el, moved };
  };

  it('writes the pill offset from its stop, and moves it when the next bus arrives above', () => {
    const { focus, el, moved } = setup();
    expect(el.style.transform).toBe('translate(-60px, -42px)');
    focus.layout({ x: 200, y: 165, lngLat: [200, 165] }, { w: 90, h: 22 });
    expect(el.style.transform).toBe('translate(-60px, 16px)');
    expect(moved).toHaveBeenCalled();
  });

  it('answers a tap on the pill with its stop, and offers pills and dots to the labels only while shown', () => {
    const { focus } = setup();
    expect(focus.pillAt({ x: 200, y: 170 })).toEqual({ occurrence: 3, lid: 'a', calloutId: 'route-stop:0:3' });
    expect(focus.pillAt({ x: 200, y: 240 })).toBeNull();
    expect(focus.obstacles()).toHaveLength(2);
    focus.setVisible(false);
    expect(focus.pillAt({ x: 200, y: 170 })).toBeNull();
    expect(focus.obstacles()).toEqual([]);
  });
});

describe('stop labels around the route overlay', () => {
  const box = { x0: 100, y0: 100, x1: 160, y1: 120 };
  it('treats a thick segment as covering what it crosses or passes close to', () => {
    expect(segHitsRect({ x0: 0, y0: 110, x1: 300, y1: 110, r: 5 }, box)).toBe(true);
    expect(segHitsRect({ x0: 0, y0: 124, x1: 300, y1: 124, r: 5 }, box)).toBe(true);
    expect(segHitsRect({ x0: 0, y0: 140, x1: 300, y1: 140, r: 5 }, box)).toBe(false);
    expect(segHitsRect({ x0: 0, y0: 0, x1: 120, y1: 110, r: 1 }, box)).toBe(true);
    expect(segHitsRect({ x0: 0, y0: 0, x1: 40, y1: 40, r: 5 }, box)).toBe(false);
  });

  it('drops only the labels naming a stop that has a pill', () => {
    const cand = (pid: string, ...lids: string[]) => ({ pid, lids: new Set(lids) }) as unknown as Cand;
    const cands = [cand('one', 'a', 'b'), cand('two#1', 'c')];
    expect(dropNamedStops(cands, new Set(['b'])).map(c => c.pid)).toEqual(['two#1']);
    expect(dropNamedStops(cands, null)).toHaveLength(2);
  });

  it('lets a route stop name cover a faded background stop, but not another route stop', () => {
    const cand = { pid: 'here', text: 'AB', x: 200, y: 200, kind: 'route', rank: 0, imp: 0 } as Cand;
    const around = (faint: boolean) =>
      [
        [-20, 0],
        [20, 0],
        [0, -18],
        [0, 18],
      ].map(([dx, dy], i) => ({ pid: `other${i}`, x: 200 + dx!, y: 200 + dy!, r: 12, faint }));
    const place = (faint: boolean) =>
      placeStopLabels({
        cands: [cand],
        dots: around(faint),
        rects: [],
        band,
        zoom: 14,
        bandIdx: 2,
        ctxOn: true,
        prev: new Map(),
        nowMs: 0,
      });
    expect(place(true)).toHaveLength(1);
    expect(place(false)).toEqual([]);
  });
});
