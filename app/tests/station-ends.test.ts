// A trip that ends at an MRT station ends there whichever way the rider chose the station: every way in goes through core/planner
// stationOf and stationExits. And a station of two buildings a walk apart (台北車站's red and blue lines, and its Airport MRT) costs that
// walk, before Start too. On the real network (metro.json), through the planner and the trip controller.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { metroStationName, parseMetroNetwork } from '../src/core/metro';
import { metroFullName, searchMetroStations } from '../src/core/metro-station';
import { metroMarks, metroShortName } from '../src/core/metro-style';
import type { PlanPoint } from '../src/core/navigation';
import { buildAddressBook } from '../src/core/places/address-book';
import { buildPlaceIndex, searchPlaces } from '../src/core/places/place-search';
import { parsePois } from '../src/core/places/pois';
import type { Places } from '../src/core/places/transfer';
import { buildTransitNetwork, walkSeconds } from '../src/core/planner/network';
import { plan, stationEnd, stationOf, type Itinerary, type RailLeg, type WalkLeg } from '../src/core/planner/router';
import { startTrip, type TripFix } from '../src/core/trip/trip';
import { WalkNow } from '../src/core/trip/walk-now';
import type { ArrivalsResult, StaticIndex } from '../src/core/types';
import { optionSteps } from '../src/features/plan/model';
import { pickerRows } from '../src/features/plan/picker';
import { placeRows } from '../src/features/search/place-rows';
import { placeEndpoint } from '../src/features/search/places';
import { TripController, type TripSteps } from '../src/features/trip/controller';

const INDEX = {
  version: 1,
  builtAt: 0,
  sourceUpdatedAt: '',
  locations: {},
  routes: {},
  sequences: {},
  visitsByLocation: {},
  stats: { visits: 0, droppedVisits: 0, syntheticLocations: 0 },
} as unknown as StaticIndex;
const metro = parseMetroNetwork(JSON.parse(readFileSync(new URL('../public/geo/metro.json', import.meta.url)).toString('utf8')))!;
const NET = buildTransitNetwork(INDEX, metro);
const marks = metroMarks(metro);
const T0 = Date.parse('2026-12-16T10:00+08:00');
const north = (p: { lat: number; lon: number }, m: number) => ({ lat: p.lat + m / 111_195, lon: p.lon });
const st = (id: string) => {
  const { lat, lon } = metro.stationById.get(id)!;
  return { lat, lon };
};
const exitOf = (station: string, exit: string) => {
  const { lat, lon } = metro.exits.find(e => e.station === station && e.exit === exit)!;
  return { lat, lon };
};
/** A station tapped on the map (its disc or card), and one picked by name. */
const disc = (id: string): PlanPoint => ({ kind: 'place', name: metro.stationById.get(id)!.nameZh, ...st(id), station: id });
const byName = (q: string): PlanPoint => {
  const row = pickerRows(
    {
      query: q,
      stops: [],
      places: [],
      recents: [],
      offerYou: false,
      placeState: 'ready',
      stations: searchMetroStations(metro, marks, q, 'zh-Hant'),
    },
    'zh-Hant',
  )[0]!;
  if (row.kind !== 'station') throw new Error(row.kind);
  return row.end;
};
/** The main search's place row of a POI: `category` as the place data files it. */
async function place(name: string, category: string, p: { lat: number; lon: number }): Promise<PlanPoint> {
  const at = [p.lat, p.lon].map(v => String(Math.round(v * 1e5)));
  const index = buildPlaceIndex(
    parsePois(['n1', name, '', '0', ...at, '', '', ''].join('\t') + '\n', `${category}\n`),
    await buildAddressBook([]),
  );
  const places = { index, gazetteer: { byId: new Map(), areas: [] } } as unknown as Places;
  return placeEndpoint(placeRows(places, searchPlaces(index, name), 'zh-Hant', null)[0]!);
}
const planTo = (from: PlanPoint, to: PlanPoint) =>
  plan(NET, {
    from: { lat: from.lat, lon: from.lon, ...stationEnd(from) },
    to: { lat: to.lat, lon: to.lon, ...stationEnd(to) },
    departAt: T0,
  });
const lines = (it: Itinerary) => it.legs.flatMap(l => (l.kind === 'rail' ? [l.line] : []));

