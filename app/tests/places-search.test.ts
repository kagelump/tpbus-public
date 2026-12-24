import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { addPack, buildAddressBook, readSource, streetPoint } from '../src/core/places/address-book';
import { addressSources, buildPlaceIndex, Match, searchAddress, searchPlaces, type AddressHit } from '../src/core/places/place-search';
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

  it('puts a mall before the places in it, whichever is nearer, and a closed place after all others', () => {
    const table = parsePois(
      tsv([
        ['n1', '美麗華戲院 (廢)', '', '0', '2500586', '12152021', '', '', ''],
        ['n2', '美麗華摩天輪', '', '0', '2508281', '12155772', '', '', ''],
        ['n3', '美麗華飯店', '', '0', '2505000', '12153000', '', '', ''],
        ['w4', '美麗華百樂園', '', '1', '2508336', '12155749', '', '', ''],
        ['n5', '劍南路', '', '0', '2508485', '12155565', '', '美麗華', ''],
        ['n6', '新美麗華', '', '0', '2499900', '12151700', '', '', ''],
      ]),
      'tourism=attraction\nshop=mall\n',
    );
    const hits = searchPlaces(buildPlaceIndex(table, addresses), '美麗華', { near: { lat: 2499840, lon: 12151710 } });
    // The hotel is nearer, and no part of the mall.
    expect(hits.map(h => h.kind === 'poi' && h.id)).toEqual(['n5', 'n3', 'w4', 'n2', 'n6', 'n1']);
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

  it('ranks the best matches even when a short query has more than the candidate budget', () => {
    // names that only contain "t" come first in every column; the place called "T" (an English alias) and the one starting with it
    // come last, past a budget of 2
    const many = parsePois(
      tsv([
        ['n1', '飯店甲', 'Hotel A', '0', '2504000', '12151000', '', '', ''],
        ['n2', '飯店乙', 'Hotel B', '0', '2504000', '12151000', '', '', ''],
        ['n3', '飯店丙', 'Hotel C', '0', '2504000', '12151000', '', '', ''],
        ['n4', '塔', 'Tower', '0', '2504000', '12151000', '', '', ''],
        ['n5', '信義站', 'Xinyi Station', '0', '2504000', '12151000', '', '', 'T'],
      ]),
      'railway=station\n',
    );
    const small = buildPlaceIndex(many, addresses);
    const hits = searchPlaces(small, 't', { maxCandidates: 2 });
    expect(hits.slice(0, 2)).toMatchObject([
      { id: 'n5', match: Match.Exact, alias: true },
      { id: 'n4', match: Match.Prefix, alias: false },
    ]);
    // with room to spare, the names that only contain it follow
    expect(searchPlaces(small, 't', { maxCandidates: 10 }).map(h => (h as { id: string }).id)).toEqual(['n5', 'n4', 'n1', 'n2', 'n3']);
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

  it('reads full postal addresses: Arabic sections, postcode, country, village and neighbourhood, floors', () => {
    const at = [['臺北市中正區重慶南路一段122', 'exact']];
    expect(one('重慶南路1段122號')).toEqual(at);
    expect(one('100台北市中正區重慶南路一段122號')).toEqual(at);
    expect(one('10058 台北市中正區重慶南路一段122號')).toEqual(at);
    expect(one('臺灣台北市中正區重慶南路一段122號')).toEqual(at);
    expect(one('中華民國100臺北市中正區重慶南路1段122號')).toEqual(at);
    expect(one('台灣100台北市中正區重慶南路一段122號')).toEqual(at);
    expect(one('台北市中正區黎明里重慶南路一段122號')).toEqual(at);
    expect(one('台北市中正區黎明里5鄰重慶南路一段122號')).toEqual(at);
    expect(one('中正區5鄰重慶南路一段122號')).toEqual(at);
    expect(one('重慶南路一段122F')).toEqual(at);
    expect(one('重慶南路一段122號3F')).toEqual(at);
    expect(one('重慶南路一段122號B1')).toEqual(at);
    expect(one('重慶南路一段5-2 4F')).toEqual([['臺北市中正區重慶南路一段5之2', 'exact']]);
    // the village must follow the street's own city or district, and only a village or neighbourhood may
    expect(one('新北市黎明里重慶南路一段122號')).toEqual([]);
    expect(one('黎明里重慶南路一段122號')).toEqual([]);
    expect(one('台北市中正區黎明重慶南路一段122號')).toEqual([]);
    // a district is not a village: 北區黎明里 is the wrong district, not a village of 台北市
    expect(one('台北市北區黎明里重慶南路一段122號')).toEqual([]);
    // the country goes only before a postcode or a city, so a street that starts with 台灣 (台灣大道) keeps its name
    expect(one('台灣重慶南路一段122號')).toEqual([]);
    // a number alone, or a postcode with no street, is still not an address
    expect(one('100')).toEqual([]);
    expect(one('100台北市')).toEqual([]);
  });

  it('reads a number typed before the street, which is not a postcode', () => {
    expect(one('122 重慶南路一段')).toEqual([['臺北市中正區重慶南路一段122', 'exact']]);
    expect(one('122號重慶南路一段')).toEqual([['臺北市中正區重慶南路一段122', 'exact']]);
    expect(one('5之2 台北市重慶南路1段')).toEqual([['臺北市中正區重慶南路一段5之2', 'exact']]);
    // a postcode in front of a full address is still a postcode
    expect(one('100台北市中正區重慶南路一段122號')).toEqual([['臺北市中正區重慶南路一段122', 'exact']]);
    // and with no number at the end, still not a house number
    expect(one('100台北市中正區重慶南路一段')).toEqual([]);
    expect(one('100中正區重慶南路一段')).toEqual([]);
    expect(one('10048重慶南路一段')).toEqual([]);
    expect(one('122 重慶南路一段 B1')).toEqual([['臺北市中正區重慶南路一段122', 'exact']]);
    expect(one('122 重慶南路一段 3F')).toEqual([['臺北市中正區重慶南路一段122', 'exact']]);
    // before a city or district the number is a postcode, unless 號 makes it the door
    expect(one('100 台北市中正區重慶南路一段')).toEqual([]);
    expect(one('122號 台北市重慶南路一段')).toEqual([['臺北市中正區重慶南路一段122', 'exact']]);
    expect(one('122號 中正區重慶南路一段')).toEqual([['臺北市中正區重慶南路一段122', 'exact']]);
    expect(one('5號之2 台北市重慶南路一段')).toEqual([['臺北市中正區重慶南路一段5之2', 'exact']]);
    expect(one('5之2號 台北市重慶南路一段')).toEqual([['臺北市中正區重慶南路一段5之2', 'exact']]);
    // no space and a bare street: read as the door, since a postcode and a street alone would be no address
    expect(searchAddress(ix, '100重慶南路一段')[0]).toMatchObject({ number: '100', nearest: '110' });
    // a dash form in front is a shop name (7-11), not a door
    expect(one('7-11 重慶南路一段')).toEqual([]);
    // a postcode before a street with its own number
    expect(one('100 重慶南路一段122號')).toEqual([['臺北市中正區重慶南路一段122', 'exact']]);
    // a floor after the street goes
    expect(one('122 重慶南路一段 3樓')).toEqual([['臺北市中正區重慶南路一段122', 'exact']]);
  });

  it('matches a road typed without its section against every section', () => {
    expect(one('重慶南路122號')).toEqual([['臺北市中正區重慶南路一段122', 'exact']]);
    expect(one('板橋文化路188號')).toEqual([['新北市板橋區文化路一段188', 'exact']]);
    expect(one('188 文化路')).toEqual([['新北市板橋區文化路一段188', 'exact']]);
    // a section is never added to a name that has one, or to a lane
    expect(one('重慶南路一段10巷2號')).toEqual([['臺北市中正區重慶南路一段10巷2', 'exact']]);
  });

  it('labels an estimated number approximate, and falls back to the closest known number for one it cannot place', () => {
    expect(one('重慶南路一段116號')).toEqual([['臺北市中正區重慶南路一段116', 'approximate']]);
    // past the last known number: never extrapolated; the closest door the street has (124) instead, named
    expect(searchAddress(ix, '重慶南路一段130號')).toEqual([
      expect.objectContaining({
        number: '130',
        nearest: '124',
        location: { lat: 2504030, lon: 12151170, precision: 'street' },
        pending: false,
      }),
    ]);
    // 111 is odd and the odd side has only 1 and 5: the even side's 110 is closer
    expect(searchAddress(ix, '重慶南路一段111號')[0]).toMatchObject({ nearest: '110' });
    // a lane whose only even number is 2
    expect(searchAddress(ix, '重慶南路一段10巷300號')[0]).toMatchObject({ nearest: '2' });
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

  it('keeps a street-only address while its county loads, then answers with the closest known number', async () => {
    const book = await buildAddressBook([{ layer: 'osm', region: 'TPE', tar: OSM }]);
    const lazy = buildPlaceIndex(pois, book);
    const hits = () => searchPlaces(lazy, '重慶南路一段130號') as AddressHit[];
    expect(hits().map(h => [h.kind, h.pending])).toEqual([['address', true]]);
    addPack(book, 0, readSource(OSM));
    expect(hits().map(h => [h.kind, h.pending, h.nearest])).toEqual([['address', false, '124']]);
    // a lane with no 臨 numbers has no closest door: journey search leaves out its middle, a street search keeps it
    expect(searchPlaces(lazy, '重慶南路一段10巷臨3號')).toEqual([]);
    expect(searchPlaces(lazy, '重慶南路一段10巷臨3號', { streets: true })[0]).toMatchObject({ location: { precision: 'street' } });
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

describe('a street name in many places', () => {
  // 中正路 in 員林 (Changhua, first in the table), 板橋 and 新莊 (New Taipei, both layers for 板橋)
  const amb = (layer: 'osm' | 'gov', region: string) => ({ layer, region, tar: file(`ambiguous.${layer}.${region}.addresses.tar`) });
  const SOURCES = [amb('osm', 'CHA'), amb('osm', 'NWT'), amb('gov', 'NWT')];
  const banqiao = { lat: 2501430, lon: 12146720 };
  const load = async (maxPacks = 4) => {
    const book = await buildAddressBook(SOURCES, maxPacks);
    return { book, ix: buildPlaceIndex(pois, book) };
  };
  const settle = (ix2: ReturnType<typeof buildPlaceIndex>, q: string, near?: typeof banqiao, regions?: string[]) => {
    for (
      let need = addressSources(ix2, q, 20, { near, regions }), n = 0;
      need.length && n < 3;
      need = addressSources(ix2, q, 20, { near, regions }), n++
    )
      for (const src of need) addPack(ix2.addresses, src, readSource(SOURCES[src]!.tar));
  };
  const where = (hits: AddressHit[]) => hits.map(h => `${h.district}/${h.layer}/${h.location.precision}${h.pending ? '/pending' : ''}`);

  it('spends the house-number budget on the nearest county, not the first in the table', async () => {
    const { ix: ix2 } = await load(2);
    expect(addressSources(ix2, '中正路100號', 20, { near: banqiao })).toEqual([2, 1]); // the county data's 板橋 point is a few metres nearer
    settle(ix2, '中正路100號', banqiao);
    // 員林's house numbers never load, so its street-only answer is not shown
    expect(where(searchAddress(ix2, '中正路100號', 20, false, { near: banqiao }))).toEqual(['板橋區/gov/exact', '新莊區/osm/exact']);
  });

  it('ranks the nearby door first even when it is only estimated or still loading', async () => {
    const { book, ix: ix2 } = await load();
    addPack(book, 0, readSource(SOURCES[0]!.tar));
    addPack(book, 1, readSource(SOURCES[1]!.tar));
    // 板橋 is estimated from OSM while the county's own data is not loaded; 新莊 and 員林 are exact but farther
    expect(where(searchAddress(ix2, '中正路100號', 20, false, { near: banqiao }))).toEqual([
      '板橋區/osm/approximate/pending',
      '新莊區/osm/exact',
      '員林市/osm/exact',
    ]);
    expect(searchPlaces(ix2, '中正路100號', { near: banqiao })[0]).toMatchObject({ kind: 'address', district: '板橋區' });
  });

  it('keeps a street answer waiting for house numbers below real doors, in case the load fails', async () => {
    const { book, ix: ix2 } = await load();
    addPack(book, 0, readSource(SOURCES[0]!.tar));
    // New Taipei's packs never arrive: 板橋 and 新莊 are only their streets, pending, under 員林's door
    expect(where(searchAddress(ix2, '中正路100號', 20, false, { near: banqiao }))).toEqual([
      '員林市/osm/exact',
      '板橋區/gov/street/pending',
      '新莊區/osm/street/pending',
    ]);
  });

  it('prefers the counties asked for, ahead of distance', async () => {
    const { ix: ix2 } = await load(1);
    expect(addressSources(ix2, '中正路100號', 20, { near: banqiao, regions: ['CHA'] })).toEqual([0]);
    settle(ix2, '中正路100號', banqiao, ['CHA']);
    expect(where(searchAddress(ix2, '中正路100號', 20, false, { near: banqiao, regions: ['CHA'] }))[0]).toBe('員林市/osm/exact');
    expect(searchPlaces(ix2, '中正路100號', { near: banqiao, regions: ['CHA'] })[0]).toMatchObject({ district: '員林市' });
  });

  it('answers a number no street has with each street at its closest number, and drops those where some street has it', async () => {
    const { book, ix: ix2 } = await load();
    SOURCES.forEach((src, i) => addPack(book, i, readSource(src.tar)));
    const near = (hits: AddressHit[]) => hits.map(h => `${h.district}/${h.nearest ?? h.location.precision}`);
    expect(near(searchAddress(ix2, '中正路300號', 20, false, { near: banqiao }))).toEqual(['板橋區/110', '新莊區/102', '員林市/102']);
    // 98 is exact in 員林 and estimated in 板橋: 新莊, which only has 100 and 102, is left out
    expect(near(searchAddress(ix2, '中正路98號', 20, false, { near: banqiao }))).toEqual(['板橋區/approximate', '員林市/exact']);
  });

  it('keeps the table order with no location or preference', async () => {
    const { ix: ix2 } = await load(1);
    expect(addressSources(ix2, '中正路100號')).toEqual([0]);
  });

  it('gives a street in both layers the county data’s point and credit', async () => {
    const { ix: ix2 } = await load();
    const streets = searchPlaces(ix2, '中正路', { streets: true, near: banqiao }).filter(h => h.kind === 'street');
    expect(streets.map(h => `${h.district}/${h.layer}`)).toEqual(['板橋區/gov', '新莊區/osm', '員林市/osm']);
  });
});
