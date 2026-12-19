// core/fares/metro: the MRT fare tables (public/geo/metro-fares.json) as a fare scheme: station-pair lookup, through fares between
// operators, ticket classes, and the bus ↔ MRT transfer discount once the train ride has a price.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { fareRegistry, tripFare } from '../src/core/fares/engine';
import { greaterTaipeiScheme } from '../src/core/fares/greater-taipei';
import { metroFareScheme, METRO_AUTHORITY, parseMetroFares, type MetroFareData } from '../src/core/fares/metro';
import { DEFAULT_RIDER, type FareLegInput, type RiderProfile } from '../src/core/fares/types';

/** A train ride through `stations` (entered at the first, left at the last). */
const train = (stations: string[], boardAt = 0, minutes = 20): FareLegInput => ({
  mode: 'metro',
  authority: METRO_AUTHORITY,
  routeId: 'metro:X-1:0',
  direction: 0,
  stopIds: stations,
  boarding: 0,
  alighting: stations.length - 1,
  boardAt,
  alightAt: boardAt + minutes * 60_000,
});

// Two operators: X (X1–X3) and Y (Y1, Y2). X's triangle: X1–X2 20, X1–X3 25, X2–X3 0 (not listed).
const DATA: MetroFareData = {
  snapshot: '2026-12-10',
  operators: [
    { id: 'XOP', updatedAt: '2026-08-06', stations: ['X1', 'X2', 'X3'], fares: [20, 25, 0] },
    { id: 'YOP', updatedAt: '2026-12-10', stations: ['Y1', 'Y2'], fares: [30] },
  ],
};
const REG = fareRegistry([metroFareScheme(DATA)]);
const fare = (leg: FareLegInput, rider: RiderProfile = DEFAULT_RIDER) => REG.schemeFor(leg)!.legFare(leg, rider);

describe('metro fare scheme', () => {
  it('prices a ride by the stations it enters and leaves by, the same both ways', () => {
    expect(fare(train(['X1', 'X2']))).toMatchObject({ status: 'exact', price: { min: 20, max: 20 }, reasons: [] });
    expect(fare(train(['X3', 'X2', 'X1'])).price).toEqual({ min: 25, max: 25 });
    expect(fare(train(['Y2', 'Y1'])).price).toEqual({ min: 30, max: 30 });
    expect(fare(train(['X1', 'X3'])).provenance).toMatchObject({
      scheme: 'greater-taipei-metro',
      sources: [{ name: 'TDX Rail/Metro/ODFare/XOP (snapshot 2026-12-10)', updatedAt: '2026-08-06' }],
    });
  });

  it('reads only the stations between boarding and alighting', () => {
    expect(fare({ ...train(['X3', 'X1', 'X2', 'Y1']), boarding: 1, alighting: 2 }).price).toEqual({ min: 20, max: 20 });
  });

  it('leaves a through ride between two operators unknown, never a sum of two fares', () => {
    expect(fare(train(['X1', 'X2', 'Y1', 'Y2']))).toMatchObject({ status: 'unknown', reasons: ['throughFare'] });
    // Out and back on one operator's line through another's is a through fare too.
    expect(fare(train(['X1', 'Y1', 'Y2', 'X3']))).toMatchObject({ status: 'unknown', reasons: ['throughFare'] });
  });

  it('is unknown for a pair the table lacks, an unknown station, and other ticket classes', () => {
    expect(fare(train(['X2', 'X3'])).reasons).toEqual(['noFareData']);
    expect(fare(train(['X1', 'Z9'])).reasons).toEqual(['noFareData']);
    expect(fare(train(['X1'])).reasons).toEqual(['noFareData']);
    expect(fare(train(['X1', 'X3']), { fareClass: 'senior', payment: 'card' }).reasons).toEqual(['noPriceForClass']);
    expect(fare(train(['X1', 'X3']), { fareClass: 'adult', payment: 'cash' }).reasons).toEqual(['noPriceForClass']);
  });

  it('takes the bus → MRT transfer discount off a priced train ride', () => {
    const reg = fareRegistry([greaterTaipeiScheme({ feeds: [], notes: () => undefined }), metroFareScheme(DATA)]);
    const bus: FareLegInput = { ...train(['tpe:SA', 'tpe:SB']), mode: 'bus', authority: 'tpe', routeId: 'tpe:R1' };
    const t = tripFare(reg, [bus, train(['X1', 'X3'], bus.alightAt + 5 * 60_000)], DEFAULT_RIDER);
    expect(t.applied).toEqual([{ kind: 'transfer', leg: 1, amount: 8, rule: 'gtp-bus-mrt-transfer' }]);
    expect(t.legs[1]!.pays).toEqual({ min: 17, max: 17 });
    // The Airport MRT lists no bus transfer discount, either way; the Circular line does.
    const airport = { ...train(['X1', 'X3'], bus.alightAt + 5 * 60_000), lines: ['A'] };
    expect(tripFare(reg, [bus, airport], DEFAULT_RIDER).applied).toEqual([]);
    expect(
      tripFare(
        reg,
        [
          { ...airport, boardAt: 0, alightAt: 0 },
          { ...bus, boardAt: 60_000 },
        ],
        DEFAULT_RIDER,
      ).applied,
    ).toEqual([]);
    expect(tripFare(reg, [bus, { ...airport, lines: ['Y'] }], DEFAULT_RIDER).applied).toHaveLength(1);
    // A ride joined across lines gets it only if every line it rode does.
    expect(tripFare(reg, [bus, { ...airport, lines: ['BL', 'A'] }], DEFAULT_RIDER).applied).toEqual([]);
  });
});

