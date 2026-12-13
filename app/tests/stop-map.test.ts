import { describe, it, expect } from 'vitest';
import { stopFeatureCollection, importance, labelText } from '../src/core/stopfeatures';
import {
  labelProps,
  zoomBand,
  importanceQuota,
  placeStopLabels,
  labelSize,
  boxAt,
  CONTEXT_MAX,
  type Cand,
  type Dot,
  type Prev,
} from '../src/core/stoplabels';
import { pickStop } from '../src/core/maptap';
import type { Place } from '../src/core/types';

const loc = (id: string, lon: number, lat: number) => ({ id, name: id, address: '', lat, lon, bearing: 'N' });
const place = (id: string, locs: ReturnType<typeof loc>[], name = id, nameEn?: string): Place => ({
  id,
  name,
  nameEn,
  lat: locs[0]!.lat,
  lon: locs[0]!.lon,
  locations: locs,
});

describe('stop features', () => {
  it('one feature per StopLocation, never merged', () => {
    const fc = stopFeatureCollection([place('P1', [loc('a', 121.5, 25), loc('b', 121.500003, 25)]), place('P2', [loc('c', 121.6, 25.1)])]);
    expect(fc.features.map(f => f.properties.lid)).toEqual(['a', 'b', 'c']);
    expect(fc.features.map(f => f.properties.pid)).toEqual(['P1', 'P1', 'P2']);
    expect(fc.features[0]!.geometry.coordinates).not.toEqual(fc.features[1]!.geometry.coordinates);
  });
  it('importance is monotone in visits and within 0..1', () => {
    const ps = [place('a', [loc('a', 1, 1)]), place('b', [loc('b', 1, 1)]), place('c', [loc('c', 1, 1)])],
      w: Record<string, number> = { a: 0, b: 10, c: 1000 },
      m = importance(ps, p => w[p.id]!);
    expect(m.get('a')).toBe(0);
    expect(m.get('b')!).toBeGreaterThan(0);
    expect(m.get('c')!).toBeGreaterThan(m.get('b')!);
    expect(m.get('c')).toBeCloseTo(1);
  });
  it('label text: en drops a trailing parenthetical, shortens words, cut at 24 on a word; zh keeps its bracket, cut at 12', () => {
    expect(labelText({ name: '關渡國小', nameEn: 'Guandu Elementary School (Taipei Chengshih University)' }, 'en')).toBe('Guandu Elem.');
    expect(labelText({ name: 'x', nameEn: 'Taipei City Hall (Zhongxiao)' }, 'en')).toBe('Taipei City Hall');
    expect(labelText({ name: '關渡國小', nameEn: 'Guandu Elementary School (Taipei Chengshih University)' }, 'zh-Hant')).toBe('關渡國小');
    const long = labelText({ name: 'x', nameEn: 'A very long stop name that goes past the limit' }, 'en');
    expect(long.length).toBeLessThanOrEqual(24);
    expect(long.endsWith('…')).toBe(true);
    expect(labelText({ name: '甲' }, 'en')).toBe('甲');
    expect(labelText({ name: '幼華高中(大業)' }, 'zh-Hant')).toBe('幼華高中(大業)');
    expect(labelText({ name: '一二三四五六七八九十十一十二' }, 'zh-Hant')).toBe('一二三四五六七八九十十…');
    expect(labelText({ name: '行政院新莊聯合辦公大樓(榮華)' }, 'zh-Hant')).toBe('行政院新莊聯合…(榮華)');
    expect(labelText({ name: '關渡國小(臺北城市科技大學)' }, 'zh-Hant')).toBe('關渡國小(臺北城市科…)');
    expect(labelText({ name: 'x', nameEn: 'National Taipei University of Technology' }, 'en')).toBe('National Taipei…');
    expect(labelText({ name: 'x', nameEn: 'Xinhai Rd., Sec. 6, Lane 12 Alley 3' }, 'en')).toBe('Xinhai Rd., Sec. 6…');
    expect(labelText({ name: 'x', nameEn: 'Chongqing & Zhongxiao Rd. Entrance' }, 'en')).toBe('Chongqing & Zhongxiao…');
    expect(labelText({ name: 'x', nameEn: 'Minsheng E. Rd. & Fuxing N. Rd. Intersection' }, 'en')).toBe('Minsheng E. Rd.…');
  });
});

