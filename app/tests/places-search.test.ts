import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { addPack, buildAddressBook, readSource, streetPoint } from '../src/core/places/address-book';
import { addressSources, buildPlaceIndex, Match, searchAddress, searchPlaces } from '../src/core/places/place-search';
import { parsePois } from '../src/core/places/pois';

const dir = join(__dirname, 'fixtures/places');
const file = (name: string) => new Uint8Array(readFileSync(join(dir, name)));
const OSM = file('synthetic.addresses.tar');
const GOV = file('synthetic-gov.addresses.tar');
// one county's OSM addresses, its house numbers loaded
const addresses = await buildAddressBook([{ layer: 'osm', region: 'TPE', tar: OSM }]);
addPack(addresses, 0, readSource(OSM));
const tsv = (rows: string[][]) => rows.map(r => r.join('\t')).join('\n') + '\n';
// id name name_en cat lat lon address aliases aliases_en
const pois = parsePois(
  tsv([
    ['w23641610', '臺北車站', 'Taipei main station', '1', '2504765', '12151705', '臺北市中正區北平西路3號', '台北車站;北車', ''],
    ['n1', '台北車站', 'Taipei main station', '0', '2504624', '12151748', '', '臺北車站', ''],
    ['n2', '台北車站', 'Taipei Main Station', '0', '2263000', '12030000', '', '', ''],
    ['a8015477', '國立臺灣大學', 'National Taiwan University', '2', '2501633', '12154196', '', '臺大;台大;Guólì Táiwān Dàxué', 'NTU'],
    ['n3', '北車停車場', '', '3', '2504700', '12151800', '', '', ''],
    ['n4', '重慶南路書店', '', '3', '2504000', '12151200', '', '', ''],
  ]),
  'railway=station\npublic_transport=station\namenity=university\namenity=parking\n',
);
const ix = buildPlaceIndex(pois, addresses);
const names = (q: string, near?: { lat: number; lon: number }) =>
  searchPlaces(ix, q, { near }).map(h => (h.kind === 'poi' ? h.id : h.kind === 'street' ? `street:${h.name}` : `${h.name}${h.number}`));

describe('searchPlaces', () => {
  it('finds a place by name or alias, folding 臺 and 台', () => {
    expect(names('台大')).toEqual(['a8015477']);
    expect(names('臺大')).toEqual(['a8015477']);
    expect(names('ntu')).toEqual(['a8015477']);
    expect(names('National Taiwan')).toEqual(['a8015477']);
    expect(names('guoli taiwan')).toEqual(['a8015477']);
  });

  it('ranks whole names, then prefixes, then substrings; own names before aliases; nearer first', () => {
    const taipei = { lat: 2504700, lon: 12151700 };
    // 北車 is an alias of the station (exact) and the start of the car park's own name (prefix)
    expect(names('北車', taipei)).toEqual(['w23641610', 'n3', 'n1', 'n2']);
    const hits = searchPlaces(ix, '北車', { near: taipei });
    expect(hits[0]).toMatchObject({ kind: 'poi', matched: '北車', match: Match.Exact, alias: true });
    // three stations named 台北車站 or 臺北車站 (one at Kaohsiung's latitude): the nearest first
    expect(names('台北車站', taipei)).toEqual(['w23641610', 'n1', 'n2']);
    expect(names('台北車站', { lat: 2263000, lon: 12030000 })).toEqual(['n2', 'n1', 'w23641610']);
  });

  it('leaves streets out unless asked', () => {
    expect(names('重慶南路')).toEqual(['n4']);
    expect(searchPlaces(ix, '文化路一段')).toEqual([]);
  });

  it('finds streets when asked, with a point to pin', () => {
    // all three start with the query; with no location, shorter names first
    expect(searchPlaces(ix, '重慶南路', { streets: true }).map(h => (h.kind === 'street' ? `street:${h.name}` : h.kind))).toEqual([
      'poi',
      'street:重慶南路一段',
      'street:重慶南路一段10巷',
    ]);
    expect(searchPlaces(ix, '文化路一段', { streets: true })[0]).toMatchObject({
      kind: 'street',
      city: '新北市',
      district: '板橋區',
      match: Match.Exact,
    });
    expect(streetPoint(readSource(OSM), 0)).toEqual({ lat: 2504000, lon: 12151200 }); // 122, the middle of 110 120 122 124
    expect([addresses.streetLat[0], addresses.streetLon[0]]).toEqual([2504000, 12151200]);
  });

  it('puts a house-number answer first', () => {
    expect(names('重慶南路一段122號')[0]).toBe('重慶南路一段122');
  });

  it('returns nothing for an empty or punctuation-only query', () => {
    expect(searchPlaces(ix, '')).toEqual([]);
    expect(searchPlaces(ix, ' - ')).toEqual([]);
  });

  it('caps the results', () => {
    expect(searchPlaces(ix, '車', { limit: 2 })).toHaveLength(2);
  });
});

