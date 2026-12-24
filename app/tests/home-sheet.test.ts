import { describe, expect, it } from 'vitest';
import { labelNotInName } from './label-in-name';
import { appCss } from './css';
import type { Arrival, ArrivalsResult, Place, StaticIndex } from '../src/core/types';
import { tabBest } from '../src/ui/tabs';
import { homeModel, type HomeModel, type HomeSide } from '../src/core/zero-state';
import type { Lang } from '../src/core/i18n';
import { EXACT, isIntendedLookalike } from '../src/core/short-name';
import {
  homeCard,
  homeEtas,
  homeLocationIds,
  homeNote,
  homeRow,
  renderHomeGlance,
  renderHomePanel,
  renderHomeTabBar,
  staleDataNote,
  nativeUpdateNote,
  type HomeLocation,
  type HomeView,
} from '../src/ui/home-sheet';

const t0 = 1_000_000_000_000;
const a = (o: Partial<Arrival>): Arrival => ({
  key: `${o.routeId ?? 'r'}:${o.locationId ?? 'L1'}`,
  routeId: 'r',
  stopId: 's',
  routeName: '1',
  destination: '東園',
  nextStop: null,
  locationId: 'L1',
  direction: 0,
  status: 'eta',
  etaSeconds: 600,
  ...o,
});
const result = (arrivals: Arrival[]): ArrivalsResult => ({
  provider: 'tpe',
  simulated: false,
  arrivals,
  sourceUpdatedAt: t0,
  fetchedAt: t0,
});
const side = (o: Partial<HomeSide> = {}): HomeSide => ({
  locationId: 'L1',
  placeId: 'place:L1',
  name: '信義敦化路口',
  direction: '往 麟光',
  distanceM: 123,
  starred: false,
  ...o,
});
const model = (o: Partial<HomeModel> = {}): HomeModel => ({
  origin: { lat: 25, lon: 121.5, accuracyM: 20, source: 'you' },
  carousel: [],
  more: [],
  nearby: [],
  starred: [],
  missingStarred: [],
  nearbyStatus: 'ok',
  radiusM: 800,
  nearestIndexedM: 10,
  ...o,
});
const view = (o: Partial<HomeView> = {}): HomeView => ({
  model: model(),
  result: null,
  now: t0 + 1000,
  lang: 'zh-Hant',
  location: 'ok',
  tab: 'nearby',
  recents: [],
  ...o,
});

describe('zero-state sheet times', () => {
  it('waits for a load, then shows the soonest timed buses at that side only', () => {
    expect(homeEtas('L1', null, t0, 'zh-Hant')).toBeNull();
    const r = result([
      a({ routeId: 'a', routeName: '52', etaSeconds: 900 }),
      a({ routeId: 'b', routeName: '902', etaSeconds: 240 }),
      a({ routeId: 'c', routeName: '294', etaSeconds: 30 }),
      a({ routeId: 'd', routeName: '688', etaSeconds: 1500 }),
      a({ routeId: 'e', routeName: '藍5', etaSeconds: 60, locationId: 'L2' }),
    ]);
    const e = homeEtas('L1', r, t0 + 1000, 'zh-Hant')!;
    expect(e.map(x => x.route)).toEqual(['294', '902', '52']);
    expect(e[0]).toMatchObject({ route: '294', minutes: null, text: '進站中', label: { kind: 'now', tier: 'high' } });
    expect(e[1]!.minutes).toBe(3);
  });

  it('shows the source status when nothing is timed, and nothing invented when the side has no rows', () => {
    const r = result([a({ status: 'not_departed', etaSeconds: null, routeName: '52' })]);
    expect(homeEtas('L1', r, t0, 'en')).toEqual([{ route: '52', minutes: null, text: 'Not departed' }]);
    expect(homeEtas('L9', r, t0, 'en')).toEqual([]);
  });

  it('says stale data is stale instead of showing its minutes', () => {
    const r = { ...result([a({ etaSeconds: 600 })]), sourceUpdatedAt: t0 - 30 * 60_000 };
    const e = homeEtas('L1', r, t0, 'zh-Hant')!;
    expect(e[0]!.minutes).toBeNull();
    expect(e[0]!.text).toBe('資料過舊');
  });

  it('says to check the device clock when trusted time shows the data is only stale because the device clock is fast (#263)', () => {
    const r = { ...result([a({ etaSeconds: 600 })]), sourceUpdatedAt: t0 - 20_000 };
    const now = t0 + 15 * 60_000,
      clock = { offsetMs: 15 * 60_000, errorMs: 300, at: now };
    expect(homeEtas('L1', r, now, 'zh-Hant')![0]!.text).toBe('資料過舊');
    const e = homeEtas('L1', r, now, 'zh-Hant', 3, null, clock)!;
    expect(e[0]!.minutes).toBeNull();
    expect(e[0]!.text).toBe('請檢查裝置時間');
  });
});

