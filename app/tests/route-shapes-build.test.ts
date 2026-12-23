import { describe, expect, it } from 'vitest';
import {
  dropKeys,
  joinPatterns,
  keptPatterns,
  lanesBundle,
  learnedFile,
  routePatterns,
  shapesBundle,
  shapesFile,
  shapesReport,
  staleLearnedKeys,
  unkeptLearnedKeys,
  // @ts-expect-error plain .mjs script, no types
} from '../scripts/route-shapes-build.mjs';
import { laneConstraints } from '../scripts/route-lane-tags.mjs';
import { RoadRouter } from '../src/core/routeshape';
import { decodePattern } from '../src/core/geometry/roadshapes';
import { streetRaw, twoCityIndex } from './fixtures/street-city';

const route = (opts: Record<string, unknown> = {}) => {
  const raw = streetRaw();
  return routePatterns({
    router: new RoadRouter(raw.roads, raw.serviceRoads, raw.terminalRoads ?? []),
    laneTags: laneConstraints(raw.roads),
    index: twoCityIndex(),
    sources: new Set(['tpe', 'ntpc']),
    ...opts,
  });
};

describe('dropKeys', () => {
  const text = JSON.stringify({ a: { x: [1, { y: 2 }] }, 'tpe:R1:0': { s: 'brace } and "quote" {' }, c: { z: {} } });
  it('removes the first, a middle and the last entry with one comma, leaving the rest byte for byte', () => {
    expect(JSON.parse(dropKeys(text, ['a']))).toEqual({ 'tpe:R1:0': { s: 'brace } and "quote" {' }, c: { z: {} } });
    expect(dropKeys(text, ['tpe:R1:0'])).toBe('{"a":{"x":[1,{"y":2}]},"c":{"z":{}}}');
    expect(dropKeys(text, ['c'])).toBe(text.replace(',"c":{"z":{}}', ''));
    expect(dropKeys(text, ['a', 'tpe:R1:0', 'c'])).toBe('{}');
  });
  it('throws on a key that is not there', () => {
    expect(() => dropKeys(text, ['b'])).toThrow(/overlay key not found: b/);
  });
});

describe('file names', () => {
  it('keeps Taipei on the unsuffixed names and suffixes the others', () => {
    expect([shapesFile('tpe'), learnedFile('tpe')]).toEqual(['route-shapes.json', 'route-shapes-learned.json']);
    expect([shapesFile('ntpc'), learnedFile('ntpc')]).toEqual(['route-shapes-ntpc.json', 'route-shapes-learned-ntpc.json']);
  });
});

describe('routePatterns', () => {
  const out = route();
  it('routes every pattern into its own city bundle, keyed by its namespaced id', () => {
    expect(Object.keys(out.bySource)).toEqual(['tpe', 'ntpc']);
    expect(Object.keys(out.bySource.tpe)).toEqual(['tpe:R1:0', 'tpe:R1:1']);
    expect(Object.keys(out.bySource.ntpc)).toEqual(['ntpc:N1:0']);
    expect(Object.keys(out.lanes)).toEqual(['tpe:R1:0', 'tpe:R1:1', 'ntpc:N1:0']);
    expect(out.tot).toMatchObject({ patterns: 3, skipped: 0, pairs: 12 });
  });
  it('follows the road: every stop pair is routed, and each pattern decodes back to its stops', () => {
    expect(out.tot.routed).toBe(12);
    expect(out.tot.chord).toBe(0);
    expect(out.worst).toEqual([]);
    const index = twoCityIndex();
    for (const [key, enc] of Object.entries({ ...out.bySource.tpe, ...out.bySource.ntpc })) {
      const d = decodePattern(enc as never);
      expect(d.stopIdx).toHaveLength(index.sequences[key]!.length);
    }
  });
  it('builds only the sources asked for, or the one pattern of --only on top of the old lanes', () => {
    expect(Object.keys(route({ sources: new Set(['ntpc']) }).bySource)).toEqual(['ntpc']);
    const one = route({ only: 'tpe:R1:1', lanes: { 'old:1:0': { h: 'x' } } });
    expect(Object.keys(one.bySource.tpe)).toEqual(['tpe:R1:1']);
    expect(one.bySource.ntpc).toEqual({});
    expect(Object.keys(one.lanes)).toEqual(['old:1:0', 'tpe:R1:1']);
  });
  it('skips a pattern with a stop missing from the index', () => {
    const index = twoCityIndex();
    delete (index.locations as Record<string, unknown>)['ntpc:2'];
    expect(route({ index }).tot).toMatchObject({ patterns: 2, skipped: 1 });
  });
  it('is deterministic', () => {
    expect(JSON.stringify(route())).toBe(JSON.stringify(out));
  });
});