/** The trip Start makes of `it`, with the fixes that `go` feeds it. */
function trip(to: PlanPoint, it: Itinerary, steps?: TripSteps) {
  let now = T0;
  let fix: TripFix | null = null;
  let onFix: (f: TripFix) => void = () => {};
  const c = new TripController({
    index: () => INDEX,
    network: () => NET,
    lang: () => 'en',
    now: () => now,
    arrivals: () => Promise.resolve({ arrivals: [], fetchedAt: now } as unknown as ArrivalsResult),
    fix: () => fix,
    onFix: fn => ((onFix = fn), () => {}),
    after: () => () => {},
  });
  const start = () => c.start({ name: to.name, lat: to.lat, lon: to.lon, ...stationEnd(to) }, it, { steps });
  start();
  const go = (p: { lat: number; lon: number }, s: number) => {
    now += s * 1000;
    fix = { ...p, at: now, accuracy: 10 };
    onFix(fix);
    return c.trip!.stage;
  };
  /** Out of the station by the exit at `p` after `underS` without a fix, then on from it at walking pace; the stages passed. */
  const outAt = (p: { lat: number; lon: number }, underS = 300) =>
    Array.from({ length: 8 }, (_, k) => go(north(p, -k * 12), k ? 15 : underS));
  return { c, go, outAt, start };
}
/** On board: at the platform it boards at, then between stations. */
function ride(t: ReturnType<typeof trip>, it: Itinerary) {
  const l = it.legs.find((l): l is RailLeg => l.kind === 'rail')!;
  t.go(l.from, 600);
  // Fixes along the first half of the way, then none (below ground).
  const half = l.path.slice(1, Math.ceil(l.path.length / 2) + 1);
  for (const [lon, lat] of half) t.go({ lat: lat!, lon: lon! }, 30);
  expect(t.c.trip!.stage).toMatch(/ride|getOff/);
}

describe('a trip to 士林 (R16) ends at its exit 2, about 70 m from its middle, however it was chosen', () => {
  const out = exitOf('R16', '2');
  const ways: [string, () => PlanPoint | Promise<PlanPoint>][] = [
    ['its disc or card', () => disc('R16')],
    ['its row in the planner’s search', () => byName('士林')],
    ['that row from the recents (stored, read back)', () => JSON.parse(JSON.stringify(byName('士林'))) as PlanPoint],
    [
      'a recent kept before rows said which station they are',
      () => {
        const { kind, name, lat, lon } = byName('士林');
        return { kind, name, lat, lon };
      },
    ],
    ['the station as a place in the main search', () => place('士林', 'public_transport=station', north(st('R16'), 60))],
    ['its building as a place', () => place('捷運士林站', 'building=train_station', st('R16'))],
    ['a pin dropped on it', () => ({ kind: 'pin', name: '', ...north(st('R16'), 30) })],
    ['a bus stop at it', () => ({ kind: 'stop', name: '捷運士林站', ...north(st('R16'), 40), locationId: 'tpe:x' })],
  ];
  it.each(ways)('%s', async (_, way) => {
    const to = await way();
    const it0 = planTo(disc('R14'), to).itineraries.find(i => i.legs.at(-1)!.kind === 'rail')!;
    expect(it0, 'the plan ends on the train').toBeTruthy();
    const t = trip(to, it0);
    ride(t, it0);
    const stages = t.outAt(out);
    expect(stages.at(-1)).toBe('arrived');
    expect(stages).not.toContain('finalWalk');
  });

  it('a place that is not a station is walked to: a bike dock named after it, a hospital beside its own', async () => {
    const dock = await place('捷運士林站', 'amenity=bicycle_rental', north(st('R16'), 90));
    const hospital = await place('萬芳醫院', 'amenity=hospital', north(st('BR04'), 78));
    for (const p of [dock, hospital]) expect(stationEnd(p)).toEqual({});
    expect(planTo(disc('BR01'), hospital).itineraries.every(i => i.legs.at(-1)!.kind === 'walk')).toBe(true);
  });
  it('every station’s row kept from before is still that station', () => {
    for (const s of metro.stations)
      for (const lang of ['zh-Hant', 'en'] as const) {
        const m = marks.find(x => x.stations.includes(s.id))!;
        const old = {
          kind: 'place' as const,
          name: metroFullName(metroShortName(metroStationName(s, lang)), lang),
          lat: m.lat,
          lon: m.lon,
        };
        const end = stationOf(NET, { ...old, ...stationEnd(old) });
        expect(metro.stationById.get(end.station ?? '')?.complex, `${s.id} ${old.name}`).toBe(s.complex);
      }
  });
  it('a place beside a station’s middle, left by a far exit: the walk to it is still shown', async () => {
    const shop = await place('公館商店', 'shop=books', north(st('BL12'), 40));
    const it0 = planTo(disc('BL18'), shop).itineraries.find(i => lines(i).join() === 'BL' && i.legs.at(-1)!.kind === 'rail')!;
    const pin: PlanPoint = { kind: 'pin', name: '', lat: shop.lat, lon: shop.lon };
    for (const to of [shop, pin]) {
      const t = trip(to, it0);
      ride(t, it0);
      const stages = t.outAt(exitOf('BL12', 'M2'));
      expect(stages).toContain('finalWalk');
      expect(stages).not.toContain('arrived');
    }
  });
  it('a train station of another railway, farther off, is not the MRT’s', async () => {
    const far = await place('板橋', 'public_transport=station', north(st('BL07'), 400));
    expect(planTo(disc('BL05'), far).itineraries.every(i => i.legs.at(-1)!.kind === 'walk')).toBe(true);
  });
});

