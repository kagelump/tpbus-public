import { describe, expect, it } from 'vitest';
import {
  BIKE_MIN_NATIVE,
  bikeStationAddress,
  bikeStationLabel,
  bikeStationName,
  bikeStationsAllowed,
  parseBikeCatalog,
} from '../src/core/bike-stations';
import { sortHitCandidates } from '../src/renderer-api/interaction';

const file = {
  license: 'OGDL',
  snapshot: '2026-12-10',
  stations: [
    [
      'TPE500101001',
      121.5436,
      25.02605,
      '捷運科技大樓站',
      'MRT Technology Bldg. Sta.',
      28,
      '復興南路二段235號前',
      'No.235, Sec. 2, Fuxing S. Rd.',
    ],
    ['NWT500201001', 121.3999, 25.14678, '下庄市場', '', 20, '舊城路21號(前)', ''],
    ['TPE500101001', 121, 25, 'duplicate', '', 1, '', ''],
    ['bad', 'x', 25, 'no lon', '', 1, '', ''],
    'not a row',
  ],
};

describe('parseBikeCatalog', () => {
  it('reads station rows, skipping duplicates and malformed rows', () => {
    const c = parseBikeCatalog(file)!;
    expect(c.snapshot).toBe('2026-12-10');
    expect(c.stations.map(s => s.id)).toEqual(['TPE500101001', 'NWT500201001']);
    expect(c.byId.get('NWT500201001')).toMatchObject({ lon: 121.3999, lat: 25.14678, docks: 20, nameEn: '' });
  });

  it('rejects a file that is not a catalog', () => {
    expect(parseBikeCatalog(null)).toBeNull();
    expect(parseBikeCatalog({ stations: 'no' })).toBeNull();
  });

  it('names and addresses fall back to Chinese where the source has no English', () => {
    const c = parseBikeCatalog(file)!,
      [a, b] = c.stations as [(typeof c.stations)[0], (typeof c.stations)[0]];
    expect(bikeStationName(a, 'en')).toBe('MRT Technology Bldg. Sta.');
    expect(bikeStationName(a, 'zh-Hant')).toBe('捷運科技大樓站');
    expect(bikeStationName(b, 'en')).toBe('下庄市場');
    expect(bikeStationAddress(b, 'en')).toBe('舊城路21號(前)');
  });
});

describe('bikeStationsAllowed', () => {
  it('is on for the web and for app binaries from BIKE_MIN_NATIVE', () => {
    expect(bikeStationsAllowed(false, null)).toBe(true);
    expect(bikeStationsAllowed(true, BIKE_MIN_NATIVE)).toBe(true);
    expect(bikeStationsAllowed(true, '9.0.0')).toBe(true);
  });

  it('is off for older binaries, even on a newer OTA bundle, and when the binary version is unknown', () => {
    expect(bikeStationsAllowed(true, '1.2.3')).toBe(false);
    expect(bikeStationsAllowed(true, '1.1.9')).toBe(false);
    expect(bikeStationsAllowed(true, null)).toBe(false);
    expect(bikeStationsAllowed(true, 'garbage')).toBe(false);
  });
});

describe('bikeStationLabel', () => {
  it('is the name, then the brand and the dock total (never a live count)', () => {
    const c = parseBikeCatalog(file)!,
      a = c.stations[0]!;
    expect(bikeStationLabel(a, 'en')).toBe(`MRT Technology Bldg. Sta.\nYouBike 2.0 · ${a.docks} docks`);
    expect(bikeStationLabel(a, 'zh-Hant')).toBe(`捷運科技大樓站\nYouBike 2.0 · ${a.docks} 個車柱`);
    expect(bikeStationLabel({ ...a, docks: 0 }, 'en')).toBe('MRT Technology Bldg. Sta.\nYouBike 2.0');
  });
});

describe('bike station tap ranking', () => {
  const stop = (d: number) => ({ kind: 'stop' as const, placeId: 'p', locationId: 'l', screenDistancePt: d });
  const bike = (d: number) => ({ kind: 'bikeStation' as const, id: 'TPE1', screenDistancePt: d });
  it('a tap on the badge itself beats a stop whose touch area overlaps it', () => {
    expect(sortHitCandidates([stop(8), bike(3)]).map(t => t.kind)).toEqual(['bikeStation', 'stop']);
  });
  it('a tap on the stop marker, or near but off the badge, still opens the stop', () => {
    expect(sortHitCandidates([bike(9), stop(2)]).map(t => t.kind)).toEqual(['stop', 'bikeStation']);
    expect(sortHitCandidates([bike(14), stop(18)]).map(t => t.kind)).toEqual(['stop', 'bikeStation']);
  });
});
