// data/fare-feed.ts: the cities' BusRouteFareList XML into section-fare tables with the app's ids, and GetRoute's fare notes
// on `Route.fareNotes` (data/taipei-parse.ts).
import { describe, expect, it } from 'vitest';
import { parseFareFeed } from '../src/data/fare-feed';
import { parseStatic, type RawRoute } from '../src/data/taipei-parse';

const fares = (price: number) =>
  [1, 3]
    .flatMap(t =>
      [1, 2, 3, 4, 5, 7, 9, 6].map(c => `<Fare><TicketType>${t}</TicketType><FareClass>${c}</FareClass><Price>${price}</Price></Fare>`),
    )
    .join('');
const zone = (dir: number, seq: number, from: number, to: number) => `
  <BufferZone><ZoneID></ZoneID><SectionSequence>${seq}</SectionSequence><Direction>${dir}</Direction>
    <FareBufferZoneOrigin><OriginStopID>${from}</OriginStopID><OriginStopName><Zh_tw>甲</Zh_tw><En>A</En></OriginStopName></FareBufferZoneOrigin>
    <FareBufferZoneDestination><DestinationStopID>${to}</DestinationStopID><DestinationStopName><Zh_tw>乙</Zh_tw></DestinationStopName></FareBufferZoneDestination>
  </BufferZone>`;
const routeFare = (rid: number, sub: number, free: 0 | 1, zones: string, price: number) => `
  <RouteFare><RouteID>${rid}</RouteID><RouteName><Zh_tw>敦化幹線</Zh_tw><En>Dunhua</En></RouteName><OperatorID>800</OperatorID>
    <SubRouteID>${sub}</SubRouteID><SubRouteName><Zh_tw>敦化幹線</Zh_tw></SubRouteName>
    <FarePricingType>SectionFare</FarePricingType><IsFreeBus>${free}</IsFreeBus>
    <SectionFare><BufferZones>${zones}</BufferZones><Fares>${fares(price)}</Fares></SectionFare>
  </RouteFare>`;
const XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<BusRouteFareList xmlns="https://ptx.transportdata.tw/standard/schema/">
  <UpdateTime>2026-12-11T01:05:10.604+08:00</UpdateTime><UpdateInterval>86400</UpdateInterval><AuthorityCode>TPE</AuthorityCode>
  <RouteFares>
    ${routeFare(810, 810, 0, zone(1, 1, 18160, 18166) + zone(0, 1, 18141, 18153), 15)}
    ${routeFare(810, 811, 0, zone(2, 3, 18170, 18171), 15)}
    ${routeFare(5415, 5415, 1, '', 0)}
  </RouteFares>
</BusRouteFareList>`;

describe('parseFareFeed', () => {
  const d = parseFareFeed(XML, 'tpe', 'https://example.test/GetBusRouteFareList.gz');
  it('keys routes, branches and zone stops with the app’s namespaced ids', () => {
    expect(Object.keys(d.routes)).toEqual(['tpe:R810', 'tpe:R5415']);
    const r = d.routes['tpe:R810']!;
    expect(r.branches.map(b => b.branchId)).toEqual(['tpe:P810', 'tpe:P811']);
    expect(r.branches[0]!.zones).toEqual([
      { direction: 0, seq: 1, from: 'tpe:S18141', to: 'tpe:S18153' },
      { direction: 1, seq: 1, from: 'tpe:S18160', to: 'tpe:S18166' },
    ]);
    expect(r.branches[1]!.zones).toEqual([]);
    expect(r.branches[1]!.loopZones).toBe(1); // a Direction 2 (turnaround) zone
    expect(d.routes['tpe:R5415']!.branches[0]!.free).toBe(true);
  });
  it('reads prices by class and payment, skipping codes it does not know', () => {
    const p = d.routes['tpe:R810']!.branches[0]!.prices;
    expect(p.adult).toEqual({ cash: 15, card: 15 });
    expect(Object.keys(p).sort()).toEqual(['adult', 'child', 'companion', 'disabled', 'militaryPolice', 'senior', 'student']);
  });
  it('skips an empty price instead of reading it as NT$0, and keeps the pricing type', () => {
    const x = parseFareFeed(
      XML.replace(
        '<Fare><TicketType>3</TicketType><FareClass>1</FareClass><Price>15</Price></Fare>',
        '<Fare><TicketType>3</TicketType><FareClass>1</FareClass><Price></Price></Fare>',
      ),
      'tpe',
    );
    const b = x.routes['tpe:R810']!.branches[0]!;
    expect(b.prices.adult).toEqual({ cash: 15 });
    expect(b.pricing).toBe('SectionFare');
  });
  it('records its source and update time', () => {
    expect(d.authority).toBe('tpe');
    expect(d.source).toEqual({
      name: 'tpe GetBusRouteFareList.gz',
      url: 'https://example.test/GetBusRouteFareList.gz',
      updatedAt: '2026-12-11T01:05:10.604+08:00',
    });
  });
  it('rejects a body that is not a fare list', () => {
    expect(() => parseFareFeed('<html></html>', 'tpe')).toThrow(/BusRouteFareList/);
  });
});

describe('Route.fareNotes', () => {
  const row = (pathAttributeId: number, note?: string): RawRoute => ({
    Id: 810,
    pathAttributeId,
    providerName: 'p',
    nameZh: '敦化幹線',
    departureZh: 'a',
    destinationZh: 'b',
    ...(note === undefined ? {} : { ticketPriceDescriptionZh: note }),
  });
  const idx = (rows: RawRoute[]) => {
    const info = { UpdateTime: '' };
    return parseStatic(
      { EssentialInfo: info, BusInfo: [] },
      { EssentialInfo: info, BusInfo: [] },
      { EssentialInfo: info, BusInfo: rows },
      0,
      'tpe',
    );
  };
  it('keeps each distinct branch note once', () => {
    expect(idx([row(1, '兩段票'), row(2, ' 兩段票 '), row(3, '一段票')]).routes['tpe:R810']!.fareNotes).toEqual(['兩段票', '一段票']);
  });
  it('is absent when no branch has one', () => {
    expect(idx([row(1), row(2, '')]).routes['tpe:R810']!.fareNotes).toBeUndefined();
  });
});