describe('searchAddress', () => {
  const one = (q: string) => searchAddress(ix, q).map(h => [h.city + h.district + h.name + h.number, h.location.precision]);

  it('finds a known number exactly, written any common way', () => {
    expect(one('重慶南路一段122號')).toEqual([['臺北市中正區重慶南路一段122', 'exact']]);
    expect(one('重慶南路一段 5-2')).toEqual([['臺北市中正區重慶南路一段5之2', 'exact']]);
    expect(one('重慶南路一段５號之３ 4樓')).toEqual([['臺北市中正區重慶南路一段5之3', 'exact']]);
    expect(one('重慶南路一段10巷2號')).toEqual([['臺北市中正區重慶南路一段10巷2', 'exact']]);
  });

  it('accepts the city and district before the street, in full or short', () => {
    expect(one('臺北市中正區重慶南路一段122號')).toHaveLength(1);
    expect(one('台北市重慶南路一段122號')).toHaveLength(1);
    expect(one('中正區重慶南路一段122號')).toHaveLength(1);
    expect(one('台北中正重慶南路一段122號')).toHaveLength(1);
    expect(one('新北市重慶南路一段122號')).toEqual([]);
    expect(one('板橋區文化路一段188號')).toEqual([['新北市板橋區文化路一段188', 'exact']]);
  });

  it('labels an estimated number approximate, and falls back to the street for one it cannot place', () => {
    expect(one('重慶南路一段116號')).toEqual([['臺北市中正區重慶南路一段116', 'approximate']]);
    // past the last known number: never extrapolated, the street's own point instead
    expect(searchAddress(ix, '重慶南路一段130號')).toEqual([
      expect.objectContaining({ number: '130', location: { lat: 2504000, lon: 12151200, precision: 'street' }, pending: false }),
    ]);
    expect(one('重慶南路一段')).toEqual([]);
    expect(one('不存在路5號')).toEqual([]);
  });
});