describe('台北車站: two buildings, ten minutes apart', () => {
  const A12 = disc('A12');
  const firstWalk = (it: Itinerary) => it.legs[0] as WalkLeg;
  const M4 = exitOf('BL12', 'M4');

  it('from the red and blue lines’ building to the airport: the published 10 minutes first', () => {
    for (const from of [disc('BL12'), disc('R10')]) {
      const it0 = planTo(from, A12).itineraries[0]!;
      expect(lines(it0)).toEqual(['A']);
      const w = firstWalk(it0);
      expect(w.kind).toBe('walk');
      expect((w.arriveAt - w.departAt) / 60_000).toBe(10);
      expect(w.change).toEqual({ estimated: true, throughGates: true });
      expect((it0.legs[1] as RailLeg).from.exit).toBeUndefined();
      const step = optionSteps(it0, INDEX, 'en', { origin: from.name, originYou: false, destination: A12.name })[1]!;
      expect(step).toMatchObject({
        kind: 'walk',
        min: 10,
        gates: true,
        maps: null,
        aria: 'Walk about 10 min (estimated), exit and re-enter the gates',
      });
    }
  });
  it('from the Airport MRT’s own building: no walk', () => {
    expect(planTo(disc('A1'), A12).itineraries[0]!.legs[0]!.kind).toBe('rail');
  });
  it('a complex’s other building typed by its own name or code starts there', () => {
    expect(byName('新埔')).toMatchObject({ name: '捷運新埔站', station: 'BL08' });
    expect(byName('新埔民生')).toMatchObject({ name: '捷運新埔民生站', station: 'Y17' });
    expect(byName('A1')).toMatchObject({ name: '捷運台北車站', station: 'A1' });
    expect(planTo(byName('新埔民生'), disc('Y14')).itineraries[0]!.legs[0]!.kind).toBe('rail');
  });
  it('after Start, on the way there: the walk left from where the rider is, not still 10 minutes', () => {
    const it0 = planTo(disc('BL12'), A12).itineraries[0]!;
    const near = { ...north(st('A1'), 120), at: T0 };
    const s = { ...startTrip({ name: A12.name, ...st('A12') }, it0, null), last: near };
    const w = firstWalk(new WalkNow().of(s, undefined, NET).itinerary);
    expect((w.arriveAt - w.departAt) / 60_000).toBeLessThan(7);
    // 120 m of street and the way down.
    const down = NET.rail!.platformS[NET.indexOf.get('metro:A1')!]!;
    expect((w.arriveAt - w.departAt) / 1000).toBeGreaterThan(walkSeconds(120) + down - 5);
    // And no jump down to a street estimate with the first steps (板橋: 11 minutes, then 6).
    const banqiao = planTo(disc('BL07'), disc('Y14')).itineraries[0]!;
    const off = { ...north(st('BL07'), 20), at: T0 };
    const first = new WalkNow().of({ ...startTrip({ name: 'Y14', ...st('Y14') }, banqiao, null), last: off }, undefined, NET);
    const left = firstWalk(first.itinerary);
    expect((left.arriveAt - left.departAt) / 60_000).toBeGreaterThan(9);
  });
  it('from the street at exit M4: not by M4, which is the other building’s', () => {
    const w = firstWalk(planTo({ kind: 'pin', name: '', ...M4 }, A12).itineraries[0]!);
    expect((w.arriveAt - w.departAt) / 60_000).toBeGreaterThan(8);
  });

  it('from the airport to the tapped red and blue building: past the Airport MRT’s exits, over at its own', () => {
    const to = disc('BL12');
    const it0 = planTo(A12, to).itineraries.find(i => lines(i).join() === 'A')!;
    const w = it0.legs.at(-1) as WalkLeg;
    expect((w.arriveAt - w.departAt) / 60_000).toBe(10);
    const t = trip(to, it0);
    ride(t, it0);
    expect(t.outAt(exitOf('A1', 'A1-E2'))).not.toContain('arrived');
    expect(t.c.trip!.stage).toBe('finalWalk');
    expect(t.outAt(M4, 420).at(-1)).toBe('arrived');
  });
  it('from the airport to 台北車站 by name: over at the Airport MRT’s own exit', () => {
    const to = byName('台北車站');
    const it0 = planTo(A12, to).itineraries.find(i => lines(i).join() === 'A')!;
    expect(it0.legs.at(-1)!.kind).toBe('rail');
    const t = trip(to, it0);
    ride(t, it0);
    expect(t.outAt(exitOf('A1', 'A1-E2')).at(-1)).toBe('arrived');
  });
  it('by the red line to the tapped Airport MRT: past exit M4, over at its own', () => {
    const to = disc('A1');
    const it0 = planTo(disc('R14'), to).itineraries.find(i => lines(i).join() === 'R')!;
    const t = trip(to, it0);
    ride(t, it0);
    expect(t.outAt(M4)).not.toContain('arrived');
    expect(t.outAt(exitOf('A1', 'A1-E2'), 420).at(-1)).toBe('arrived');
  });
});