describe('label quota and bands', () => {
  it('quota per band, crowding, context', () => {
    expect([0, 1, 2, 3, 4].map(b => importanceQuota(b, false, 0))).toEqual([0, 2, 5, 10, 10]);
    expect([0, 1, 2, 3, 4].map(b => importanceQuota(b, true, 0))).toEqual([0, 0, 2, 4, 6]);
    expect(importanceQuota(4, false, 3)).toBe(10);
    expect(importanceQuota(4, false, 8)).toBe(9);
    expect(importanceQuota(3, false, 20)).toBe(8);
    expect(importanceQuota(2, false, 20)).toBe(3);
    expect(importanceQuota(1, false, 20)).toBe(0);
    expect(labelSize('一二三四五六七八九十', 12).h).toBeGreaterThan(labelSize('一二三', 12).h); // CJK wraps like the map does
  });
  it('band hysteresis', () => {
    expect(zoomBand(14.9, 2)).toBe(2);
    expect(zoomBand(15.1, 2)).toBe(2);
    expect(zoomBand(15.3, 2)).toBe(3);
    expect(zoomBand(14.9, 3)).toBe(3);
    expect(zoomBand(14.7, 3)).toBe(2);
    expect(zoomBand(5, 4)).toBe(0);
    expect(zoomBand(19, 0)).toBe(4);
  });
});

const BAND = { x0: 8, y0: 80, x1: 360, y1: 600 };
const cand = (pid: string, x: number, y: number, o: Partial<Cand> = {}): Cand => ({
  pid,
  text: pid,
  x,
  y,
  kind: null,
  rank: 0,
  imp: 0.5,
  ...o,
});
const base = (cands: Cand[], dots: Dot[] = [], o: Partial<Parameters<typeof placeStopLabels>[0]> = {}) =>
  placeStopLabels({
    cands,
    dots,
    rects: [],
    band: BAND,
    zoom: 17,
    bandIdx: 4,
    ctxOn: false,
    prev: new Map<string, Prev>(),
    nowMs: 0,
    ...o,
  });

describe('placeStopLabels', () => {
  it('shows at most the importance quota, best first, no overlaps', () => {
    const cs = Array.from({ length: 16 }, (_, i) => cand('S' + i, 40 + (i % 4) * 85, 130 + Math.floor(i / 4) * 110, { imp: i / 16 })),
      out = base(cs);
    expect(out).toHaveLength(10);
    expect(out.map(o => o.pid)).toContain('S15');
    const bs = out.map(o => {
      const c = cs.find(x => x.pid === o.pid)!,
        s = labelSize(c.text, 12.5);
      return boxAt(c.x, c.y, s.w, s.h, o.anchor);
    });
    for (let i = 0; i < bs.length; i++)
      for (let j = i + 1; j < bs.length; j++)
        expect(bs[i]!.x0 < bs[j]!.x1 && bs[i]!.x1 > bs[j]!.x0 && bs[i]!.y0 < bs[j]!.y1 && bs[i]!.y1 > bs[j]!.y0).toBe(false);
  });
  it('search hits outrank importance; route terminals before other route stops; context cap', () => {
    const cs = [
      cand('imp', 100, 200, { imp: 1 }),
      cand('hit', 100, 300, { kind: 'search', rank: 0, imp: 0 }),
      cand('mid', 200, 300, { kind: 'route', imp: 0.2 }),
      cand('term', 200, 400, { kind: 'route', imp: 0, terminal: true }),
    ];
    const out = base(cs, [], { bandIdx: 3 }).map(o => o.pid);
    expect(out[0]).toBe('hit');
    expect(out.indexOf('term')).toBeLessThan(out.indexOf('mid'));
    const many = Array.from({ length: 12 }, (_, i) =>
      cand('r' + i, 30 + (i % 4) * 85, 130 + Math.floor(i / 4) * 120, { kind: 'route', rank: i }),
    );
    expect(base(many).length).toBe(CONTEXT_MAX);
  });
  it('never covers a foreign dot, a hard rect, or leaves the band; an unplaceable label is omitted', () => {
    const c = cand('A', 100, 200),
      dots: Dot[] = [
        { pid: 'A', x: 100, y: 200, r: 4 },
        { pid: 'B', x: 112, y: 200, r: 4 },
        { pid: 'C', x: 90, y: 200, r: 4 },
      ];
    const out = base([c], dots);
    if (out.length) {
      const s = labelSize('A', 12.5),
        b = boxAt(100, 200, s.w, s.h, out[0]!.anchor);
      for (const d of dots.slice(1)) expect(d.x >= b.x0 - 7 && d.x <= b.x1 + 7 && d.y >= b.y0 - 7 && d.y <= b.y1 + 7).toBe(false);
    }
    expect(base([cand('E', 12, 84)], [], { rects: [{ x0: 0, y0: 0, x1: 400, y1: 700 }] })).toEqual([]);
    expect(base([cand('F', 100, 50)])).toEqual([]); // under the search bar: outside the usable band
  });
  it('flips labels inward at the horizontal map edges and omits off-screen stops', () => {
    const text = 'Donglong Temple';
    const out = base(
      [cand('west', BAND.x0 + 2, 200, { text }), cand('east', BAND.x1 - 2, 200, { text }), cand('offscreen', -2, 300, { text })],
      [],
      {
        prev: new Map([
          ['west', { anchor: 'right', shownAt: 0 }],
          ['east', { anchor: 'left', shownAt: 0 }],
        ]),
      },
    );
    expect(Object.fromEntries(out.map(({ pid, anchor }) => [pid, anchor]))).toEqual({ west: 'left', east: 'right' });
  });
  it('is sticky: a shown label keeps its anchor; a bonus outweighs a near-equal challenger', () => {
    const cs = [cand('A', 100, 200, { imp: 0.5 }), cand('B', 100, 210, { imp: 0.52 })],
      prev = new Map<string, Prev>([['A', { anchor: 'right', shownAt: 0 }]]);
    const out = base(cs, [], { prev, bandIdx: 3, ctxOn: true });
    expect(out.length).toBeGreaterThanOrEqual(1);
    expect(out.find(o => o.pid === 'A')!.anchor).toBe('right');
  });
  it('deterministic under input order', () => {
    const cs = Array.from({ length: 8 }, (_, i) => cand('S' + i, 40 + i * 40, 200 + (i % 2) * 90, { imp: 0.3 }));
    expect(base(cs)).toEqual(base([...cs].reverse()));
  });
});

