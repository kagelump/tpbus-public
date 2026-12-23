import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { presentLocation } from '../src/core/present';
import { renderCardsHtml } from '../src/ui/cards';
import { renderSearchResultsHtml, searchResultsStatus } from '../src/ui/search';
import { renderTabsHtml } from '../src/ui/tabs';
import { labelNotInName } from './label-in-name';
import type { Arrival, ArrivalsResult, Place, Route, RouteVisit, StaticIndex, StopLocation } from '../src/core/types';

const t0 = Date.UTC(2026, 10, 15, 2, 58, 25);
const loc = (id: string, name: string, nameEn?: string): StopLocation => ({
  id,
  name,
  ...(nameEn ? { nameEn } : {}),
  address: '',
  lat: 25,
  lon: 121.5,
  bearing: 'N',
});
const visit = (routeId: string, stopId: string, locationId: string, name: string, nameEn?: string): RouteVisit => ({
  routeId,
  stopId,
  locationId,
  name,
  ...(nameEn ? { nameEn } : {}),
  direction: 0,
  seq: 0,
});
const route: Route = {
  id: 'tpe:R1',
  name: '299',
  nameEn: '299',
  departure: '起點',
  destination: '東園',
  destinationEn: 'Dongyuan',
  operator: '客運',
};
const first = visit('tpe:R1', 'tpe:S1', 'tpe:L1', '甲', 'Alpha');
const next = visit('tpe:R1', 'tpe:S2', 'tpe:L2', '乙', 'Beta');
const index: StaticIndex = {
  version: 1,
  builtAt: 0,
  sourceUpdatedAt: '2026/11/15 10:58:25',
  locations: { 'tpe:L1': loc('tpe:L1', '甲', 'Alpha'), 'tpe:L2': loc('tpe:L2', '乙', 'Beta') },
  routes: { 'tpe:R1': route },
  visitsByLocation: { 'tpe:L1': [first], 'tpe:L2': [] },
  sequences: { 'tpe:R1:0': [first, next] },
  stats: { visits: 2, droppedVisits: 0, syntheticLocations: 0 },
};
const place: Place = { id: 'place:tpe:L1', name: '甲', nameEn: 'Alpha', lat: 25, lon: 121.5, locations: [index.locations['tpe:L1']!] };
const arrival = (over: Partial<Arrival> = {}): Arrival => ({
  key: 'k',
  routeId: 'tpe:R1',
  stopId: 'tpe:S1',
  routeName: '299',
  routeNameEn: '299',
  destination: '東園',
  destinationEn: 'Dongyuan',
  nextStop: '乙',
  locationId: 'tpe:L1',
  direction: 0,
  status: 'eta',
  etaSeconds: 300,
  ...over,
});
const result = (arrivals: Arrival[], sourceUpdatedAt: number | null = t0): ArrivalsResult => ({
  provider: 'tpe',
  simulated: false,
  arrivals,
  sourceUpdatedAt,
  fetchedAt: t0 - 5000,
});
const present = (lang: 'zh-Hant' | 'en', over: Partial<Arrival> = {}) =>
  presentLocation({ result: result([arrival(over)]), locationId: 'tpe:L1', now: t0 + 60_000, lang });