describe('zero-state sheet rows in English', () => {
  it('shows a live arrival before a timetable one that is only a few minutes sooner', () => {
    const r = result([
      a({ routeId: 'tt', routeName: '1813E', tier: 'scheduled', scheduledAt: t0 + 30_000, etaSeconds: null }),
      a({ routeId: 'live', routeName: '204', etaSeconds: 150 }),
    ]);
    expect(homeEtas('L1', r, t0, 'en', 1)!.map(x => x.route)).toEqual(['204']);
    // A timetable bus well ahead of every live one still comes first.
    const later = result([
      a({ routeId: 'tt', routeName: '1813E', tier: 'scheduled', scheduledAt: t0 + 30_000, etaSeconds: null }),
      a({ routeId: 'live', routeName: '204', etaSeconds: 900 }),
    ]);
    expect(homeEtas('L1', later, t0, 'en', 1)!.map(x => x.route)).toEqual(['1813E']);
  });

  it('chooses only the lead bus that way: the rest of the card stays in time order', () => {
    const r = result([
      a({ routeId: 'tt', routeName: '1813E', tier: 'scheduled', scheduledAt: t0 + 120_000, etaSeconds: null }),
      a({ routeId: 'l1', routeName: '204', etaSeconds: 180 }),
      a({ routeId: 'l2', routeName: '205', etaSeconds: 240 }),
      a({ routeId: 'l3', routeName: '206', etaSeconds: 300 }),
    ]);
    // 204 leads (live, within five minutes of the timetable bus); the timetable bus at 2 min is next, not dropped behind 205 and 206.
    expect(homeEtas('L1', r, t0, 'en')!.map(x => x.route)).toEqual(['204', '1813E', '205']);
    // The side's tab leads with the same bus.
    expect(tabBest({} as Place, 'L1', r, t0, 'en')).toMatchObject({ route: '204', eta: '3 min' });
  });

  it('sets the branch off the number; only the intended look-alike 307 Xizang Sanmin gives way to its number in the pill', () => {
    const r = result([
      a({ routeName: '307西藏三民', routeNameEn: '307Xizang Sanmin', etaSeconds: 2400 }),
      a({ routeId: 'b', routeName: '265區', routeNameEn: '265Shuttle', locationId: 'L2' }),
    ]);
    expect(homeEtas('L1', r, t0, 'en')![0]!.route).toBe('307 Xizang Sanmin');
    expect(homeEtas('L2', r, t0, 'en')![0]!.route).toBe('265 Shuttle');
    const row = homeRow(side({ direction: 'Westbound to Zhonghua Rd. N.' }), { result: r, now: t0, lang: 'en' });
    expect(row).toContain('<span class="r">307</span><b>40</b><i>min</i>');
    expect(row).toContain('307 Xizang Sanmin 40 min'); // the spoken name keeps the whole route
    const shuttle = homeRow(side({ locationId: 'L2' }), { result: r, now: t0, lang: 'en' });
    expect(shuttle).toContain('<span class="r">265 Shuttle</span>');
  });

  it('names where a bus goes when its number leaves from another card of the same stop for somewhere else', () => {
    const rows = [
      a({ routeName: '307', routeId: 'x', destination: '撫遠街', destinationEn: 'Fuyuan St.', locationId: 'L1' }),
      a({ routeName: '307', routeId: 'x', direction: 1, destination: '板橋', destinationEn: 'Banqiao', locationId: 'L2' }),
      a({ routeName: '20', routeId: 'y', destination: '市政府', locationId: 'L1' }),
      a({ routeName: '20', routeId: 'y', destination: '市政府', locationId: 'L2' }), // the same way from both: nothing to tell apart
      a({ routeName: '5', routeId: 'z', destination: '一', locationId: 'L1' }),
      a({ routeName: '5', routeId: 'z', direction: 1, destination: '二', locationId: 'far' }), // not listed here
    ];
    const sides = [side(), side({ locationId: 'L2' })];
    const html = (lang: Lang) => renderHomeGlance(view({ lang, model: model({ carousel: sides, nearby: sides }), result: result(rows) }));
    const ends = (h: string) => [...h.matchAll(/<span class="to">([^<]*)</g)].map(m => m[1]);
    expect(ends(html('zh-Hant'))).toEqual(['往撫遠街', '往板橋']);
    expect(ends(html('en'))).toEqual(['to Fuyuan St.', 'to Banqiao']);
    expect(html('en')).toContain('307 to Fuyuan St. 9 min');
    expect(ends(homeCard(sides[0]!, view({ result: result(rows) })))).toEqual([]); // a card on its own
    const apart = [sides[0]!, side({ locationId: 'L2', name: '別站' })];
    expect(ends(renderHomeGlance(view({ model: model({ carousel: apart, nearby: apart }), result: result(rows) })))).toEqual([]);
    expect(ends(renderHomePanel(view({ model: model({ carousel: sides, nearby: sides }), result: result(rows) })))).toEqual([]); // the list
  });
  it('collapses in the pill only the intended look-alikes', () => {
    for (const [name, short] of Object.entries(EXACT)) expect(isIntendedLookalike(short, name)).toBe(true);
  });

  it('keeps any other branch in the pill (the ellipsis cuts it), so it never names a different route', () => {
    const r = result([
      a({ routeName: '260區', routeNameEn: '260 Shuttle B' }),
      a({ routeId: 'b', routeName: '265明德', routeNameEn: '265 Mingde Rd.', locationId: 'L2' }),
      a({ routeId: 'c', routeName: '忠孝幹線', routeNameEn: 'Zhongxiao Metro Bus', locationId: 'L3' }),
    ]);
    const row = (locationId: string) => homeRow(side({ locationId }), { result: r, now: t0, lang: 'en' });
    expect(row('L1')).toContain('<span class="r">260 Shuttle B</span>');
    expect(row('L2')).toContain('<span class="r">265 Mingde Rd.</span>');
    // " Metro Bus" leaves the pill only; the spoken name keeps it.
    expect(row('L3')).toContain('<span class="r">Zhongxiao</span>');
    expect(row('L3')).toContain('Zhongxiao Metro Bus 10 min');
  });

  it("wraps a card's pills to a second row rather than clip a time (a large text size, long English names)", () => {
    const r = result([
      a({ routeId: 'x', routeName: '260區', routeNameEn: '260 Shuttle B', etaSeconds: 120 }),
      a({ routeId: 'y', routeName: '265明德', routeNameEn: '265 Mingde Rd.', etaSeconds: 300 }),
      a({ routeId: 'z', routeName: '忠孝幹線', routeNameEn: 'Zhongxiao Metro Bus', etaSeconds: 2700 }),
    ]);
    const card = homeCard(side(), { result: r, now: t0, lang: 'en' });
    expect(card.match(/<span class="he">/g)).toHaveLength(3); // every pill is drawn; none is dropped for room
    expect(card).toContain('<b>45</b><i>min</i>');
    const css = appCss();
    expect(css).toContain('.hc-etas{display:flex;flex-wrap:wrap;');
    expect(css).toContain('.he b,.he i{flex:none;white-space:nowrap}'); // the time and its unit never shrink or break
  });

  it('puts the walk first on the second line, so a long direction is what gets cut', () => {
    const row = homeRow(side({ direction: 'Westbound to Zhonghua Rd. N.' }), { result: null, now: t0, lang: 'en' });
    expect(row).toMatch(/<small><span class="walk"[^>]*>.*2 min<\/span> · Westbound to Zhonghua Rd\. N\.<\/small>/);
  });
});

