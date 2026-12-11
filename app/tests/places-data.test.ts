import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { districtAt, parseGazetteer, regionAt, regionOf } from '../src/core/places/gazetteer';
import { aliasesOf, parsePois } from '../src/core/places/pois';
import { readTar } from '../src/core/places/tar';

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
});

describe('parsePois', () => {
  const f = tar('osm.LIE.pois.tar');
  const t = parsePois(text(f.get('pois.tsv')), text(f.get('cats.tsv')));

  it('reads every POI with its category and point', () => {
    expect(t.id).toHaveLength(40);
    for (let i = 0; i < t.id.length; i++) {
      expect(t.id[i]).toMatch(/^[nwa]\d+$/);
      expect(t.name[i]).not.toBe('');
      expect(t.categories[t.category[i]!]).toMatch(/^[a-z_:]+=/);
      // Lienchiang (Matsu) lies around 26°N 120°E
      expect(t.lat[i]! / 1e5).toBeGreaterThan(25.9);
      expect(t.lat[i]! / 1e5).toBeLessThan(26.4);
      expect(t.lon[i]! / 1e5).toBeGreaterThan(119.8);
      expect(t.lon[i]! / 1e5).toBeLessThan(120.6);
    }
  });

  it('splits aliases, Chinese first', () => {
    const i = t.id.findIndex((_, k) => t.aliases[k] !== '' && t.aliasesEn[k] !== '');
    const want = [...t.aliases[i]!.split(';'), ...t.aliasesEn[i]!.split(';')];
    expect(i).toBeGreaterThanOrEqual(0);
    expect(aliasesOf(t, i)).toEqual(want);
  });

  it('rejects a malformed line', () => {
    expect(() => parsePois('n1\tx\n', 'amenity=cafe\n')).toThrow(/fields/);
    expect(() => parsePois('n1\tx\t\t3\t1\t1\t\t\t\n', 'amenity=cafe\n')).toThrow(/category/);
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