describe('accessibility contracts', () => {
  it('serves an unsuppressed viewport and keeps live regions off the arrival strip', () => {
    const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
    expect(html).not.toMatch(/user-scalable\s*=\s*no/i);
    expect(html).not.toMatch(/maximum-scale\s*=\s*1/i);
    const cards = /<div id="cards"[^>]*>/.exec(html)?.[0] ?? '';
    expect(cards).toContain('id="cards"');
    expect(cards).not.toContain('aria-live');
    expect(/<div id="refreshstatus"[^>]*role="status"[^>]*aria-live="polite"/.test(html)).toBe(true);
    expect(/<div id="banner"[^>]*aria-live="polite"/.test(html)).toBe(true);
    expect(/<div id="searchstatus"[^>]*role="status"[^>]*aria-live="polite"/.test(html)).toBe(true);
    // The zero-state sheet is a labelled region; the old 我的站牌 board and nearby modal stay gone.
    expect(/<div id="home" role="region" aria-label="[^"]+"/.test(html)).toBe(true);
    expect(html).not.toContain('id="nearby"');
    expect(html).toContain('id="maphint"');
    expect(html).toContain('id="fabs"');
    expect(/<div id="tabs" role="group"/.test(html)).toBe(true);
    // The boarding sides are a pressed-button group. The one tablist is the zero-state sheet's 附近 | 收藏 | 最近, whose tabs
    // ui/home-sheet renders complete (home-sheet.test.ts). Settings' two- and three-way choices are radio groups of native radios.
    expect(html.match(/role="tablist"/g) ?? []).toHaveLength(1);
    expect(/<div id="home-tabbar" role="tablist"/.test(html)).toBe(true);
    expect(html).not.toContain('role="tab"');
    expect(/<div id="langchoice" class="seg" role="radiogroup" aria-labelledby="langlabel"/.test(html)).toBe(true);
    expect(/<label lang="zh-Hant"><input type="radio" name="lang"/.test(html)).toBe(true);
    expect(/<label lang="en"><input type="radio" name="lang"/.test(html)).toBe(true);
  });

  it('includes ETA or source status in each arrival card accessible name', () => {
    const zh = renderCardsHtml(present('zh-Hant'), 'zh-Hant');
    // The name is hidden text in the card (ui/button-name), which says every word the card shows (WCAG 2.5.3).
    expect(zh).toContain('<span class="sr-only">開啟 299 往 東園 的路線詳情，4 分</span>');
    expect(zh).not.toContain('aria-label');
    expect(zh).toContain('data-stop-id="tpe:S1"');
    expect(zh).toContain('data-focus-key="card:tpe:L1:tpe:R1:0:tpe:S1"');
    const en = renderCardsHtml(present('en'), 'en');
    expect(en).toContain('<span class="sr-only">Open route details for 299 to Dongyuan, 4 min</span>');
    const status = renderCardsHtml(present('en', { status: 'not_departed', etaSeconds: null }), 'en');
    expect(status).toContain('<span class="sr-only">Open route details for 299 to Dongyuan, Not departed</span>');
    const due = renderCardsHtml(present('en', { etaSeconds: 30 }), 'en');
    expect(due).toContain('Due now');
    for (const html of [zh, en, status, due, renderCardsHtml(present('zh-Hant', { etaSeconds: 30 }), 'zh-Hant')])
      for (const card of labelNotInName(html)) expect(card.missing, card.name).toEqual([]);
    expect(renderCardsHtml(present('zh-Hant', { status: 'not_departed', etaSeconds: null }), 'zh-Hant')).toContain('未發車');
  });

  it('keeps repeated visits to one physical location distinct by source stopId', () => {
    const view = presentLocation({
      result: result([arrival({ key: 'k1', stopId: 'tpe:S1' }), arrival({ key: 'k2', stopId: 'tpe:S9' })]),
      locationId: 'tpe:L1',
      now: t0 + 60_000,
      lang: 'zh-Hant',
    });
    const html = renderCardsHtml(view, 'zh-Hant');
    expect(html).toContain('data-stop-id="tpe:S1"');
    expect(html).toContain('data-stop-id="tpe:S9"');
    expect(html).toContain('data-focus-key="card:tpe:L1:tpe:R1:0:tpe:S1"');
    expect(html).toContain('data-focus-key="card:tpe:L1:tpe:R1:0:tpe:S9"');
  });

  it('renders search results as real keyboard-operable buttons with a concise live summary', () => {
    const hits = [
      {
        kind: 'place' as const,
        placeId: 'place:tpe:L1',
        label: '甲',
        labelEn: 'Alpha',
        sub: '1 個站位 · N',
        subEn: '1 boarding side · N',
        score: 1,
      },
    ];
    const html = renderSearchResultsHtml(hits, 'zh-Hant');
    expect(html).toContain('<button type="button" class="search-hit"');
    expect(html).toContain('data-focus-key="search:place:tpe:L1:0"');
    expect(html).toContain('<span class="sr-only">站牌，甲，1 個站位 · N</span>');
    for (const lang of ['zh-Hant', 'en'] as const)
      for (const hit of labelNotInName(renderSearchResultsHtml(hits, lang, () => 4))) expect(hit.missing, hit.name).toEqual([]);
    expect(html).not.toContain('cursor');
    expect(html.indexOf('class="search-hit"')).toBeLessThan(html.indexOf('class="scope-label"'));
    expect(renderSearchResultsHtml([], 'en', undefined, { q: '9' })).toContain('No results for &quot;9&quot;');
    expect(searchResultsStatus(hits, 'en')).toBe('1 result found');
    expect(searchResultsStatus(hits.slice(0, 0), 'zh-Hant', 0, 0, { q: '9' })).toBe('找不到「9」');
  });

  it('exposes boarding sides as a labelled pressed-button group, not a partial tablist', () => {
    const zh = renderTabsHtml(place, 'tpe:L1', index, result([arrival()]), t0 + 60_000, 'zh-Hant');
    expect(zh).toContain('aria-pressed="true"');
    expect(zh).not.toContain('role="tab"');
    expect(zh).not.toContain('aria-selected');
    // The name is text in the button, not aria-label: Android's WebView drops the aria-label of an aria-pressed button.
    expect(zh).toContain('<span class="sr-only">往北 乙，299，4 分，第 1 個，共 1 個站位</span>');
    expect(zh).not.toContain('aria-label');
    const en = renderTabsHtml(place, 'tpe:L1', index, result([arrival()]), t0 + 60_000, 'en');
    // "Southeastbound" would not fit a quarter of the sheet: a tab says the direction without "bound", and its name says the same.
    expect(en).toContain('<i aria-hidden="true">North to Beta</i>');
    expect(en).toContain('<span class="sr-only">North to Beta, 299, 4 min, side 1 of 1</span>');
  });

  it('keeps the home stop as one star action on the sheet, not a multi-stop board', () => {
    const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
    expect(html).toContain('id="savestop"');
    expect(html).toContain('aria-pressed="false"');
    // Named by its text, not aria-label: Android's WebView drops a pressed toggle's aria-label (#449).
    expect(html).toMatch(/<button id="savestop" type="button" aria-pressed="false" title="加星號">\s*<span class="sr-only">加星號<\/span>/);
    expect(html).not.toContain('data-home-open');
    expect(html).not.toContain('data-home-action');
  });

  it('keeps the map-first nearby hint and menu keyboard operable without a modal', () => {
    const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
    expect(html).toContain('id="menubtn"');
    expect(html).toContain('aria-haspopup="menu"');
    expect(html).toContain('id="menu" role="menu"');
    expect(html).toContain('id="maphint" role="region"');
    expect(html).toContain('id="maphintaction" type="button" data-focus-key="hint:action"');
    expect(html).toContain('id="maphintclose" type="button" data-focus-key="hint:close"');
    expect(html).not.toContain('id="nearby"'); // nearby is a map hint, not a modal/list
  });
});