describe('zero-state sheet markup', () => {
  it('renders a card that opens its side and reads out the walk and times', () => {
    const html = homeCard(side({ starred: true, name: 'A&B <x>' }), {
      result: result([a({ routeName: '52', etaSeconds: 300 })]),
      now: t0,
      lang: 'zh-Hant',
    });
    expect(html).toContain('data-loc="L1"');
    expect(html).toContain('class="hc starred"');
    expect(html).toContain('A&amp;B &lt;x&gt;');
    expect(html).toMatch(/<span class="sr-only">已加星號，A&amp;B &lt;x&gt;，往 麟光，步行約 2 分鐘，52 5 分<\/span>/);
    expect(html).toContain('<b>5</b>');
    // The hidden name says every word the card and its list row show (WCAG 2.5.3).
    for (const lang of ['zh-Hant', 'en'] as const) {
      const c = { result: result([a({ routeName: '52', etaSeconds: 300 })]), now: t0, lang };
      for (const b of labelNotInName(homeCard(side({ starred: true }), c) + homeRow(side({ starred: true }), c)))
        expect(b.missing, b.name).toEqual([]);
    }
  });

  it('wears the map marker (hidden from screen readers) and truncates the name in its own span, so the pin is never clipped', () => {
    const html = homeCard(side({ starred: true, name: 'A' }), { result: null, now: t0, lang: 'en' });
    // The card's visible parts are hidden together; its name is the hidden text first in it (ui/button-name).
    expect(html).toMatch(/<span class="hc-name" aria-hidden="true"><span class="hc-pin"><svg [^>]*focusable="false"/);
    expect(html).toContain('<span class="hc-title"><span class="star">★</span>A</span>');
  });

  it('says times are loading rather than showing an empty card, and says so when they could not be loaded', () => {
    expect(homeCard(side(), { result: null, now: t0, lang: 'en' })).toContain('Loading arrivals');
    const failed = homeCard(side(), { result: null, now: t0, lang: 'zh-Hant', failed: true });
    expect(failed).toContain('暫時無法取得到站時間');
    expect(failed).not.toContain('載入到站時間');
    expect(homeRow(side(), { result: null, now: t0, lang: 'en', failed: true })).toContain('Arrivals unavailable for now');
  });

  it('never says "no estimate" for a side the last result was not fetched for', () => {
    const r = result([a({ locationId: 'L1', routeName: '52', etaSeconds: 300 })]);
    // L2 joined the sheet (a re-rank, a new star) after this result: it is still loading, or unavailable if the poll fails.
    expect(homeEtas('L2', r, t0, 'en', 3, new Set(['L1']))).toBeNull();
    expect(homeEtas('L2', r, t0, 'en', 3)).toEqual([]);
    const row = homeRow(side({ locationId: 'L2' }), { result: r, now: t0, lang: 'en', covered: new Set(['L1']) });
    expect(row).not.toContain('No estimate');
    expect(row).toContain('Loading arrivals');
    const down = homeRow(side({ locationId: 'L2' }), { result: r, now: t0, lang: 'en', covered: new Set(['L1']), failed: true });
    expect(down).toContain('Arrivals unavailable for now');
  });

  it('gives starred rows a remove button in the 已加星號 tab', () => {
    const html = homeRow(side({ starred: true }), { result: null, now: t0, lang: 'zh-Hant' }, true);
    expect(html).toContain('data-unstar="L1"');
    expect(html).toContain('移除星號：信義敦化路口 往 麟光');
  });

  it('has no location-off note: only locating is said, while a fix is on its way', () => {
    const m = model({ origin: null });
    for (const loc of ['off', 'denied', 'unsupported'] as const) {
      expect(homeNote(m, loc, 'zh-Hant')).toBe('');
      expect(homeNote(m, loc, 'en')).toBe('');
    }
    expect(homeNote(m, 'locating', 'en')).toContain('Getting your location');
  });

  it('shows no note when it ranks from the map centre: the map is the context', () => {
    const m = model({ origin: { lat: 25, lon: 121.5, accuracyM: null, source: 'area' } });
    for (const loc of ['ok', 'off', 'denied'] as const) expect(homeNote(m, loc, 'zh-Hant')).toBe('');
  });

  it('says quietly how to fill an empty sheet without location: a line, no note and no button', () => {
    const v = (location: HomeLocation, lang: Lang) =>
      renderHomeGlance({ model: model({ origin: null }), location, tab: 'nearby', recents: [], result: null, now: t0, lang });
    for (const loc of ['off', 'denied'] as const) {
      const zh = v(loc, 'zh-Hant');
      expect(zh).toContain('移動地圖或按');
      expect(zh).toContain('aria-label="定位按鈕"');
      expect(zh).not.toContain('home-note');
      expect(zh).not.toContain('<button');
      expect(v(loc, 'en')).toContain('Move the map or tap');
    }
    expect(v('unsupported', 'en')).toContain('search above');
    expect(v('locating', 'en')).not.toContain('Move the map');
  });

  it('a stop left for the map keeps its note, with no turn-on button when location is off', () => {
    const pinned = side({ locationId: 'L9', name: '民權敦化路口' });
    const m = model({ origin: { lat: 25, lon: 121.5, accuracyM: null, source: 'stop', pin: 'L9' }, nearby: [pinned], carousel: [pinned] });
    const html = homeNote(m, 'denied', 'en');
    expect(html).toContain('Near 民權敦化路口');
    expect(html).not.toContain('<button');
    expect(html).not.toContain('location is off');
  });

  it('names the stop it ranks around after one was left, and points to ◎ for you', () => {
    const pinned = side({ locationId: 'L9', name: '民權敦化路口' });
    const html = homeNote(
      model({ origin: { lat: 25, lon: 121.5, accuracyM: null, source: 'stop', pin: 'L9' }, nearby: [pinned], carousel: [pinned] }),
      'ok',
      'zh-Hant',
    );
    expect(html).toContain('民權敦化路口附近');
    expect(html).toContain('aria-label="定位按鈕"');
    expect(html).not.toContain('<button');
  });

  it('ranks around the stop without pointing at ◎ when ◎ cannot find you', () => {
    const pinned = side({ locationId: 'L9', name: '民權敦化路口' });
    const m = model({ origin: { lat: 25, lon: 121.5, accuracyM: null, source: 'stop', pin: 'L9' }, nearby: [pinned], carousel: [pinned] });
    for (const locate of ['off', 'denied', 'unsupported'] as const) {
      const zh = homeNote(m, 'ok', 'zh-Hant', locate),
        en = homeNote(m, 'ok', 'en', locate);
      expect(zh).toContain('<small>依這個站牌排序</small>');
      expect(en).toContain('<small>Ranked around this stop</small>');
      expect(zh + en).not.toContain('定位按鈕');
      expect(zh + en).not.toContain('the locate button');
    }
    expect(homeNote(m, 'ok', 'en', 'ok')).toContain('ranks from you');
  });

  it('measures walk times from the person, not from where the sheet ranks', () => {
    const s = side({ distanceM: 0 }); // the stop the sheet ranks around: 0 m from its origin
    const strip = (h: string) => h.replace(/<[^>]+>/g, '');
    // 300 m from the person: a 5-minute walk, in the card and in its spoken label.
    const card = homeCard(s, { result: null, now: t0, lang: 'en', fromYou: () => 300 });
    expect(strip(card)).toContain('5 min');
    expect(card).toContain('about 5 min walk');
    // No fix: no walk at all, rather than one from the stop.
    const none = homeCard(s, { result: null, now: t0, lang: 'en', fromYou: () => null });
    expect(none).not.toContain('walk-feet');
    expect(none).not.toContain('min walk');
  });

  it('warns that a coarse fix may pick the wrong side of the street', () => {
    const html = homeNote(model({ origin: { lat: 25, lon: 121.5, accuracyM: 300, source: 'you' } }), 'ok', 'zh-Hant');
    expect(html).toContain('分不清街道哪一側');
  });

  it('does not say to try again in the open when only an approximate location is allowed', () => {
    const origin = { lat: 25, lon: 121.5, accuracyM: 2000, source: 'you' } as const;
    expect(homeNote(model({ origin }), 'ok', 'en')).toContain('Try again in the open');
    const html = homeNote(model({ origin }), 'approximate', 'en');
    expect(html).toContain('about 2 km');
    expect(html).not.toContain('in the open');
  });

  it('lays out the glance: carousel with dots, then the nearby rows, then the straight-line note', () => {
    const html = renderHomeGlance(
      view({ model: model({ carousel: [side(), side({ locationId: 'L2' })], more: [side({ locationId: 'L3' })], starred: [] }) }),
    );
    expect(html.indexOf('hc-track')).toBeLessThan(html.indexOf('home-peek-end'));
    expect(html.indexOf('home-peek-end')).toBeLessThan(html.indexOf('附近'));
    expect(html.match(/class="hc-slot"/g)).toHaveLength(2);
    expect(html).toContain('class="hc-dots"');
    expect(html).toContain('點 ☆ 加星號');
    expect(html).toContain('步行時間與距離依直線距離估算');
  });

  it('says a newer version needs an app update, with the store link', () => {
    const android = nativeUpdateNote({ store: 'android', href: 'https://play.google.com/store/apps/details?id=org.hinoka.tpbus' }, 'en');
    expect(android).toContain('A new version needs an app update');
    expect(android).toContain('Google Play');
    expect(android).toContain('href="https://play.google.com/store/apps/details?id=org.hinoka.tpbus"');
    expect(android).toContain('data-home-action="dismiss-update"');
    const ios = nativeUpdateNote({ store: 'ios', href: 'https://apps.apple.com/app/id6838646580' }, 'zh-Hant');
    expect(ios).toContain('新版本需要更新 App');
    expect(ios).toContain('App Store');
    expect(ios).toContain('href="https://apps.apple.com/app/id6838646580"');
    expect(nativeUpdateNote(null, 'en')).toBe('');
    expect(
      renderHomeGlance(
        view({ model: model({ carousel: [side()] }), nativeUpdate: { store: 'ios', href: 'https://apps.apple.com/app/id6838646580' } }),
      ).startsWith('<div class="home-note home-update"'),
    ).toBe(true);
  });

  it('says when the stop data could not be updated, first in the glance', () => {
    const builtAt = Date.UTC(2026, 10, 20, 4);
    const html = renderHomeGlance(view({ model: model({ carousel: [side()] }), staleData: { builtAt } }));
    expect(html.startsWith('<p class="home-stale" role="note">')).toBe(true);
    expect(html).toContain('無法更新站牌資料，目前使用 11月20日 的資料');
    expect(staleDataNote({ builtAt }, 'en')).toContain("Couldn't update stop data; using data from Nov 20");
    expect(renderHomeGlance(view({ model: model({ carousel: [side()] }) }))).not.toContain('home-stale');
    expect(staleDataNote(null, 'en')).toBe('');
  });

  it('explains an empty nearby list with the source caveat ◎ uses', () => {
    const html = renderHomeGlance(view({ model: model({ nearbyStatus: 'none', nearestIndexedM: 4000 }) }));
    expect(html).toContain('內沒有目前資料來源收錄的站位');
  });

  it('with the nearest stop past the card radius but within reach, says how far it is and lists it', () => {
    // homeModel's own answer for a rider 1.2 km from the only stop: a nearby list and no card.
    const l = { id: 'thb:L1', name: '朝馬', address: '', lat: 24.1728, lon: 120.6483, bearing: '' };
    const place = { id: 'place:thb:L1', name: l.name, lat: l.lat, lon: l.lon, locations: [l] };
    const index = { locations: { [l.id]: l }, routes: {}, sequences: {}, visitsByLocation: {} } as unknown as StaticIndex;
    const m = homeModel({
      index,
      places: [place],
      favorites: [],
      locToPlace: new Map([[l.id, place]]),
      origin: { lat: 24.162, lon: 120.6483, accuracyM: 20, source: 'you' },
      lang: 'en',
    });
    expect(m).toMatchObject({ nearbyStatus: 'ok', carousel: [], more: [{ locationId: 'thb:L1' }] });
    const en = renderHomeGlance(view({ model: m, lang: 'en' }));
    expect(en).toContain('No stops in our data within 800\u00a0m. The nearest is about 1.2\u00a0km away in a straight line.');
    expect(en).toContain('Nearest stops</h3>');
    expect(en).toContain('data-loc="thb:L1"');
    expect(renderHomeGlance(view({ model: m }))).toContain('800\u00a0公尺內沒有收錄的站牌，最近的站牌直線約 1.2\u00a0公里');
    expect(renderHomePanel(view({ model: m, lang: 'en' }))).not.toContain('No stops');
    // Just past the radius, never "none within 800 m, the nearest about 800 m away".
    const close = { ...m, nearby: [{ ...m.nearby[0]!, distanceM: 803 }] };
    expect(renderHomeGlance(view({ model: close, lang: 'en' }))).toContain('about 810\u00a0m away');
  });

  it('while stops may still arrive, an empty sheet says they are loading, not that there are none', () => {
    for (const nearbyStatus of ['none', 'outside'] as const) {
      const v = view({ model: model({ nearbyStatus, nearestIndexedM: 4000 }), stopsArriving: true });
      for (const html of [renderHomeGlance(v), renderHomePanel(v)]) {
        expect(html).toContain('載入站牌資料…');
        expect(html).not.toContain('沒有');
      }
    }
    const cards = renderHomeGlance(view({ model: model({ carousel: [side()], nearby: [side()] }), stopsArriving: true }));
    expect(cards).not.toContain('載入站牌資料…');
  });

  it('with only a coach stop listed while its county loads, says that more are coming; among city stops it says nothing', () => {
    const html = (id: string, o = {}) => {
      const s = side({ locationId: id });
      return renderHomeGlance(
        view({ model: model({ carousel: [s], nearby: [s] }), lang: 'en', stopsArriving: true, moreArriving: true, ...o }),
      );
    };
    expect(html('thb:L1')).toContain('Loading more stops near you…');
    expect(html('thb:L1', { moreArriving: false })).not.toContain('Loading more');
    expect(html('thb:L1', { stopsFailed: true })).not.toContain('Loading more'); // the retry note says it
    expect(html('tpe:L1')).not.toContain('Loading more');
  });

  it('when stops here did not load, says so with a retry and never that there are none', () => {
    const coach = side({ locationId: 'thb:L1', distanceM: 1200 }),
      city = side({ locationId: 'tpe:L1' });
    const none = model({ nearbyStatus: 'outside', nearestIndexedM: 320_000 }),
      list = model({ nearby: [coach], more: [coach] });
    for (const m of [none, list])
      for (const html of [renderHomeGlance, renderHomePanel].map(f => f(view({ model: m, lang: 'en', stopsFailed: true })))) {
        expect(html).toContain("Some stops here couldn't be loaded");
        expect(html).toContain('data-home-action="retry-stops"');
        expect(html).not.toMatch(/No stops|Nearest stops/);
      }
    // Also above the coach stops' cards, and while it tries again.
    const busy = renderHomeGlance(view({ model: model({ nearby: [coach], carousel: [coach] }), stopsFailed: true, stopsArriving: true }));
    expect(busy).toContain('重試中…');
    expect(busy).toContain('hc-track');
    // Among Taipei's own stops, a neighbouring county's failure is no news.
    expect(renderHomeGlance(view({ model: model({ nearby: [city, city, coach], carousel: [city] }), stopsFailed: true }))).not.toContain(
      '無法載入',
    );
  });

  it('far from every stop with nothing to show, shows the bus buddy and one short line, no caveat and no button', () => {
    const outside = model({ nearbyStatus: 'outside', nearestIndexedM: 320_000 });
    const zh = renderHomeGlance(view({ model: outside }));
    expect(zh).toContain('mascot-note home-outside');
    expect(zh).toContain('附近沒有收錄的站牌');
    expect(zh).not.toContain('data-home-action');
    expect(zh).not.toContain('不代表附近一定沒有站牌');
    expect(zh).not.toMatch(/服務範圍|行政區/);
    expect(renderHomeGlance(view({ model: outside, lang: 'en' }))).toContain('No stops near you in our data');
    // The 附近 tab says the same, and a map-centre origin speaks of the place, not of you.
    expect(renderHomePanel(view({ model: outside }))).toContain('附近沒有收錄的站牌');
    const area = model({
      nearbyStatus: 'outside',
      nearestIndexedM: 320_000,
      origin: { lat: 23, lon: 120.2, accuracyM: null, source: 'area' },
    });
    expect(renderHomeGlance(view({ model: area, lang: 'en' }))).toContain('No stops here in our data');
  });

  it('far from every stop with stars, shows just the starred cards', () => {
    const star = side({ starred: true, distanceM: 320_000 });
    const html = renderHomeGlance(
      view({ model: model({ nearbyStatus: 'outside', nearestIndexedM: 320_000, carousel: [star], starred: [star] }) }),
    );
    expect(html).toContain('hc-track');
    expect(html).not.toContain('home-outside');
    expect(html).not.toContain('home-note');
  });
});

