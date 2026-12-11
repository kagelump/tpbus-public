import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { districtAt, parseGazetteer, regionAt, regionOf } from '../src/core/places/gazetteer';
import { aliasesOf, parsePois, PoiBuilder, poiId, poiName } from '../src/core/places/pois';
import { joinColumn, rowAt, textAt } from '../src/core/places/text-column';
import { readTar, member } from '../src/core/places/tar';

const dir = join(__dirname, 'fixtures/places');
const tar = (name: string) => readTar(new Uint8Array(readFileSync(join(dir, name))));
const text = (b: Uint8Array | undefined) => new TextDecoder().decode(b);

describe('readTar', () => {
  it('splits an archive into its files', () => {
    expect([...tar('osm.admin.tar').keys()]).toEqual(['gazetteer.tsv', 'polygons-100m.txt']);
  });

  it('rejects a damaged header or a truncated file', () => {
    const buf = new Uint8Array(readFileSync(join(dir, 'osm.admin.tar')));
    const bad = buf.slice();
    bad[0] = bad[0]! ^ 1;
    expect(() => readTar(bad)).toThrow(/checksum/);
    expect(() => readTar(buf.subarray(0, 1024))).toThrow(/truncated/);
  });

  it('says which file is missing instead of reading it as empty', () => {
    expect(() => member(tar('osm.admin.tar'), 'pois.tsv')).toThrow(/no pois.tsv/);
    expect(member(tar('osm.admin.tar'), 'gazetteer.tsv').length).toBeGreaterThan(0);
  });
});

describe('TextColumn', () => {
  it('joins values and maps an offset back to its row', () => {
    const c = joinColumn(['台北車站', '', '松山']);
    expect([0, 1, 2].map(i => textAt(c, i))).toEqual(['台北車站', '', '松山']);
    expect(rowAt(c, c.text.indexOf('車站'))).toBe(0);
    expect(rowAt(c, c.text.indexOf('松山'))).toBe(2);
    expect(joinColumn([]).text).toBe('');
    expect(() => joinColumn(['a\nb'])).toThrow(/newline/);
  });
});

describe('parsePois', () => {
  const f = tar('osm.LIE.pois.tar');
  const t = parsePois(text(f.get('pois.tsv')), text(f.get('cats.tsv')));

  it('reads every POI with its category and point', () => {
    expect(t.count).toBe(40);
    const tsv = text(f.get('pois.tsv')).split('\n');
    for (let i = 0; i < t.count; i++) {
      const row = tsv[i]!.split('\t');
      expect([poiId(t, i), textAt(t.name, i), textAt(t.nameEn, i), textAt(t.address, i)]).toEqual([row[0], row[1], row[2], row[6]]);
      expect(textAt(t.name, i)).not.toBe('');
      expect(t.categories[t.category[i]!]).toMatch(/^[a-z_:]+=/);
      // Lienchiang (Matsu) lies around 26°N 120°E
      expect(t.lat[i]! / 1e5).toBeGreaterThan(25.9);
      expect(t.lat[i]! / 1e5).toBeLessThan(26.4);
      expect(t.lon[i]! / 1e5).toBeGreaterThan(119.8);
      expect(t.lon[i]! / 1e5).toBeLessThan(120.6);
    }
  });

  it('splits aliases, Chinese first', () => {
    let i = 0;
    while (i < t.count && !(textAt(t.aliases, i) && textAt(t.aliasesEn, i))) i++;
    const want = [...textAt(t.aliases, i).split(';'), ...textAt(t.aliasesEn, i).split(';')];
    expect(i).toBeGreaterThanOrEqual(0);
    expect(aliasesOf(t, i)).toEqual(want);
  });

  it('rejects a malformed line', () => {
    expect(() => parsePois('n1\tx\n', 'amenity=cafe\n')).toThrow(/fields/);
    expect(() => parsePois('n1\tx\t\t3\t1\t1\t\t\t\n', 'amenity=cafe\n')).toThrow(/category/);
    expect(() => parsePois('r1\tx\t\t0\t1\t1\t\t\t\n', 'amenity=cafe\n')).toThrow(/id r1/);
  });

  it("joins several files, mapping each file's categories onto one list", () => {
    const b = new PoiBuilder();
    b.add('n1\t台北車站\tTaipei Main Station\t1\t2504700\t12151700\t\t\t\n', 'amenity=cafe\nrailway=station\n');
    b.add('n2\t板橋車站\t\t0\t2501400\t12146300\t\t\t\n', 'railway=station\n');
    const j = b.finish();
    expect(j.count).toBe(2);
    expect([...j.category].map(c => j.categories[c])).toEqual(['railway=station', 'railway=station']);
    expect([poiId(j, 1), j.lat[1]]).toEqual(['n2', 2501400]);
    // English mode shows the English name when there is one, else the Chinese name
    expect([poiName(j, 0, 'en'), poiName(j, 1, 'en'), poiName(j, 0, 'zh-Hant')]).toEqual(['Taipei Main Station', '板橋車站', '台北車站']);
  });
});

describe('gazetteer', () => {
  const f = tar('osm.admin.tar');
  const gaz = parseGazetteer(text(f.get('gazetteer.tsv')), text(f.get('polygons-100m.txt')));
  const pt = (lat: number, lon: number) => [Math.round(lat * 1e5), Math.round(lon * 1e5)] as const;

  it('reads counties and districts, with every district under its county', () => {
    const counties = gaz.areas.filter(a => a.level === 4).map(a => a.region);
    expect(counties.sort()).toEqual(['KEE', 'TPE']);
    const districts = gaz.areas.filter(a => a.level !== 4);
    expect(districts.length).toBe(12 + 7);
    for (const d of districts) expect(['TPE', 'KEE']).toContain(regionOf(gaz, d));
    expect(districts.find(d => d.name === '信義區' && regionOf(gaz, d) === 'TPE')?.nameEn).toMatch(/Xinyi/);
  });

  it('finds the district and county at a point', () => {
    expect(districtAt(gaz, ...pt(25.034, 121.5645))?.name).toBe('信義區'); // Taipei 101
    expect(regionAt(gaz, ...pt(25.0478, 121.517))).toBe('TPE'); // Taipei Main Station
    expect(regionAt(gaz, ...pt(25.1316, 121.7392))).toBe('KEE'); // Keelung Station
    expect(regionAt(gaz, ...pt(25.0129, 121.4625))).toBe(''); // Banqiao: New Taipei is not in this fixture
    expect(regionAt(gaz, ...pt(25.2, 122.2))).toBe(''); // at sea
  });
});
