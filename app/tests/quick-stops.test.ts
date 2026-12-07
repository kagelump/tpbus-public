import { describe, expect, it } from 'vitest';
import { fromQuickRows, QuickStopsKeeper, quickSignature, toQuickRows, type QuickRow } from '../src/data/quick-stops';
import type { Place } from '../src/core/types';

const place: Place = {
  id: 'place:tpe:1',
  name: '民生敦化路口',
  nameEn: 'Minsheng Dunhua Intersection',
  lat: 25.0581234567,
  lon: 121.5491234567,
  locations: [
    { id: 'tpe:10', name: '民生敦化路口', address: '民生東路', lat: 25.0582, lon: 121.549, bearing: 'E' },
    { id: 'tpe:11', name: '民生敦化路口', address: '民生東路', lat: 25.058, lon: 121.5492, bearing: 'W' },
  ],
};

describe('quick stops copy', () => {
  it('keeps what the map draws: ids, positions, names and label weight', () => {
    const back = fromQuickRows(JSON.parse(JSON.stringify(toQuickRows([place], () => 42))))!;
    expect(back.places).toHaveLength(1);
    const p = back.places[0]!;
    expect(p).toMatchObject({ id: place.id, name: place.name, nameEn: place.nameEn });
    expect(p.lat).toBeCloseTo(place.lat, 6);
    expect(p.locations.map(l => [l.id, l.lat, l.lon])).toEqual([
      ['tpe:10', 25.0582, 121.549],
      ['tpe:11', 25.058, 121.5492],
    ]);
    expect(back.weight.get(place.id)).toBe(42);
  });
  it('omits a missing English name', () => {
    const back = fromQuickRows(toQuickRows([{ ...place, nameEn: undefined }], () => 1))!;
    expect('nameEn' in back.places[0]!).toBe(false);
  });
  it('rejects anything that is not a list of rows', () => {
    for (const bad of [undefined, null, {}, [], [[1, 2]], [['id', 'n', '', 1, 2, 3, 'not-a-list']]]) expect(fromQuickRows(bad)).toBeNull();
  });
});

describe('quickSignature', () => {
  const rows = (p: Place, w = 1) => toQuickRows([p], () => w);
  it('is the same for the same stops, and changes when anything the map draws changes', () => {
    const sig = quickSignature(rows(place));
    expect(quickSignature(rows(structuredClone(place)))).toBe(sig); // rebuilt or re-fetched, unchanged
    expect(quickSignature(rows({ ...place, lat: place.lat + 0.0001 }))).not.toBe(sig); // moved, same count
    expect(quickSignature(rows({ ...place, name: '民生復興路口' }))).not.toBe(sig); // renamed
    expect(quickSignature(rows(place, 2))).not.toBe(sig); // label weight
    expect(quickSignature(toQuickRows([place, { ...place, id: 'ntpc:place:2' }], () => 1))).not.toBe(sig); // added
  });
});

describe('QuickStopsKeeper (#149)', () => {
  const weight = () => 1;
  const moved: Place = { ...place, lat: place.lat + 0.001 };
  const sigOf = (p: Place) => quickSignature(toQuickRows([p], weight));
  function setup(ok = true) {
    const writes: string[] = [];
    let due: (() => void) | null = null;
    const timers = {
      set: (fn: () => void) => ((due = fn), 1),
      clear: () => void (due = null),
    };
    const keeper = new QuickStopsKeeper(
      async (rows: QuickRow[], sig: string) => {
        expect(quickSignature(rows)).toBe(sig);
        writes.push(sig);
        return ok;
      },
      4000,
      timers,
    );
    return { keeper, writes, fire: () => due?.(), timerSet: () => due !== null };
  }

  it('writes new data after the delay', async () => {
    const t = setup();
    t.keeper.found(null);
    t.keeper.offer([place], weight);
    expect(t.writes).toEqual([]);
    t.fire();
    await Promise.resolve();
    expect(t.writes).toEqual([sigOf(place)]);
  });

  it('writes at once when the app is hidden before the delay ends, and only once', async () => {
    const t = setup();
    t.keeper.found(null);
    t.keeper.offer([place], weight);
    await t.keeper.flush(); // visibilitychange → hidden
    await t.keeper.flush(); // then pagehide
    expect(t.writes).toEqual([sigOf(place)]);
    expect(t.timerSet()).toBe(false);
  });

  it('writes on a fresh install even before the launch read has answered', async () => {
    const t = setup();
    t.keeper.offer([place], weight);
    await t.keeper.flush();
    expect(t.writes).toEqual([sigOf(place)]);
  });

  it('does not rewrite a copy that already holds the same stops', async () => {
    const t = setup();
    t.keeper.found(sigOf(place));
    t.keeper.offer([structuredClone(place)], weight);
    await t.keeper.flush();
    expect(t.writes).toEqual([]);
  });

  it('rewrites when a stop moves but the count does not', async () => {
    const t = setup();
    t.keeper.found(sigOf(place));
    t.keeper.offer([moved], weight);
    await t.keeper.flush();
    expect(t.writes).toEqual([sigOf(moved)]);
  });

  it('rewrites a copy made before signatures once', async () => {
    const t = setup();
    t.keeper.found(null);
    t.keeper.offer([place], weight);
    await t.keeper.flush();
    t.keeper.offer([place], weight);
    await t.keeper.flush();
    expect(t.writes).toEqual([sigOf(place)]);
  });

  it('writes only the newest of several offers', async () => {
    const t = setup();
    t.keeper.found(null);
    t.keeper.offer([place], weight);
    t.keeper.offer([moved], weight);
    t.fire();
    await Promise.resolve();
    expect(t.writes).toEqual([sigOf(moved)]);
  });

  it('tries again after a failed write', async () => {
    const t = setup(false);
    t.keeper.found(null);
    t.keeper.offer([place], weight);
    await t.keeper.flush();
    t.keeper.offer([place], weight);
    await t.keeper.flush();
    expect(t.writes).toEqual([sigOf(place), sigOf(place)]);
  });
});
