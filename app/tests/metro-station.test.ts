import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { distM } from '../src/core/geo';
import { parseMetroNetwork } from '../src/core/metro';
import { metroMarks } from '../src/core/metro-style';
import {
  METRO_TAP_PT,
  metroFullName,
  metresPerPt,
  metroMarksNear,
  metroRowView,
  metroSearchKey,
  metroSectionAt,
  metroStationSheet,
  searchMetroStations,
  wantsMetro,
} from '../src/core/metro-station';
import { pickerRows } from '../src/features/plan/picker';
import { exitLabel, metroCardHtml, metroSelection } from '../src/features/metro/station';
import { createMetroStations, METRO_NEAR_TAP_ZOOM } from '../src/features/metro/controller';
import { whenStill } from '../src/features/metro/wiring';
import { searchResultsStatus } from '../src/ui/search';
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
    const html = metroCardHtml(sheet, 'en', 'Routes to here');
    expect(html).toContain('Zhongshan');
    expect(html).toContain('Routes to here');
    expect(html).toMatch(/Every \d+ min/i);
    expect(metroCardHtml(sheet, 'en', null)).not.toContain('ms-plan');
  });

  it('draws the tapped station’s exits only, the nearest filled when the rider is close', () => {
    const m = marks.find(k => k.stations.includes('G14'))!;
    const far = metroSelection(net, m, 'G14', null, 'en');
    expect(far.exits.length).toBeGreaterThan(2);
    expect(far.exits.some(e => e.near)).toBe(false);
    const e0 = far.exits[0]!;
    const near = metroSelection(net, m, 'G14', { lat: e0.at[1], lon: e0.at[0] }, 'en');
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
  it('finds the station by any word for a train station', () => {
    const en = (q: string) => searchMetroStations(net, marks, q, 'en').map(r => [r.name, r.score]);
    expect(names('台北火車站')).toEqual(names('台北車站'));
    // After the stops named so: MRT 板橋 is beside the train station.
    expect(searchMetroStations(net, marks, '板橋車站', 'zh-Hant').map(r => [r.name, r.score])).toEqual([['板橋', 2]]);
    expect(en('banqiao train station')).toEqual([['Banqiao', 2]]);
    expect(en('taipei train station')).toEqual([['Taipei Main', 0]]);
    expect(en('taipei main railway station')).toEqual([['Taipei Main', 0]]);
    for (const end of ['sta', 'stat', 'stati', 'statio', 'sta.']) expect(en(`taipei train ${end}`), end).toEqual([['Taipei Main', 0]]);
    // The train station 鶯歌火車站 is a street away from MRT 鶯歌車站: its own stops come first.
    expect(names('鶯歌車站')).toEqual(['鶯歌車站']);
    expect(searchMetroStations(net, marks, '鶯歌車站', 'zh-Hant')[0]!.score).toBe(0);
    expect(searchMetroStations(net, marks, '鶯歌火車站', 'zh-Hant').map(r => [r.name, r.score])).toEqual([['鶯歌車站', 2]]);
    // Not a station of another kind in that city, nor any for the word alone.
    expect(en('taoyuan train station')).toEqual([]);
    expect(names('火車站')).toEqual([]);
    expect(en('train station')).toEqual([]);
  });
  it('a row names a real station of its complex, at its place, and 台北車站 is the BL/R building, not the Airport MRT’s', () => {
    for (const [complex, members] of net.complexes) {
      const row = searchMetroStations(net, marks, metroStationSheet(net, complex, at('10:00'), 'zh-Hant')!.name, 'zh-Hant', null, 99).find(
        r => r.complex === complex,
      );
      const s = members.find(m => m.id === row?.station);
      expect(s, complex).toBeDefined();
      expect(distM(s!.lat, s!.lon, row!.lat, row!.lon), complex).toBeLessThan(150);
    }
    expect(searchMetroStations(net, marks, '台北車站', 'zh-Hant')[0]!.station).toBe('BL12');
  });
  it('"MRT" and "Sta." say a station, not which', () => {
    expect(metroSearchKey('MRT Shilin Sta.')).toBe('shilin');
    expect(names('mrt shilin')[0]).toBe('士林');
    expect(names('mrt')).toEqual([]);
  });
  it('keeps a station while the word Station is being typed after its name', () => {
    const at = (q: string) => {
      const rows = searchMetroStations(net, marks, q, 'en');
      return [rows[0]?.name, metroSectionAt(rows)];
    };
    for (const end of ['', ' ', ' s', ' st', ' sta', ' stat', ' stati', ' statio', ' station'])
      expect(at(`taipei main${end}`), end).toEqual(['Taipei Main', 'first']);
    expect(at('Taipei City Hall Stat')).toEqual(['Taipei City Hall', 'first']);
    // Another word, or an s that begins a word of a name, is not that.
    expect(at('taipei main street')[0]).toBeUndefined();
    expect(at('taipei stadium')[0]).toBeUndefined();
    expect(at('zhongshan s')[0]).toMatch(/School$/);
    expect(at('10 stat')[0]).toBeUndefined();
  });
  it('a name that holds every typed word goes near the top, one that only contains the letters last', () => {
    const at = (q: string) => {
      const rows = searchMetroStations(net, marks, q, 'en');
      return [rows[0]?.name, metroSectionAt(rows)];
    };
    expect(at('taipei city hall')).toEqual(['Taipei City Hall', 'first']);
    expect(at('city hall')).toEqual(['Taipei City Hall', 'near']);
    expect(at('hall city')).toEqual(['Taipei City Hall', 'near']);
    expect(at('mrt city hall')).toEqual(['Taipei City Hall', 'near']);
    expect(at('紀念堂')[1]).toBe('near');
    expect(at('ilong')).toEqual(['Huilong', 'last']);
    expect(at('R11')[1]).toBe('last');
    expect(at('city hospital')[0]).toBeUndefined();
  });
  it('finds the airport terminals as people call the airport', () => {
    for (const q of ['taoyuan airport', 'Taoyuan International Airport', '桃園機場', '桃園國際機場', '桃園機場第一航廈'])
      expect(names(q)[0], q).toBe('機場第一航廈');
    expect(names('songshan airport')).toEqual(['松山機場']);
    // Only the city: the stations named after it, not the airport.
    for (const q of ['桃', '桃園', '桃園站', 'tao', 'taoyuan', 'taoyuan station'])
      expect(
        names(q).filter(n => n.startsWith('機場')),
        q,
      ).toEqual([]);
    expect(names('桃園')).toEqual(expect.arrayContaining(['桃園體育園區', '高鐵桃園']));
  });
  it('finds a station by either side of a slash, and not by the word "Station"', () => {
    expect(searchMetroStations(net, marks, '世貿', 'zh-Hant')[0]).toMatchObject({ name: '台北101/世貿', score: 0 });
    expect(searchMetroStations(net, marks, 'world trade', 'en')[0]).toMatchObject({ score: 1 });
    expect(searchMetroStations(net, marks, 'stat', 'en').filter(r => r.score <= 2)).toEqual([]);
  });
  it('of equal matches the nearest come first, never above a better match', () => {
    const near = (q: string, lat: number, lon: number) => searchMetroStations(net, marks, q, 'zh-Hant', { lat, lon }).map(r => r.name);
    expect(near('醫院', 25.0418, 121.5165)[0]).toBe('台大醫院');
    expect(near('醫院', 24.9994, 121.5581)[0]).toBe('萬芳醫院');
    // A name that starts with the query: one order wherever the rider is, so 台北車站 is there from Muzha and Nangang too.
    for (const q of ['台北', 'taipei', '中山', '南港'])
      for (const [lat, lon] of [
        [24.988, 121.57],
        [25.052, 121.607],
      ] as const)
        expect(near(q, lat, lon), q).toEqual(names(q));
    expect(near('台北', 24.988, 121.57)).toContain('台北車站');
    const en = searchMetroStations(net, marks, 'taipei', 'en', { lat: 25.052, lon: 121.607 });
    expect(en.map(r => r.name)).toContain('Taipei Main');
  });
  it('"taipei" finds 台北車站 in the Chinese app too, in the order the English app has', () => {
    expect(names('taipei')).toContain('台北車站');
    const complexes = (lang: 'en' | 'zh-Hant') => searchMetroStations(net, marks, 'taipei', lang).map(r => r.complex);
    expect(complexes('zh-Hant')).toEqual(complexes('en'));
  });
  it('台北 and "taipei" list the main station first in both languages', () => {
    for (const q of ['台北', '臺北', 'taipei'])
      for (const lang of ['en', 'zh-Hant'] as const)
        expect(
          searchMetroStations(net, marks, q, lang)[0]!
            .lines.map(l => l.id)
            .sort(),
          `${q} ${lang}`,
        ).toEqual(['A', 'BL', 'R']);
    expect(searchMetroStations(net, marks, '台北', 'en').map(r => r.name)).toContain('Taipei Arena');
  });
  it('lists the few stations that hold a common word whole, and only the nearest of many', () => {
    const en = (q: string) => searchMetroStations(net, marks, q, 'en').map(r => r.name);
    expect(en('university')).toContain('National Taipei University');
    expect(en('university').length).toBeLessThanOrEqual(6);
    expect(en('park')).toHaveLength(3);
  });
  it('finds a district office without its 區', () => {
    expect(names('新店公所')).toEqual(['新店區公所']);
    expect(names('新店區公所')).toEqual(['新店區公所']);
  });
  it('101 is a station too', () => {
    expect(wantsMetro('101')).toBe(true);
    expect(names('101')).toEqual(['台北101/世貿']);
    expect(metroSectionAt(searchMetroStations(net, marks, '101', 'en'))).toBe('near');
    for (const q of ['1', '10', '1011']) expect(wantsMetro(q), q).toBe(false);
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

describe('MRT station card: review fixes (2026-12-15)', () => {
  const dirs = (v: ReturnType<typeof metroRowView> | undefined) => (v?.kind === 'dirs' ? v.dirs.map(d => `${d.text} ${d.trail}`) : []);
  it('pairs each last train with where it goes (A1: 老街溪 23:08, then the airport 23:38)', () => {
    expect(dirs(rows('A1', at('22:45')).A)).toEqual(['往 老街溪 末班 23:08']);
    expect(dirs(rows('A1', at('23:20')).A)).toEqual(['往 機場第二航廈 末班 23:38']);
  });
  it('joins branch termini with / and keeps one terminus on a branch', () => {
    expect(rows('O11', at('08:30')).O).toMatchObject({ kind: 'line', text: '南勢角 ⇄ 蘆洲/迴龍' });
    expect(rows('V05', at('08:30')).V).toMatchObject({ kind: 'line', text: '紅樹林 ⇄ 崁頂/淡水漁人碼頭' });
    expect(rows('O15', at('08:30')).O).toMatchObject({ kind: 'line', text: '南勢角 ⇄ 迴龍' });
    // near the last trains a branched direction gets one line per branch, each its own time
    expect(dirs(rows('O11', at('00:30', 17)).O)).toEqual(
      expect.arrayContaining([expect.stringMatching(/^往 蘆洲 末班/), expect.stringMatching(/^往 迴龍 末班/)]),
    );
  });
  it('a terminus reads 往 its one way', () => {
    const r = rows('BL01', at('08:30'));
    expect(r.BL).toMatchObject({ kind: 'line', text: '往 南港展覽館' });
    expect(r.LB).toMatchObject({ kind: 'line', text: '往 鶯桃福德' });
  });
  it('a direction not yet running says its first train, never "last train gone"', () => {
    const r = dirs(rows('R11', at('06:02')).R);
    expect(r.some(t => t.includes('末班已過'))).toBe(false);
    expect(r).toEqual(expect.arrayContaining([expect.stringMatching(/首班 06:0\d$/)]));
  });
  it('one full name, its 站 never doubled', () => {
    expect(metroFullName('台北車站', 'zh-Hant')).toBe('捷運台北車站');
    expect(metroFullName('中山', 'zh-Hant')).toBe('捷運中山站');
    expect(metroFullName('Taipei Main Station', 'en')).toBe('Taipei Main Station');
    expect(metroFullName('Zhongshan', 'en')).toBe('Zhongshan Station');
    const html = metroCardHtml(metroStationSheet(net, 'BL12', at('10:00'), 'zh-Hant')!, 'zh-Hant', '到這裡的路線');
    expect(html).toContain('捷運台北車站，');
    expect(html).not.toContain('台北車站站');
  });
  it('a one-line station has no discs in its title', () => {
    expect(metroCardHtml(metroStationSheet(net, 'BL03', at('10:00'), 'zh-Hant')!, 'zh-Hant', '到這裡的路線')).not.toContain('ms-discs');
    expect(metroCardHtml(metroStationSheet(net, 'BL12', at('10:00'), 'zh-Hant')!, 'zh-Hant', '到這裡的路線')).toContain('ms-discs');
  });
  it('exit labels as on the signs, one per place', () => {
    expect(exitLabel('A1-E3')).toBe('3');
    expect(exitLabel('A2-E1A')).toBe('1A');
    expect(exitLabel('LB01-3')).toBe('3');
    expect(exitLabel('M8')).toBe('M8');
    expect(exitLabel('0')).toBe('');
    const tpe = marks.find(k => k.stations.includes('BL12'))!;
    const labels = metroSelection(net, tpe, net.stationById.get('BL12')!.complex, null, 'en')
      .exits.map(e => e.label)
      .filter(Boolean);
    expect(labels.filter(l => l === 'M8')).toHaveLength(1);
    expect(labels.every(l => !/-/.test(l))).toBe(true);
  });
});

describe('MRT station taps: the disc tapped, and city zooms', () => {
  const card = {
    html: '',
    open: false,
    showMetro(h: string) {
      this.html = h;
      this.open = true;
    },
    close() {
      this.open = false;
    },
    isOpen() {
      return this.open;
    },
    kind: 'metro',
  };
  /** `below`: how far (points) the BL12 disc is under the map's centre. */
  const make = (zoom: number, below = 0, pitch = 0, fovDeg = 25) => {
    const tpe = marks.find(k => k.stations.includes('BL12'))!;
    const center: [number, number] = [tpe.lon, tpe.lat + (below * metresPerPt(zoom, tpe.lat)) / 110_574];
    const reveals: [number, number][] = [];
    const sels: unknown[] = [];
    const opened: ({ lat: number; lon: number } | null)[] = [];
    const plans: object[] = [];
    const s = createMetroStations(net, {
      lang: () => 'zh-Hant',
      now: () => at('10:00'),
      card,
      select: sel => sels.push(sel),
      camera: () => ({ center, zoom, bearing: 0, pitch, framing: { top: 100, bottom: 60 } }),
      settled: then => then(),
      room: () => ({ height: 800, cardTop: 400, fovDeg }), // the band's middle is at 420, the room above the card's at 250
      reveal: c => reveals.push(c),
      announce: () => {},
      planTo: p => plans.push(p),
      fix: () => null,
      opened: at => opened.push(at),
    });
    return { s, reveals, sels, opened, plans };
  };
  it('a search row puts the line discs on the title line after the name, not on a second line', () => {
    const { s } = make(13);
    const sec = s.section('西門')!;
    expect(sec.at).toBe('first');
    const text = sec.html.match(/<span class="search-hit-text"[^>]*>(.*?)<\/button>/)![1]!;
    expect(text).toMatch(/^西門<span class="ms-hit-lines">/);
    expect(text).not.toContain('<small');
  });
  it('a tap on the Airport MRT disc rings that disc, not the BL/R one', () => {
    const a1 = marks.find(k => k.stations.includes('A1'))!;
    const { s, sels } = make(16.8);
    const hit = s.hitsAt([a1.lon, a1.lat])[0]!;
    expect(hit).toMatchObject({ kind: 'metroStation', id: a1.stations[0] });
    s.tap(hit.kind === 'metroStation' ? hit.id : '');
    expect(sels.at(-1)).toMatchObject({ at: [a1.lon, a1.lat] });
  });
  it('a station opened from search plans to the same end as the planner’s row for it; one opened by its disc, to that building', () => {
    const { s, plans } = make(16.8);
    const press = () => s.click({ closest: () => ({}) } as unknown as HTMLElement);
    s.section('台北車站');
    s.openFromSearch(0);
    press();
    const row = searchMetroStations(net, marks, '台北車站', 'zh-Hant')[0]!;
    const picked = pickerRows(
      { query: '台北車站', offerYou: true, recents: [], stops: [], places: [], placeState: null, stations: [row] },
      'zh-Hant',
    )[0]!;
    expect(picked.kind === 'station' && picked.end).toEqual({ kind: 'place', ...plans[0] });
    expect(plans[0]).toMatchObject({ station: 'BL12', anyPlatform: true });
    s.tap('A1');
    press();
    expect(plans[1]).toMatchObject({ station: 'A1' });
    expect(plans[1]).not.toHaveProperty('anyPlatform');
  });
  it('below z14 only the disc itself is a station tap', () => {
    const tpe = marks.find(k => k.stations.includes('BL12'))!;
    const z = METRO_NEAR_TAP_ZOOM - 1;
    const off = 16 * metresPerPt(z, tpe.lat);
    const lon = tpe.lon + off / (111_320 * Math.cos((tpe.lat * Math.PI) / 180));
    const { s } = make(z);
    expect(s.hitsAt([lon, tpe.lat]).filter(h => h.kind === 'metroStation' && h.id === tpe.stations[0])).toEqual([]);
    expect(s.hitsAt([tpe.lon, tpe.lat]).length).toBeGreaterThan(0);
  });
  it('a tap at city zoom moves the map to the station, centred above the card', () => {
    const tpe = marks.find(k => k.stations.includes('BL12'))!;
    const { s, reveals } = make(13);
    s.tap(tpe.stations[0]!);
    expect(reveals).toHaveLength(1);
    const [lon, lat] = reveals[0]!;
    expect(lon).toBeCloseTo(tpe.lon, 6);
    // the centre sits below it: the station shows midway between the top chrome and the card
    expect(((tpe.lat - lat) * 110_574) / metresPerPt(16.8, tpe.lat)).toBeCloseTo(420 - 250, 3);
  });
  it.each([25, 36.87])(
    'on a tilted map (field of view %d°) the station is framed by its place on screen: the centre lies farther off',
    fov => {
      const tpe = marks.find(k => k.stations.includes('BL12'))!;
      const { s, reveals } = make(13, 0, 52, fov);
      s.tap(tpe.stations[0]!);
      const p = (52 * Math.PI) / 180,
        g = ((tpe.lat - reveals[0]![1]) * 110_574) / metresPerPt(16.8, tpe.lat); // along the ground, in points at the centre
      expect((g * Math.cos(p)) / (1 + (g * Math.sin(p)) / (400 / Math.tan((fov * Math.PI) / 360)))).toBeCloseTo(420 - 250, 3);
    },
  );
  it('waits for the card to stop moving, then measures it', () => {
    let top = 463,
      now = 0,
      ran = 0;
    const frames: (() => void)[] = [];
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    vi.stubGlobal('requestAnimationFrame', (f: () => void) => frames.push(f));
    whenStill(() => top)(() => ran++);
    const frame = (ms: number) => ((now += ms), frames.shift()?.());
    frame(100);
    top = 418; // the sheet under it grew
    frame(16);
    frame(100);
    expect(ran).toBe(0);
    frame(30);
    expect(ran).toBe(1);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
  it('close in, a tap moves the map only when the card or the top chrome covers the station', () => {
    const moves = (below: number) => {
      const { s, reveals } = make(17.2, below);
      s.tap(marks.find(k => k.stations.includes('BL12'))!.stations[0]!);
      return reveals.length;
    };
    expect(moves(-150)).toBe(0); // at 270 pt, in the open
    expect(moves(-40)).toBe(1); // at 380 pt: its ring runs under the card
    expect(moves(100)).toBe(1); // under the card
    expect(moves(-340)).toBe(1); // at 80 pt: under the search bar
    expect(moves(-300)).toBe(1); // at 120 pt: its ring runs under the search bar
  });
  it('names the open station on the map, again when the language changes', () => {
    const { s, sels } = make(16.8);
    s.tap(marks.find(k => k.stations.includes('BL12'))!.stations[0]!);
    expect(sels.at(-1)).toMatchObject({ name: '台北車站' });
    s.relabel();
    expect(sels).toHaveLength(2);
  });
  it('says where an opened station is (the home sheet ranks around it), the station itself, not the camera centre', () => {
    const tpe = marks.find(k => k.stations.includes('BL12'))!;
    const { s, opened } = make(13);
    s.tap(tpe.stations[0]!);
    expect(opened).toEqual([{ lat: tpe.lat, lon: tpe.lon }]);
    s.close();
    expect(opened.at(-1)).toBeNull(); // closed: the home sheet's stop highlight may come back
  });
});

describe('search status counts stations as stations', () => {
  it('names them apart from places', () => {
    expect(searchResultsStatus([], 'zh-Hant', 0, 2)).toBe('找到 0 個公車結果、2 個捷運站');
    expect(searchResultsStatus([], 'en', 1, 1)).toBe('0 bus results, 1 MRT station and 1 place found');
  });
});
