// data/alert-feed.ts: the cities' BusAlertList XML into service alerts with the app's namespaced stop and route ids.
import { describe, expect, it } from 'vitest';
import { parseAlertFeed } from '../src/data/alert-feed';

const stop = (id: number, name = '甲站') =>
  `<Stop><StopID>${id}</StopID><StopName><Zh_tw>${name}</Zh_tw><En>A</En></StopName><StationID>10014</StationID></Stop>`;
const route = (id: number, dir: number) =>
  `<Route><RouteID>${id}</RouteID><RouteName><Zh_tw>通勤30</Zh_tw><En>Commuter 30</En></RouteName><Direction>${dir}</Direction></Route>`;
const alert = (
  id: number,
  title: string,
  scope: string,
  start = '2026-12-12T00:00:00.000+08:00',
  end = '2026-12-12T23:59:00.000+08:00',
  desc = title,
) => `
  <Alert><AlertID>${id}</AlertID><Title>${title}</Title><Description>${desc}</Description><Department>臺北市公共運輸處</Department>
    <Status>2</Status><Cause>11</Cause><Effect>1</Effect><Scope>${scope}</Scope>
    <PublishTime>2026-12-01T10:00:00.000+08:00</PublishTime><StartTime>${start}</StartTime><EndTime>${end}</EndTime>
    <UpdateTime>2026-12-01T10:00:00.000+08:00</UpdateTime></Alert>`;
const feed = (alerts: string) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<BusAlertList xmlns="https://ptx.transportdata.tw/standard/schema/">
  <UpdateTime>2026-12-12T01:05:07.673+08:00</UpdateTime><UpdateInterval>86400</UpdateInterval><AuthorityCode>TPE</AuthorityCode>
  <Alerts>${alerts}</Alerts>
</BusAlertList>`;

describe('parseAlertFeed', () => {
  it('keys stops and routes with the city namespace and reads the validity window', () => {
    const [a] = parseAlertFeed(feed(alert(20858, '聯合報(往東)今日未營運', `<Stops>${stop(15646)}${stop(30559)}</Stops>`)), 'ntpc');
    expect(a).toMatchObject({
      key: '20858|聯合報(往東)今日未營運',
      sourceId: '20858',
      title: '聯合報(往東)今日未營運',
      stopIds: ['ntpc:S15646', 'ntpc:S30559'],
      routes: [],
      start: Date.parse('2026-12-11T16:00:00Z'),
      end: Date.parse('2026-12-12T15:59:00Z'),
    });
    expect(a!.description).toBeUndefined(); // the same text as the title is not repeated
  });
  it('narrows a route alert to a direction only for 0 and 1', () => {
    const alerts = parseAlertFeed(feed(alert(1, '通勤30停駛', `<Routes>${route(19759, 2)}${route(19760, 1)}</Routes>`)), 'tpe');
    expect(alerts[0]!.routes).toEqual([
      { routeId: 'tpe:R19759', direction: null },
      { routeId: 'tpe:R19760', direction: 1 },
    ]);
  });
  it('keeps a longer description, unescapes entities and reads a bilingual title', () => {
    const [a] = parseAlertFeed(
      feed(alert(2, '<Zh_tw>改道</Zh_tw><En>Detour</En>', stop(5), undefined, undefined, '因施工 &amp; 活動改道')),
      'tpe',
    );
    expect(a).toMatchObject({ title: '改道', titleEn: 'Detour', description: '因施工 & 活動改道' });
  });
  it('skips an alert that names no stop or route, and an open end stays open', () => {
    const alerts = parseAlertFeed(feed(alert(3, '無範圍', '') + alert(4, '長期', stop(9), '', '')), 'tpe');
    expect(alerts.map(a => a.sourceId)).toEqual(['4']);
    expect(alerts[0]).toMatchObject({ start: null, end: null });
  });
  it('reads ids as numbers, like the rest of the app', () => {
    const [a] = parseAlertFeed(
      feed(alert(5, '改道', '<Stops><Stop><StopID>010014</StopID></Stop><Stop><StopID></StopID></Stop></Stops>')),
      'tpe',
    );
    expect(a!.stopIds).toEqual(['tpe:S10014']);
  });
  it('rejects a body that is not an alert list', () => {
    expect(() => parseAlertFeed('<html></html>', 'tpe')).toThrow(/BusAlertList/);
  });
});