describe('house numbers by county, on demand', () => {
  it('answers with the street until the county is loaded, then refines', async () => {
    const book = await buildAddressBook([{ layer: 'osm', region: 'TPE', tar: OSM }]);
    const lazy = buildPlaceIndex(pois, book);
    expect(book.packs.size).toBe(0);
    expect(searchAddress(lazy, '重慶南路一段122號')).toEqual([
      expect.objectContaining({ layer: 'osm', location: { lat: 2504000, lon: 12151200, precision: 'street' }, pending: true }),
    ]);
    expect(addressSources(lazy, '重慶南路一段122號')).toEqual([0]);
    expect(addressSources(lazy, '台北車站')).toEqual([]);
    addPack(book, 0, readSource(OSM));
    expect(addressSources(lazy, '重慶南路一段122號')).toEqual([]);
    expect(searchAddress(lazy, '重慶南路一段122號')[0]).toMatchObject({ location: { precision: 'exact' }, pending: false });
  });

  it('keeps a street-only address while its county loads, and drops it once loaded unless streets are asked for', async () => {
    const book = await buildAddressBook([{ layer: 'osm', region: 'TPE', tar: OSM }]);
    const lazy = buildPlaceIndex(pois, book);
    const kinds = () => searchPlaces(lazy, '重慶南路一段130號').map(h => h.kind);
    expect(kinds()).toEqual(['address']);
    addPack(book, 0, readSource(OSM));
    expect(kinds()).toEqual([]);
    expect(searchPlaces(lazy, '重慶南路一段130號', { streets: true })[0]).toMatchObject({ location: { precision: 'street' } });
  });

  it('keeps the most recently used packs only', async () => {
    const book = await buildAddressBook(
      [
        { layer: 'osm', region: 'TPE', tar: OSM },
        { layer: 'gov', region: 'TPE', tar: GOV },
      ],
      1,
    );
    addPack(book, 0, readSource(OSM));
    addPack(book, 1, readSource(GOV));
    expect([...book.packs.keys()]).toEqual([1]);
    expect(() => addPack(book, 0, readSource(GOV))).toThrow(/another street list/);
  });

  it('joins the two layers: one hit per street, the better placed number, the county data on a tie', async () => {
    const book = await buildAddressBook([
      { layer: 'osm', region: 'TPE', tar: OSM },
      { layer: 'gov', region: 'TPE', tar: GOV },
    ]);
    addPack(book, 0, readSource(OSM));
    addPack(book, 1, readSource(GOV));
    const both = buildPlaceIndex(pois, book);
    const hit = (q: string) => searchAddress(both, q).map(h => [h.layer, h.location.precision, h.location.lat]);
    // both have 122: the county's own point
    expect(hit('重慶南路一段122號')).toEqual([['gov', 'exact', 2504002]]);
    // only the county data has 116 (OSM would estimate it)
    expect(hit('重慶南路一段116號')).toEqual([['gov', 'exact', 2503970]]);
    // only OSM has 124
    expect(hit('重慶南路一段124號')).toEqual([['osm', 'exact', 2504030]]);
    // a street search shows the street once
    expect(
      searchPlaces(both, '重慶南路一段', { streets: true }).filter(h => h.kind === 'street' && h.name === '重慶南路一段'),
    ).toHaveLength(1);
  });

  it('marks a street answer pending while a source that could place it better is not loaded', async () => {
    const book = await buildAddressBook([
      { layer: 'osm', region: 'TPE', tar: OSM },
      { layer: 'gov', region: 'TPE', tar: GOV },
    ]);
    addPack(book, 0, readSource(OSM));
    const ix2 = buildPlaceIndex(pois, book);
    expect(searchAddress(ix2, '重慶南路一段116號')[0]).toMatchObject({
      layer: 'osm',
      location: { precision: 'approximate' },
      pending: true,
    });
    expect(addressSources(ix2, '重慶南路一段116號')).toEqual([1]);
  });

  it('settles when a query needs more sources than the book keeps', async () => {
    const book = await buildAddressBook(
      [
        { layer: 'osm', region: 'TPE', tar: OSM },
        { layer: 'gov', region: 'TPE', tar: GOV },
      ],
      1,
    );
    const ix2 = buildPlaceIndex(pois, book);
    const q = '重慶南路一段116號';
    let rounds = 0;
    for (let need = addressSources(ix2, q); need.length; need = addressSources(ix2, q)) {
      for (const src of need) addPack(book, src, readSource(src === 0 ? OSM : GOV));
      expect(++rounds).toBeLessThan(3);
    }
    expect(rounds).toBe(1);
    // the source past the budget is not waiting for anything
    expect(searchAddress(ix2, q).every(h => !h.pending)).toBe(true);
  });

  it('refuses a pack for another source', async () => {
    const book = await buildAddressBook([{ layer: 'osm', region: 'TPE', tar: OSM }]);
    const gov = readSource(GOV);
    expect(gov.header.layer).toBe('gov');
    expect(() => addPack(book, 0, { ...gov, streets: readSource(OSM).streets })).toThrow(/was given/);
  });

  it('ranks address hits by how well they are placed', async () => {
    const book = await buildAddressBook([
      { layer: 'osm', region: 'TPE', tar: OSM },
      { layer: 'gov', region: 'TPE', tar: GOV },
    ]);
    addPack(book, 0, readSource(OSM));
    addPack(book, 1, readSource(GOV));
    const all = searchAddress(buildPlaceIndex(pois, book), '重慶南路一段116號');
    const rank = { exact: 0, approximate: 1, street: 2 };
    expect(all.map(h => rank[h.location.precision])).toEqual([...all.map(h => rank[h.location.precision])].sort());
  });
});