describe('a start at a station of two buildings, by its name or by its disc', () => {
  // name, the metro line's trip (station, destination), the second building's (station, destination), minutes between them, its lines
  const FIVE = [
    ['台北車站', 'R10', 'R14', 'A1', 'A12', 10, 'R/BL'],
    ['三重', 'O15', 'O12', 'A2', 'A8', 7, 'O'],
    ['板橋', 'BL07', 'BL10', 'Y16', 'Y14', 11, 'BL'],
    ['新埔', 'BL08', 'BL10', 'Y17', 'Y19', 9, 'BL'],
    ['紅樹林', 'R27', 'R22', 'V01', 'V05', 6, 'R'],
  ] as const;
  const best = (from: PlanPoint, to: string) => planTo(from, disc(to)).itineraries[0]!;
  const steps = (it: Itinerary, lang: 'en' | 'zh-Hant', you = false) =>
    optionSteps(it, INDEX, lang, { origin: 'x', originYou: you, destination: 'y' }).find(s => s.kind === 'ride')!;
  const old = (name: string, station: string): PlanPoint => ({ kind: 'place', name: metroFullName(name, 'zh-Hant'), ...st(station) });

  it.each(FIVE)('%s', (name, main, mainTo, second, secondTo, min, from) => {
    // By name (also as saved before rows carried the station, pinned at either building): on at either building, no walk counted.
    for (const start of [byName(name), old(name, main), old(name, second)]) {
      const a = best(start, mainTo);
      expect((a.legs[0] as RailLeg).from.locationId).toBe(`metro:${main}`);
      expect(steps(a, 'en')).not.toHaveProperty('note');
      const b = best(start, secondTo);
      expect((b.legs[0] as RailLeg).from.locationId).toBe(`metro:${second}`);
      // The second building's train says how far it is from the metro line's, unless the trip starts where the rider is.
      const lines = from.includes('/') ? `the ${from} lines` : `the ${from} line`;
      expect(steps(b, 'en')).toMatchObject({ note: `~${min} min walk from ${lines}, not included` });
      expect(steps(b, 'zh-Hant')).toMatchObject({ note: `從 ${from} 線走來約 ${min} 分，未計入` });
      expect(steps(b, 'en').aria).toContain(`, about ${min} min walk from ${lines}, not included in the trip time`);
      expect(steps(b, 'en', true)).not.toHaveProperty('note');
    }
    // By its disc: that building, and the walk to the other one's train.
    const walk = (it: Itinerary) => (it.legs[0]!.kind === 'walk' ? (it.legs[0]!.arriveAt - it.legs[0]!.departAt) / 60_000 : 0);
    expect([walk(best(disc(main), mainTo)), walk(best(disc(second), secondTo))]).toEqual([0, 0]);
    expect([walk(best(disc(main), secondTo)), walk(best(disc(second), mainTo))]).toEqual([min, min]);
    expect(steps(best(disc(main), secondTo), 'en')).not.toHaveProperty('note');
  });
  it('the second building named itself (新埔民生, A2): it, with the walk to the other one', () => {
    for (const [q, to, min] of [
      ['新埔民生', 'BL10', 9],
      ['A2', 'O12', 7],
    ] as const) {
      const w = best(byName(q), to).legs[0] as WalkLeg;
      expect([w.kind, (w.arriveAt - w.departAt) / 60_000]).toEqual(['walk', min]);
    }
    for (const [q, to] of [
      ['新埔民生', 'Y14'],
      ['A1', 'A12'],
    ] as const)
      expect(steps(best(byName(q), to), 'en')).not.toHaveProperty('note');
  });
  it.each(FIVE)(
    '%s after Start: the walk from the other building is counted, in the minutes and the arrival',
    (name, main, _to, second, to, min) => {
      const it0 = best(byName(name), to);
      const now = new WalkNow();
      const at = (p: { lat: number; lon: number }, s: number, stage: 'walk' | 'wait' = 'walk') =>
        now.of({ ...startTrip({ name: to, ...st(to) }, it0, null), stage, last: { ...p, at: T0 + s * 1000 } }, undefined, NET).itinerary;
      const first = at(st(main), 0);
      const w = first.legs[0] as WalkLeg;
      expect(Math.abs((w.arriveAt - w.departAt) / 60_000 - min)).toBeLessThan(0.6);
      const late = first.arriveAt - it0.arriveAt;
      expect(Math.abs(late / 60_000 - min)).toBeLessThan(0.6);
      expect(first.legs.at(-1)!.arriveAt - it0.legs.at(-1)!.arriveAt).toBe(late);
      // With no fix nobody knows: the plan as it was, note and all.
      const blind = now.of(startTrip({ name: to, ...st(to) }, it0, null), undefined, NET).itinerary;
      expect(blind).toBe(it0);
      // On the platform, on time by that: the arrival stays, and there is no note.
      const there = at(st(second), min * 60, 'wait');
      expect(there.arriveAt).toBeGreaterThan(it0.arriveAt + (min - 1) * 60_000);
      expect(steps(there, 'en')).not.toHaveProperty('note');
    },
  );
  it('a late start stays in the arrival through a change of trains, and a new plan starts afresh', () => {
    const it0 = planTo(disc('R22'), disc('A12')).itineraries.find(
      i => i.legs.map(l => (l.kind === 'rail' ? l.line : '')).join('') === 'RA',
    )!;
    const now = new WalkNow();
    const s = startTrip({ name: 'A12', ...st('A12') }, it0, null);
    const start = now.of({ ...s, last: { ...north(st('R22'), 700), at: T0 } }, undefined, NET).itinerary;
    const late = start.arriveAt - it0.arriveAt;
    expect(late).toBeGreaterThan(5 * 60_000);
    const second = it0.legs.map(l => l.kind).lastIndexOf('rail');
    const over = { ...s, bus: second, last: { ...st('R10'), at: T0 + 1_800_000 } };
    const change = now.of(over, undefined, NET).itinerary;
    expect(change.arriveAt - it0.arriveAt).toBe(late);
    expect(change.legs[second - 1]!.arriveAt - it0.legs[second - 1]!.arriveAt).toBe(late);
    const fresh = { ...it0, departAt: it0.departAt + 1000, arriveAt: it0.arriveAt + 1000 };
    expect(now.of({ ...over, itinerary: fresh }, undefined, NET).itinerary.arriveAt).toBe(fresh.arriveAt);
  });
  it.each([
    ['R10', 'R16', '05:15'],
    ['BL12', 'BL18', '05:30'],
    ['台北車站', 'A12', '05:00'],
  ])('before the first train (%s to %s, %s): a late rider still takes it', (from, to, clock) => {
    const at = Date.parse(`2026-12-16T${clock}+08:00`);
    const start = from === '台北車站' ? byName(from) : disc(from);
    const it0 = plan(NET, { from: start, to: disc(to), departAt: at }).itineraries[0]!;
    const here = from === '台北車站' ? st('BL12') : north(st(from), 670);
    const s = { ...startTrip({ name: to, ...st(to) }, it0, null), last: { ...here, at } };
    const shown = new WalkNow().of(s, undefined, NET).itinerary;
    expect(shown.legs[0]!.kind).toBe('walk');
    expect(Math.abs(shown.arriveAt - it0.arriveAt)).toBeLessThan(2 * 60_000);
  });
  it('near the last train: never a later one', () => {
    const at = Date.parse('2026-12-16T23:20+08:00');
    const it0 = plan(NET, { from: byName('台北車站'), to: disc('A12'), departAt: at }).itineraries[0]!;
    const s = { ...startTrip({ name: 'A12', ...st('A12') }, it0, null), last: { ...st('BL12'), at } };
    const train = new WalkNow().of(s, undefined, NET).itinerary.legs.find(l => l.kind === 'rail') as RailLeg;
    expect(train.departAt).toBeLessThan(train.lastTrainAt! + 60_000);
  });
  it('standing still, the walk is still ahead: the arrival moves on, and back at the start it does not jump', () => {
    const it0 = planTo(disc('BL12'), disc('A12')).itineraries[0]!;
    const now = new WalkNow();
    const at = (m: number, min: number) => {
      const s = { ...startTrip({ name: 'A12', ...st('A12') }, it0, null), last: { ...north(st('BL12'), m), at: T0 + min * 60_000 } };
      return (now.of(s, undefined, NET).itinerary.arriveAt - it0.arriveAt) / 60_000;
    };
    expect(at(0, 0)).toBe(0);
    expect(at(0, 5)).toBeCloseTo(5, 0);
    expect(Math.abs(at(30, 10) - 10)).toBeLessThan(1.5);
    expect(Math.abs(at(30, 20) - 20)).toBeLessThan(1.5);
    expect(at(5, 20)).toBeCloseTo(20, 0);
  });
  it('its steps start at the rider while they walk there, and at the station once on the platform; started again, no delay is left', () => {
    const it0 = planTo(disc('BL12'), disc('A12')).itineraries[0]!;
    const seen: [boolean, number][] = [];
    const t = trip(disc('A12'), it0, (it, _lang, fromYou) => (seen.push([fromYou, it.arriveAt - it0.arriveAt]), []));
    expect(t.go(north(st('BL12'), 900), 60)).toBe('walk');
    expect(seen.at(-1)![0]).toBe(true);
    expect(seen.at(-1)![1]).toBeGreaterThan(60_000);
    expect(t.go(st('A1'), 900)).toBe('wait');
    expect(seen.at(-1)![0]).toBe(false);
    expect(seen.at(-1)![1]).toBeGreaterThan(60_000);
    t.start();
    t.go(st('A1'), 1);
    expect(t.c.trip!.stage).toBe('wait');
    expect(seen.at(-1)).toEqual([false, 0]);
  });
  it('no fix underground: the walk is not taken to start later and later, nor the ride after it', () => {
    const it0 = planTo(disc('BL18'), disc('BL01')).itineraries[0]!;
    const s = { ...startTrip({ name: 'BL01', ...st('BL01') }, it0, null), last: { ...north(st('BL18'), 200), at: T0 } };
    const now = new WalkNow();
    const at = (min: number) => now.of(s, undefined, NET, T0 + min * 60_000).itinerary.arriveAt;
    const first = at(0);
    for (const min of [1, 5, 15, 25]) expect(at(min) - first).toBeLessThanOrEqual(60_000);
    const riding = now.of({ ...s, stage: 'ride' }, undefined, NET, T0 + 25 * 60_000).itinerary.arriveAt;
    expect(riding - first).toBeLessThanOrEqual(60_000);
  });
  it('after Start at the train’s own building: the plan’s arrival, but for the way down', () => {
    const it0 = best(byName('台北車站'), 'A12');
    const s = { ...startTrip({ name: 'A12', ...st('A12') }, it0, null), last: { ...st('A1'), at: T0 } };
    expect(new WalkNow().of(s, undefined, NET).itinerary.arriveAt - it0.arriveAt).toBeLessThan(4 * 60_000);
  });
});
