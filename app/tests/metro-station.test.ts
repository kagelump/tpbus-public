import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseMetroNetwork } from '../src/core/metro';
import { metroMarks } from '../src/core/metro-style';
import {
  METRO_TAP_PT,
  metresPerPt,
  metroMarksNear,
  metroRowView,
  metroSearchKey,
  metroStationSheet,
  searchMetroStations,
  wantsMetro,
} from '../src/core/metro-station';
import { metroCardHtml, metroSelection } from '../src/features/metro/station';
import { sortHitCandidates } from '../src/renderer-api/interaction';

const net = parseMetroNetwork(JSON.parse(readFileSync(new URL('../public/geo/metro.json', import.meta.url), 'utf8')))!;
const marks = metroMarks(net);
/** A Taipei wall-clock time on a Wednesday (the timetable's weekday). */
const at = (hhmm: string, day = 16) => Date.parse(`2026-12-${day}T${hhmm}:00+08:00`);
const rows = (complex: string, ms: number, lang: 'zh-Hant' | 'en' = 'zh-Hant') =>
  Object.fromEntries(metroStationSheet(net, complex, ms, lang)!.rows.map(r => [r.line.id, metroRowView(r, lang)]));

describe('MRT station card rows (design §2)', () => {
  it('a daytime interchange: one row per line, ends ⇄ ends and the timetable headway', () => {
    const r = rows('A1', at('10:00'));
    expect(Object.keys(r).sort()).toEqual(['A', 'BL', 'R']);
    expect(r.BL).toMatchObject({ kind: 'line', trailTone: 'est', trail: '每 5 分' });
    const bl0 = r.BL!;
    expect(bl0.kind === 'line' && bl0.text).toMatch(/頂埔.*⇄.*南港展覽館|南港展覽館.*⇄.*頂埔/);
    expect(r.A).toMatchObject({ kind: 'line', trailTone: 'est', trail: '每 8 分' });
  });

  it('a branch station shows both lines (紅樹林: R and the light rail)', () => {
    const r = rows('R27', at('10:00'));
    expect(Object.keys(r).sort()).toEqual(['R', 'V']);
  });

  it('near the last train the row splits by direction and says when it leaves', () => {
    const r = rows('A1', at('23:55'));
    expect(r.BL).toMatchObject({ kind: 'dirs' });
    const blv = r.BL!;
    const bl = blv.kind === 'dirs' ? blv.dirs : [];
    expect(bl.map(d => d.trail)).toEqual(expect.arrayContaining([expect.stringMatching(/^末班 00:\d\d$/)]));
    // the Airport MRT has closed for the night: when its first train is
    expect(r.A).toMatchObject({ kind: 'line', trailTone: 'closed', trail: '首班 05:30' });
  });

  it('a last train within 15 minutes is urgent; after closing every line says its first train', () => {
    const late = rows('R27', at('23:50'));
    const lr = late.R!;
    const dirs = lr.kind === 'dirs' ? lr.dirs : [];
    expect(dirs.some(d => d.trailTone === 'urgent')).toBe(true);
    const night = rows('A1', at('02:00', 17));
    for (const v of Object.values(night))
      expect(v).toMatchObject({ kind: 'line', trailTone: 'closed', trail: expect.stringMatching(/^首班 0\d:\d\d$/) });
  });

  it('the card in English', () => {
    const sheet = metroStationSheet(net, 'G14', at('10:00'), 'en')!;
    const html = metroCardHtml(sheet, 'en', true);
    expect(html).toContain('Zhongshan');
    expect(html).toContain('Routes to here');
    expect(html).toMatch(/Every \d+ min/i);
    expect(metroCardHtml(sheet, 'en', false)).not.toContain('ms-plan');
  });

  it('draws the tapped station’s exits only, the nearest filled when the rider is close', () => {
    const m = marks.find(k => k.stations.includes('G14'))!;
    const far = metroSelection(net, m, 'G14', null);
    expect(far.exits.length).toBeGreaterThan(2);
    expect(far.exits.some(e => e.near)).toBe(false);
    const e0 = far.exits[0]!;
    const near = metroSelection(net, m, 'G14', { lat: e0.at[1], lon: e0.at[0] });
    expect(near.exits.filter(e => e.near)).toHaveLength(1);
  });
});

describe('MRT stations in search', () => {
  const names = (q: string) => searchMetroStations(net, marks, q, 'zh-Hant').map(r => r.name);
  it('folds 臺/台, the 捷運 prefix and the 站 ending (but keeps 車站)', () => {
    expect(metroSearchKey('捷運 中山站')).toBe('中山');
    expect(metroSearchKey('臺北車站')).toBe('台北車站');
    expect(names('臺北車站')[0]).toBe('台北車站');
    expect(names('捷運中山站')[0]).toBe('中山');
  });
  it('one row per interchange, exact before prefix, by English name and by code', () => {
    const tpe = searchMetroStations(net, marks, '台北車站', 'zh-Hant');
    expect(tpe[0]!.lines.map(l => l.id).sort()).toEqual(['A', 'BL', 'R']);
    expect(names('中山').slice(0, 2)).toEqual(['中山', expect.stringMatching(/^中山國/)]);
    expect(names('ximen')[0]).toBe('西門');
    expect(searchMetroStations(net, marks, 'R11', 'zh-Hant')[0]).toMatchObject({ name: '中山', score: 3 });
  });
  it('a single character or a number alone is not a station search', () => {
    expect(wantsMetro('2')).toBe(false);
    expect(wantsMetro('307')).toBe(false);
    expect(wantsMetro('中山')).toBe(true);
  });
});

describe('MRT station taps (contract §21)', () => {
  const tpe = marks.find(k => k.stations.includes('BL12'))!;
  it('finds a disc within 22 pt at street zooms, none when zoomed out', () => {
    const z = 15;
    const off = (METRO_TAP_PT - 2) * metresPerPt(z, tpe.lat);
    const lon = tpe.lon + off / (111_320 * Math.cos((tpe.lat * Math.PI) / 180));
    expect(metroMarksNear(marks, [lon, tpe.lat], z).map(h => h.mark)).toContain(tpe);
    expect(metroMarksNear(marks, [tpe.lon, tpe.lat], 10)).toEqual([]);
  });
  it('on its disc a station ranks with the stops by distance; beside it a stop wins', () => {
    const stop = (pt: number) => ({ kind: 'stop', placeId: 'p', locationId: 'l', screenDistancePt: pt }) as const;
    const station = (pt: number) => ({ kind: 'metroStation', id: 'A1', screenDistancePt: pt }) as const;
    expect(sortHitCandidates([stop(14), station(4)])[0]!.kind).toBe('metroStation');
    expect(sortHitCandidates([stop(2), station(8)])[0]!.kind).toBe('stop');
    expect(sortHitCandidates([stop(20), station(16)])[0]!.kind).toBe('stop');
  });
});