describe('parseMetroFares', () => {
  it('rejects what is not a fare file, and skips a table of the wrong size', () => {
    expect(parseMetroFares(null)).toBeNull();
    expect(parseMetroFares({ version: 2, operators: [] })).toBeNull();
    const d = parseMetroFares({
      version: 1,
      snapshot: '2026-12-10',
      operators: [
        ['A', '2026-01-01', ['A1', 'A2'], [20]],
        ['B', '2026-01-01', ['B1', 'B2', 'B3'], [20, 25]],
        ['C', '2026-01-01', ['C1', 'C2'], ['x']],
      ],
    })!;
    expect(d.operators.map(o => o.id)).toEqual(['A']);
  });
});

describe('the shipped fare tables (public/geo/metro-fares.json)', () => {
  const data = parseMetroFares(JSON.parse(readFileSync(new URL('../public/geo/metro-fares.json', import.meta.url), 'utf8')))!;
  const reg = fareRegistry([metroFareScheme(data)]);
  const price = (...stations: string[]) => reg.schemeFor(train(stations))!.legFare(train(stations), DEFAULT_RIDER).price?.min;

  it('holds every operator the planner rides', () => {
    expect(data.operators.map(o => o.id)).toEqual(['TRTC', 'NTMC', 'NTDLRT', 'NTALRT', 'TYMC']);
  });

  it('matches published adult fares', () => {
    expect(price('BL01', 'BL12')).toBe(40); // 頂埔 → 台北車站
    expect(price('BL12', 'BL01')).toBe(40);
    expect(price('A1', 'A12')).toBe(160); // 台北車站 → 機場第一航廈 (Airport MRT, card)
    expect(price('Y07', 'Y20')).toBe(40); // Circular line
    expect(price('V01', 'V11')).toBe(25); // Danhai light rail
  });

  it('leaves Taipei Metro ↔ Circular line inside the gates unknown', () => {
    // 頂埔 → 板橋 (Blue), change to the Circular line inside the gates, on to 大坪林.
    const f = reg.schemeFor(train(['BL01', 'BL07', 'Y16', 'Y07']))!.legFare(train(['BL01', 'BL07', 'Y16', 'Y07']), DEFAULT_RIDER);
    expect(f).toMatchObject({ status: 'unknown', reasons: ['throughFare'] });
  });
});