describe('zero-state sheet tabs', () => {
  it('marks only the selected tab selected and focusable', () => {
    const html = renderHomeTabBar('starred', 'en');
    expect(html).toContain(
      'data-tab="starred" data-focus-key="home:tab:starred" aria-selected="true" aria-controls="home-panel" tabindex="0"',
    );
    expect(html.match(/tabindex="-1"/g)).toHaveLength(2);
    expect(html).toContain('>Recent<');
  });

  it('shows every starred side and keeps a missing one removable', () => {
    const html = renderHomePanel(
      view({ tab: 'starred', model: model({ starred: [side({ starred: true })], missingStarred: ['tpe:GONE'] }) }),
    );
    expect(html).toContain('data-unstar="L1"');
    expect(html).toContain('站牌已不在目前資料中');
    expect(html).toContain('data-unstar="tpe:GONE"');
    expect(html.replace(/<[^>]*>/g, '')).not.toContain('GONE'); // a raw id means nothing to a rider
  });

  it('after a failed poll, says on every tab with times how old they are, in the stop page’s words', () => {
    const old = {
      failed: true,
      now: 90_000,
      covered: new Set([side().locationId]),
      result: { arrivals: [], sourceUpdatedAt: 0, fetchedAt: 0 } as unknown as ArrivalsResult,
    };
    const near = model({ carousel: [side()], nearby: [side()], starred: [side({ starred: true })] });
    const recents = [{ kind: 'stop' as const, side: side() }];
    const words = 'Update failed; showing data fetched 1 min ago';
    const at = (over: Partial<HomeView>) => view({ lang: 'en', model: near, recents, ...old, ...over });
    expect(renderHomeGlance(at({}))).toContain(words);
    for (const tab of ['nearby', 'starred', 'recent'] as const) expect(renderHomePanel(at({ tab }))).toContain(words);
    expect(renderHomeGlance(at({ failed: false }))).not.toContain('Update failed');
    expect(renderHomeGlance(at({ result: null }))).not.toContain('Update failed'); // the cards say it themselves
    // Nothing listed has times from before (panned elsewhere, only a missing star, only routes): no line about them.
    expect(renderHomeGlance(at({ covered: new Set(['L9']) }))).not.toContain('Update failed');
    expect(renderHomePanel(at({ tab: 'starred', model: model({ missingStarred: ['tpe:GONE'] }) }))).not.toContain('Update failed');
    const route = { kind: 'route' as const, routeId: 'R1', name: '307', toward: 'X', direction: 0 as const };
    expect(renderHomePanel(at({ tab: 'recent', recents: [route] }))).not.toContain('Update failed');
  });

  it('when one city’s download failed, names the city, only where its buses are listed', () => {
    const row = (locationId: string, routeId: string) => ({
      locationId,
      routeId,
      routeName: '1',
      etaSeconds: null,
      status: 'unknown',
      key: routeId,
    });
    const result = {
      arrivals: [row('L1', 'ntpc:1'), row('L2', 'tpe:1')],
      sourceUpdatedAt: 1,
      ntpcSourceUpdatedAt: 1,
      fetchedAt: 1,
      failedSources: ['ntpc'],
    } as unknown as ArrivalsResult;
    const at = (id: string) => renderHomeGlance(view({ model: model({ carousel: [side({ locationId: id })] }), result }));
    expect(at('L1')).toContain('新北市到站資料更新失敗，顯示較早的資料');
    expect(at('L2')).not.toContain('更新失敗');
  });

  it('explains how to star when there are no stars', () => {
    expect(renderHomePanel(view({ tab: 'starred' }))).toContain('還沒有加星號的站牌');
    expect(renderHomePanel(view({ tab: 'starred' }))).toMatch(/class="mascot-note"><svg class="mascot mascot-default"/);
  });

  it('lists recent stops and routes with a clear button, or says what will appear', () => {
    expect(renderHomePanel(view({ tab: 'recent' }))).toContain('你開啟過的站牌和路線會出現在這裡');
    expect(renderHomePanel(view({ tab: 'recent' }))).toContain('class="mascot-note"');
    const html = renderHomePanel(
      view({
        tab: 'recent',
        recents: [
          { kind: 'route', routeId: 'tpe:R1', direction: 1, name: '藍5', toward: '起站' },
          { kind: 'stop', side: side() },
        ],
      }),
    );
    expect(html).toContain('data-route="tpe:R1" data-dir="1"');
    expect(html).toContain('往 起站');
    expect(html).toContain('data-loc="L1"');
    expect(html).toContain('data-home-action="clear-recents"');
  });

  it('shows a recent route whose name is too long for a badge as the row title, with the destination under it', () => {
    const html = renderHomePanel(
      view({
        tab: 'recent',
        recents: [{ kind: 'route', routeId: 'tpe:R2', direction: 0, name: 'Linkou–MRT Zhongxiao Dunhua', toward: 'Linkou' }],
      }),
    );
    expect(html).not.toContain('class="hr-badge"');
    expect(html).toContain('<b>Linkou–MRT Zhongxiao Dunhua</b><small>路線 · 往 Linkou</small>');
    // A number with words after it keeps the badge.
    const worded = renderHomePanel(
      view({ tab: 'recent', recents: [{ kind: 'route', routeId: 'tpe:R3', direction: 0, name: '232 Express', toward: 'Linkou' }] }),
    );
    expect(worded).toContain('<span class="hr-badge" aria-hidden="true">232 Express</span>');
    const short = renderHomePanel(
      view({ tab: 'recent', recents: [{ kind: 'route', routeId: 'tpe:R1', direction: 1, name: '藍5', toward: '起站' }] }),
    );
    expect(short).toContain('<span class="hr-badge" aria-hidden="true">藍5</span>');
    expect(short).toContain('<b>往 起站</b><small>路線</small>');
  });

  it('polls every side it shows, once', () => {
    const m = model({ carousel: [side()], nearby: [side(), side({ locationId: 'L2' })], starred: [side({ locationId: 'L3' })] });
    expect(homeLocationIds(m, [{ kind: 'stop', side: side({ locationId: 'L4' }) }]).sort()).toEqual(['L1', 'L2', 'L3', 'L4']);
  });
});
