// ui/service-alerts.ts and the alert marks in ui/cards.ts and ui/route-detail.ts: the notice strip, the route block, the card and stop marks.
import { describe, expect, it } from 'vitest';
import { renderRouteAlertsHtml, renderStopAlertsHtml, untilText } from '../src/ui/service-alerts';
import type { ServiceAlert } from '../src/core/service-alerts';
import type { Arrival, ArrivalsResult, RouteVisit, StaticIndex } from '../src/core/types';
import { renderCardsHtml } from '../src/ui/cards';
import { presentLocation } from '../src/core/present';
import { buildRouteDetail } from '../src/core/route-detail';
import { renderRouteSheetHtml } from '../src/ui/route-detail';

const NOW = Date.parse('2026-12-12T04:00:00Z');
const a = (o: Partial<ServiceAlert>): ServiceAlert => ({
  key: 'k',
  sourceId: '1',
  title: '聯合報(往東)今日未營運',
  start: null,
  end: Date.parse('2026-12-31T15:59:00Z'),
  stopIds: ['tpe:S1', 'tpe:S2'],
  routes: [],
  ...o,
});
const names: Record<string, string> = { 'tpe:R1': '307', 'tpe:R2': '藍5' };

describe('renderStopAlertsHtml', () => {
  it('is empty with no notice', () => {
    expect(renderStopAlertsHtml({ alerts: [], visits: new Set() }, id => names[id]!, NOW, 'zh-Hant')).toBe('');
  });
  it('shows the newest notice closed, and every notice with its routes and end when open', () => {
    const html = renderStopAlertsHtml(
      {
        alerts: [
          { alert: a({}), routeIds: ['tpe:R1', 'tpe:R2'] },
          { alert: a({ sourceId: '2', title: '長期施工', end: NOW + 400 * 86400_000 }), routeIds: ['tpe:R1'] },
        ],
        visits: new Set(),
      },
      id => names[id]!,
      NOW,
      'zh-Hant',
    );
    expect(html).toContain('公車異動（2）');
    expect(html).toContain('<span lang="zh-Hant">聯合報(往東)今日未營運</span></summary>');
    expect(html).toContain('影響路線：307、藍5 · 至 12/31 23:59');
    expect(html).toContain('長期');
    expect(html).not.toContain('svc-source'); // the Chinese UI needs no "source is Chinese" note
  });
  it('in English labels the source Chinese and says it is the city’s own text', () => {
    const html = renderStopAlertsHtml({ alerts: [{ alert: a({}), routeIds: ['tpe:R1'] }], visits: new Set() }, id => names[id]!, NOW, 'en');
    expect(html).toContain('Service notice<');
    expect(html).toContain('lang="zh-Hant"');
    expect(html).toContain('Routes: 307 · Until 12/31 23:59');
    expect(html).toContain('svc-source');
  });
});

describe('renderRouteAlertsHtml', () => {
  it('says whether a notice covers the whole route or how many of this direction’s stops', () => {
    const html = renderRouteAlertsHtml(
      {
        alerts: [
          { alert: a({ sourceId: '9', title: '停駛' }), wholeRoute: true },
          { alert: a({}), wholeRoute: false },
        ],
        stops: new Set(['tpe:S1']),
      },
      ['tpe:S1', 'tpe:S3'],
      NOW,
      'en',
    );
    expect(html).toContain('Whole route');
    expect(html).toContain('1 stop affected');
    expect(html).toContain('rd-alerts');
  });
  it('untilText is null for an open end', () => {
    expect(untilText({ end: null }, NOW, 'en')).toBeNull();
  });
});

describe('alert marks on arrival cards and route stops', () => {
  it('marks only the cards whose route and stop a notice covers, and says so in their names', () => {
    const arrival = (routeId: string, stopId: string): Arrival => ({
      key: `${routeId}|${stopId}`,
      routeId,
      stopId,
      routeName: routeId,
      destination: '東園',
      nextStop: null,
      locationId: 'L1',
      direction: 0,
      status: 'eta',
      etaSeconds: 600,
    });
    const r: ArrivalsResult = {
      provider: 'tpe',
      simulated: false,
      arrivals: [arrival('A', 's1'), arrival('B', 's2')],
      sourceUpdatedAt: 1e9,
      fetchedAt: 1e9,
    };
    const view = presentLocation({ result: r, locationId: 'L1', now: 1e9 + 1000, lang: 'zh-Hant' });
    const html = renderCardsHtml(view, 'zh-Hant', new Set(['A|s1']));
    expect(html.match(/data-alert/g)).toHaveLength(1);
    expect(html).toMatch(/data-alert data-route-id="A"/);
    expect(html).toContain('，有公車異動');
    expect(renderCardsHtml(view, 'zh-Hant')).not.toContain('alert-mark');
  });
  it('tags the route stops a stop notice names', () => {
    const v = (seq: number): RouteVisit => ({
      routeId: 'tpe:R1',
      stopId: `tpe:S${seq}`,
      direction: 0,
      seq,
      locationId: `tpe:L${seq}`,
      name: `站${seq}`,
    });
    const ix: StaticIndex = {
      version: 1,
      builtAt: 0,
      sourceUpdatedAt: '',
      locations: Object.fromEntries(
        [0, 1].map(i => [`tpe:L${i}`, { id: `tpe:L${i}`, name: `站${i}`, address: '', lat: 25, lon: 121.5 + i / 1000, bearing: '' }]),
      ),
      routes: { 'tpe:R1': { id: 'tpe:R1', name: '1', departure: '起', destination: '迄', operator: '客運' } },
      visitsByLocation: {},
      sequences: { 'tpe:R1:0': [v(0), v(1)] },
      stats: { visits: 2, droppedVisits: 0, syntheticLocations: 0 },
    };
    const d = buildRouteDetail(ix, 'tpe:R1', 'en')!;
    const html = renderRouteSheetHtml(
      d,
      {
        direction: 0,
        alerts: {
          html: renderRouteAlertsHtml(
            { alerts: [{ alert: a({}), wholeRoute: false }], stops: new Set(['tpe:S1']) },
            ['tpe:S0', 'tpe:S1'],
            NOW,
            'en',
          ),
          stops: new Set(['tpe:S1']),
        },
      },
      null,
      'en',
    );
    expect(html.match(/alert-tag/g)).toHaveLength(1);
    expect(html).toContain('service notice');
    expect(html).toContain('rd-alerts');
    expect(renderRouteSheetHtml(d, { direction: 0 }, null, 'en')).not.toContain('rd-alerts');
  });
});
