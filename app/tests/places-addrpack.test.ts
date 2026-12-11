import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  canonicalNumber,
  findGroup,
  forEachDoor,
  indexAddrPack,
  locateDoor,
  numberText,
  parseStreets,
  streetAt,
  streetAtOffset,
  type AddrPack,
} from '../src/core/places/addrpack';
import { readTar } from '../src/core/places/tar';

// Fixtures and their expected decodes come from tpbus-geodata's reference decoder (fixtures/places/make_fixtures.py).
const dir = join(__dirname, 'fixtures/places');
const load = (name: string): AddrPack => {
  const files = readTar(new Uint8Array(readFileSync(join(dir, `${name}.addresses.tar`))));
  return indexAddrPack(files.get('addresses.bin')!, parseStreets(new TextDecoder().decode(files.get('streets.tsv'))));
};
const expected = (name: string) =>
  JSON.parse(readFileSync(join(dir, `${name}.addresses.json`), 'utf8')) as { header: object; doors: [number, string, number, number][] };
const allDoors = (p: AddrPack) => {
  const out: [number, string, number, number][] = [];
  forEachDoor(p, (...d) => out.push(d));
  return out;
};

describe('addrpack reader', () => {
  it.each(['synthetic', 'osm.LIE'])('decodes %s exactly as the reference decoder does', name => {
    const p = load(name);
    const want = expected(name);
    expect(p.header).toEqual(want.header);
    expect(allDoors(p)).toEqual(want.doors);
  });

  it('reads the streets with their city and district', () => {
    const t = load('synthetic').streets;
    expect(streetAt(t, 1)).toEqual({ city: '臺北市', district: '中正區', street: '重慶南路一段10巷' });
    expect(streetAt(t, 2)).toEqual({ city: '新北市', district: '板橋區', street: '文化路一段' });
    expect(t.areas).toHaveLength(2);
    expect(streetAtOffset(t, t.names.text.indexOf('10巷'))).toBe(1);
    expect(streetAtOffset(t, t.names.text.indexOf('文化'))).toBe(2);
    expect(() => parseStreets('臺北市\t中正區\n')).toThrow(/bad streets/);
  });

  it('normalizes a house number the way the encoder does', () => {
    expect(canonicalNumber('84號之1')).toEqual([0, 84, 1]);
    expect(canonicalNumber('84-1')).toEqual([0, 84, 1]);
    expect(canonicalNumber(' ８４號 ')).toEqual([0, 84, 0]);
    expect(canonicalNumber('臨3之2')).toEqual([1, 3, 2]);
    expect(canonicalNumber('建9')).toEqual([2, 9, 0]);
    expect(canonicalNumber('76;78')).toBeNull();
    expect(canonicalNumber('65之10之1號')).toBeNull();
    expect(numberText(1, 3, 2)).toBe('臨3之2');
  });

  it('rejects a file it cannot read', () => {
    const files = readTar(new Uint8Array(readFileSync(join(dir, 'synthetic.addresses.tar'))));
    const bin = files.get('addresses.bin')!;
    const streets = parseStreets(new TextDecoder().decode(files.get('streets.tsv')));
    const other = bin.slice();
    other[4] = 2;
    expect(() => indexAddrPack(other, streets)).toThrow(/schema 2/);
    expect(() => indexAddrPack(bin.subarray(0, bin.length - 1), streets)).toThrow(/truncated/);
    const longer = new Uint8Array(bin.length + 1);
    longer.set(bin);
    expect(() => indexAddrPack(longer, streets)).toThrow(/trailing/);
    expect(() => indexAddrPack(bin, parseStreets('臺北市\t中正區\t重慶南路一段\n'))).toThrow(/streets/);
  });
});

describe('locateDoor', () => {
  const p = load('synthetic');

  it('finds the groups by street, prefix and side', () => {
    expect(findGroup(p, 0, 0, 0)).toBe(0);
    expect(findGroup(p, 0, 0, 1)).toBe(1);
    expect(findGroup(p, 0, 2, 1)).toBeGreaterThan(1);
    expect(findGroup(p, 1, 1, 0)).toBe(-1);
  });

  it('returns a known number exactly, however it is written', () => {
    expect(locateDoor(p, 0, '122號')).toEqual({ lat: 2504000, lon: 12151200, precision: 'exact' });
    expect(locateDoor(p, 0, '5-2')).toMatchObject({ lat: 2503851, precision: 'exact' });
    expect(locateDoor(p, 0, '５之３')).toMatchObject({ lat: 2503853, precision: 'exact' });
    expect(locateDoor(p, 0, '臨7')).toMatchObject({ lat: 2503860, precision: 'exact' });
    expect(locateDoor(p, 1, '76;78')).toMatchObject({ lat: 2504110, precision: 'exact' });
  });

  it('interpolates a missing number between its neighbours on the same side', () => {
    expect(locateDoor(p, 0, '116')).toEqual({ lat: 2503966, lon: 12151230, precision: 'approximate' });
    expect(locateDoor(p, 0, '3')).toMatchObject({ lat: 2503825, lon: 12151375, precision: 'approximate' });
    expect(locateDoor(p, 2, '194')).toMatchObject({ lat: 2501450, lon: 12146350, precision: 'approximate' });
  });

  it('puts an unknown sub-number at its base number', () => {
    expect(locateDoor(p, 0, '5之9')).toEqual({ lat: 2503850, lon: 12151350, precision: 'approximate' });
  });

  it('never extrapolates, crosses a gap past its limits, or guesses an unknown irregular number', () => {
    expect(locateDoor(p, 0, '130')).toBeNull();
    expect(locateDoor(p, 0, '60')).toBeNull();
    expect(locateDoor(p, 0, '7')).toBeNull();
    expect(locateDoor(p, 0, '臨9')).toBeNull();
    expect(locateDoor(p, 0, '116', { maxGap: 5, maxSpanM: 400 })).toBeNull();
    expect(locateDoor(p, 0, '116', { maxGap: 40, maxSpanM: 10 })).toBeNull();
    expect(locateDoor(p, 1, '80;82')).toBeNull();
    expect(locateDoor(p, 2, '17號')).toBeNull();
  });
});