describe('pickStop', () => {
  const d = (lid: string, pid: string, x: number, y: number) => ({ lid, pid, x, y, r: 4 });
  it('exact beats nothing; hidden / far dots are ignored', () => {
    expect(pickStop(100, 100, [d('a', 'P', 102, 100)], 'exact')).toMatchObject({ kind: 'stop', lid: 'a' });
    expect(pickStop(100, 100, [d('a', 'P', 120, 100)], 'exact')).toBeNull();
    expect(pickStop(100, 100, [d('a', 'P', 120, 100)], 'near')).toMatchObject({ kind: 'stop' });
    expect(pickStop(100, 100, [d('a', 'P', 140, 100)], 'near')).toBeNull();
  });
  it('two places 4 px apart -> choose; same place sides -> the nearer side; clear winner wins', () => {
    expect(pickStop(100, 100, [d('a', 'P', 100, 100), d('b', 'Q', 104, 100)], 'exact')).toMatchObject({ kind: 'choose' });
    expect(pickStop(100, 100, [d('a', 'P', 101, 100), d('b', 'P', 104, 100)], 'exact')).toMatchObject({ kind: 'stop', lid: 'a', pid: 'P' });
    expect(pickStop(100, 100, [d('a', 'P', 100, 100), d('b', 'Q', 110, 100)], 'near')).toMatchObject({ kind: 'stop', lid: 'a' });
    expect(
      pickStop(
        100,
        100,
        [d('a', 'P', 100, 100), d('b', 'Q', 102, 100), d('c', 'R', 99, 101), d('d', 'S', 101, 99), d('e', 'T', 100, 102)],
        'exact',
      ),
    ).toMatchObject({ kind: 'choose' });
  });
});

describe('label tap data', () => {
  it('a split label carries the ORIGINAL place id and its representative stop location, never the #n key', () => {
    const c: Cand = {
      pid: 'place:x#2',
      place: 'place:x',
      repLid: 'tpe:L9',
      text: 'A very long stop name',
      x: 0,
      y: 0,
      kind: null,
      rank: 0,
      imp: 0,
    };
    expect(labelProps({ pid: 'place:x#2', text: c.text, anchor: 'left', kind: 'imp', score: 41.6 }, c)).toMatchObject({
      pid: 'place:x',
      lid: 'tpe:L9',
      key: 'place:x#2',
      anc: 'left',
      pr: 42,
    });
    expect(
      labelProps(
        { pid: 'p', text: 't', anchor: 'top', kind: 'imp', score: 1 },
        { pid: 'p', text: 't', x: 0, y: 0, kind: null, rank: 0, imp: 0 },
      ).pid,
    ).toBe('p');
  });
});