describe('bundles and report', () => {
  it('writes the base bundle header, with the GPS-hint note on Taipei only', () => {
    const t = shapesBundle('tpe', {}, 'snap'),
      n = shapesBundle('ntpc', {}, 'snap');
    expect(Object.keys(t)).toEqual(['v', 'license', 'snapshot', 'assumption', 'patterns']);
    expect(t).toMatchObject({ v: 1, snapshot: 'snap', license: 'ODbL © OpenStreetMap contributors' });
    expect(t.assumption).toBe(n.assumption + ' Where GPS hints exist, trip-backed observations select among legal carriageways.');
    expect(Object.keys(lanesBundle('snap', {}))).toEqual(['snapshot', 'note', 'patterns']);
  });
  it('summarises the totals and keeps the 40 most-chord patterns, worst first', () => {
    const worst = Array.from({ length: 45 }, (_, i) => [`p${i}`, i, 50]);
    const { summary, report } = shapesReport({ pairs: 200, chord: 50, contra: 3 }, worst, 7);
    expect(summary).toEqual({ pairs: 200, chord: 50, contra: 3, chordPct: 25, contraPct: 1.5, ms: 7, mostlyChord: 45 });
    expect(report.worst).toHaveLength(40);
    expect(report.worst[0]).toEqual(['p44', 44, 50]);
    expect(worst[0]).toEqual(['p0', 0, 50]); // the input is not reordered
  });
  it('marks a learned pattern stale when its base geometry changed', () => {
    const a = route(),
      oldBase = shapesBundle('tpe', a.bySource.tpe, 's'),
      overlay = { patterns: { 'tpe:R1:0': { h: a.bySource.tpe['tpe:R1:0'].h } } };
    expect(staleLearnedKeys(oldBase, oldBase, overlay, a.lanes, a.lanes)).toEqual([]);
    const moved = structuredClone(a.bySource.tpe);
    moved['tpe:R1:0'].p = moved['tpe:R1:1'].p;
    expect(staleLearnedKeys(oldBase, shapesBundle('tpe', moved, 's'), overlay, a.lanes, a.lanes)).toEqual(['tpe:R1:0']);
  });
});

describe('a --changed run', () => {
  it('routes only the patterns whose stops changed and keeps the others as shipped', () => {
    const index = twoCityIndex();
    const shipped = route().bySource.tpe;
    const cut = { ...index, sequences: { ...index.sequences, 'tpe:R1:0': index.sequences['tpe:R1:0']!.slice(1) } };
    const keep = keptPatterns({ patterns: { ...shipped, 'tpe:gone:0': shipped['tpe:R1:1'] } }, cut);
    expect(Object.keys(keep)).toEqual(['tpe:R1:1']);
    expect(keptPatterns({ patterns: shipped }, index, ['tpe:R1:1'])).toEqual({ 'tpe:R1:0': shipped['tpe:R1:0'] });
    const { bySource } = route({ index: cut, sources: new Set(['tpe']), skip: keep });
    expect(Object.keys(bySource.tpe)).toEqual(['tpe:R1:0']);
    const all = joinPatterns(cut, keep, bySource.tpe);
    expect(Object.keys(all)).toEqual(['tpe:R1:0', 'tpe:R1:1']);
    expect(all['tpe:R1:1']).toBe(shipped['tpe:R1:1']);
    expect(all['tpe:R1:0'].s.length).toBe(shipped['tpe:R1:0'].s.length - 1);
    expect(unkeptLearnedKeys({ patterns: { 'tpe:R1:0': {}, 'tpe:R1:1': {} } }, keep)).toEqual(['tpe:R1:0']);
  });
});
