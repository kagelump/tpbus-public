import { describe, it, expect } from 'vitest';
import { presentLocation } from '../src/core/present';
import { etaLabel } from '../src/core/status';
import { renderCardsHtml } from '../src/ui/cards';
import type { DepartedEntry, DepartureLog } from '../src/core/departures';
import { labelNotInName } from './label-in-name';
import type { Arrival, ArrivalsResult } from '../src/core/types';

const t0 = 1_000_000_000;
const a = (s: Partial<Arrival>): Arrival => ({
  key: 'k',
  routeId: 'r',
  stopId: 's',
  routeName: '1',
  destination: '東園',
  nextStop: null,
  locationId: 'L1',
  direction: 0,
  status: 'eta',
  etaSeconds: 300,
  ...s,
});
const res = (arrivals: Arrival[], sourceUpdatedAt: number | null = t0, over: Partial<ArrivalsResult> = {}): ArrivalsResult => ({
  provider: 'tpe',
  simulated: false,
  arrivals,
  sourceUpdatedAt,
  fetchedAt: t0 - 5000,
  ...over,
});
const run = (r: ArrivalsResult | null, now = t0 + 60_000, lastError: string | null = null) =>
  presentLocation({ result: r, locationId: 'L1', now, lastError });

describe('presentation model (issue #8)', () => {
  it('no rows: neutral no-data wording, never an unsupported "no buses in 30 min" claim', () => {
    for (const r of [res([]), res([a({ locationId: 'L2' })])]) {
      const p = run(r);
      expect(p.timed).toEqual([]);
      expect(p.statuses).toEqual([]);
      expect(p.emptyText).toBe('目前沒有這個站位的到站資料');
      expect(p.notices).toEqual([]);
      const html = renderCardsHtml(p);
      expect(html).toContain('目前沒有這個站位的到站資料');
      expect(html).not.toContain('無班次');
      expect(html).not.toContain('30 分鐘');
      expect(html).not.toContain('30分以上');
    }
  });
  it('mixed statuses: timed cards plus every per-route source status, grouped by status text', () => {
    const rows = [
      a({ key: '1', routeName: '299', etaSeconds: 600 }),
      a({ key: '2', routeName: '12', status: 'not_departed', etaSeconds: null }),
      a({ key: '3', routeName: '270', status: 'skipped', etaSeconds: null }),
      a({ key: '4', routeName: '652', status: 'last_bus_gone', etaSeconds: null }),
      a({ key: '5', routeName: '630', status: 'not_in_service', etaSeconds: null }),
      a({ key: '6', routeName: '20', status: 'no_data', etaSeconds: null }),
    ];
    const p = run(res(rows));
    expect(p.timed.map(x => x.arrival.routeName)).toEqual(['299']);
    expect(p.statuses.map(x => x.label.text)).toEqual(['未發車', '交管不停靠', '末班已過', '今日未營運', '無資料']);
    expect(p.statusGroups.map(g => [g.text, g.rows.length])).toEqual([
      ['未發車', 1],
      ['交管不停靠', 1],
      ['末班已過', 1],
      ['今日未營運', 1],
      ['無資料', 1],
    ]);
    expect(p.emptyText).toBeNull();
    const html = renderCardsHtml(p);
    expect(html).toContain('9<small>分</small>'); // 600 s at the source, 60 s elapsed
    for (const t of ['未發車', '交管不停靠', '末班已過', '今日未營運', '無資料']) expect(html).toContain(t);
    expect(html).toContain('無預估'); // compact summary when ETAs are also on show
    expect(html).not.toContain('無班次');
  });
  it('same status text from several routes keeps one group with all route names', () => {
    const p = run(
      res([
        a({ routeName: '12', status: 'not_departed', etaSeconds: null }),
        a({ routeName: '270', status: 'not_departed', etaSeconds: null }),
      ]),
    );
    expect(p.statusGroups).toEqual([{ text: '未發車', rows: expect.any(Array) }]);
    expect(p.statusGroups[0]!.rows.map(x => x.arrival.routeName)).toEqual(['12', '270']);
  });
  it('the 無預估 summary names a route once when two of its patterns share a status (a branch, a short trip)', () => {
    const p = run(
      res([
        a({ key: '1', routeName: '299', etaSeconds: 600 }),
        a({ key: '2', routeId: 'tnn:R藍24 a', routeName: '藍24', status: 'no_data', etaSeconds: null }),
        a({ key: '3', routeId: 'tnn:R藍24 b', routeName: '藍24', status: 'no_data', etaSeconds: null }),
        a({ key: '4', routeName: '7', status: 'no_data', etaSeconds: null }),
      ]),
    );
    expect(p.statusGroups[0]!.rows).toHaveLength(3);
    expect(renderCardsHtml(p)).toContain('<em>無資料</em> 7、藍24</span>');
  });
  it('says there are no times, not no data, where a direction has neither a live feed nor a timetable', () => {
    const p = run(res([a({ status: 'no_data', etaSeconds: null, tier: 'scheduled', fallback: 'nothing' })], null));
    expect(p.statuses.map(x => x.label.text)).toEqual(['無到站資訊']);
    expect(etaLabel(p.statuses[0]!.arrival, null, t0, 'en').text).toBe('No times');
    expect(p.notices).toEqual([]);
  });
  it('stale feed: no ETAs shown, per-route 資料過舊 cards and a stale banner', () => {
    const p = run(
      res([a({ routeName: '299', etaSeconds: 600 }), a({ routeName: '12', status: 'not_in_service', etaSeconds: null })]),
      t0 + 400_000,
    );
    expect(p.timed).toEqual([]);
    expect(p.statuses.map(x => x.label.text)).toEqual(['資料過舊', '資料過舊']);
    expect(p.notices).toEqual([{ kind: 'stale', text: '資料已過舊，暫不顯示到站時間' }]);
    const html = renderCardsHtml(p);
    expect(html).toContain('資料過舊');
    expect(html).not.toContain('<small>分</small>');
    expect(html).not.toContain('無班次');
  });
  it('unknown clock (no source timestamp): 時間未知 per route, never a time, and no device-clock advice', () => {
    const p = run(res([a({ etaSeconds: 60 })], null));
    expect(p.timed).toEqual([]);
    expect(p.statuses.map(x => x.label.text)).toEqual(['時間未知']);
    expect(p.notices).toEqual([{ kind: 'unknown', text: '來源未提供更新時間，暫不顯示到站時間' }]);
    expect(renderCardsHtml(p)).toContain('時間未知');
  });
  it('device clock behind the source is treated as unknown, never fresh', () => {
    const p = run(res([a({ etaSeconds: 60 })]), t0 - 120_000);
    expect(p.timed).toEqual([]);
    expect(p.statuses.map(x => x.label.text)).toEqual(['時間未知']);
    expect(p.notices).toEqual([{ kind: 'unknown', text: '無法確認資料時間，暫不顯示到站時間（請檢查裝置時間）' }]);
  });
  it('a source clock ahead of the device: trusted time names the cause, without making the data fresher (#264)', () => {
    const r = res([a({ etaSeconds: 60 })]),
      now = t0 - 5 * 60_000; // the source clock reads 5 min ahead of the device
    const at = (deviceClock: { offsetMs: number; errorMs: number; at: number } | null) =>
      presentLocation({ result: r, locationId: 'L1', now, lastError: null, deviceClock });
    // The device clock is right: the feed's stamp is wrong, so no device-clock advice.
    const source = at({ offsetMs: 0, errorMs: 300, at: now });
    expect(source.statuses.map(x => x.label.text)).toEqual(['時間未知']);
    expect(source.notices).toEqual([
      { kind: 'unknown', text: '無法確認資料時間，暫不顯示到站時間（來源資料時間超前實際時間，非裝置問題）' },
    ]);
    // The device clock is 5 min slow: say how slow.
    const slow = at({ offsetMs: -5 * 60_000, errorMs: 300, at: now });
    expect(slow.statuses.map(x => x.label.text)).toEqual(['時間未知']);
    expect(slow.notices).toEqual([
      { kind: 'unknown', text: '無法確認資料時間，暫不顯示到站時間（裝置時間慢了約 5 分鐘，請檢查裝置時間）' },
    ]);
    // Slow and the stamp ahead of trusted time too: the slow clock is still named, never "not your device".
    expect(at({ offsetMs: -60_000 - 1_000, errorMs: 300, at: now }).notices).toEqual([
      { kind: 'unknown', text: '無法確認資料時間，暫不顯示到站時間（裝置時間慢了約 1 分鐘，請檢查裝置時間）' },
    ]);
    // The device clock is measured fast: that is the advice, never "not your device".
    expect(at({ offsetMs: 10 * 60_000, errorMs: 300, at: now }).notices).toEqual([
      { kind: 'unknown', text: '無法確認資料時間，暫不顯示到站時間（裝置時間快了約 10 分鐘，請檢查裝置時間）' },
    ]);
    // No estimate: the device-clock advice, as before.
    expect(at(null).notices).toEqual([{ kind: 'unknown', text: '無法確認資料時間，暫不顯示到站時間（請檢查裝置時間）' }]);
  });
  it('device clock measured ahead (#263): fresh data reads unverifiable with the clock named, not 資料過舊', () => {
    const deviceClock = { offsetMs: 600_000, errorMs: 500, at: t0 };
    const p = presentLocation({ result: res([a({ etaSeconds: 600 })]), locationId: 'L1', now: t0 + 630_000, deviceClock });
    expect(p.timed).toEqual([]);
    expect(p.statuses.map(x => x.label.text)).toEqual(['請檢查裝置時間']);
    expect(p.notices).toEqual([{ kind: 'unknown', text: '無法確認資料時間，暫不顯示到站時間（裝置時間快了約 10 分鐘，請檢查裝置時間）' }]);
    // Without the measurement the same data reads stale, as before.
    expect(run(res([a({ etaSeconds: 600 })]), t0 + 630_000).notices).toEqual([{ kind: 'stale', text: '資料已過舊，暫不顯示到站時間' }]);
  });
  it('device clock measured ahead, but one feed is stale even by trusted time: that one stays 資料過舊', () => {
    const deviceClock = { offsetMs: 600_000, errorMs: 500, at: t0 };
    const p = presentLocation({
      result: res([a({ key: 'old', routeName: '12', sourceUpdatedAt: t0 - 3_600_000 }), a({ key: 'new', routeName: '299' })]),
      locationId: 'L1',
      now: t0 + 630_000,
      deviceClock,
      lang: 'en',
    });
    expect(p.statuses.map(x => [x.arrival.routeName, x.label.text])).toEqual([
      ['12', 'Data too old'],
      ['299', 'Check device clock'],
    ]);
    expect(p.notices).toEqual([
      { kind: 'stale', text: 'Some data is too old; its arrival times are hidden' },
      {
        kind: 'unknown',
        text: "Can't verify some data times; those arrival times are hidden (the device clock is about 10 min fast; check the device clock)",
      },
    ]);
  });
  it('per-arrival source clocks: one stale route does not hide a fresh one', () => {
    const p = run(
      res([
        a({ key: 'old', routeName: '12', etaSeconds: 600, sourceUpdatedAt: t0 - 400_000 }),
        a({ key: 'new', routeName: '299', etaSeconds: 600 }),
      ]),
    );
    expect(p.timed.map(x => x.arrival.routeName)).toEqual(['299']);
    expect(p.statuses.map(x => x.arrival.routeName)).toEqual(['12']);
    expect(p.statuses[0]!.label.text).toBe('資料過舊');
  });
  it('uses selected row clocks for freshness notices', () => {
    for (const source of [null, t0 - 400_000]) {
      const p = run(res([a({ sourceUpdatedAt: t0 })], source));
      expect(p.timed).toHaveLength(1);
      expect(p.notices).toEqual([]);
    }
    for (const source of [null, t0 - 400_000]) {
      const p = run(res([a({ sourceUpdatedAt: t0 }), a({ routeName: '2', sourceUpdatedAt: source })]));
      expect(p.timed).toHaveLength(1);
      expect(p.notices[0]!.text).toContain('部分資料');
    }
  });
  it('waits of 1799/1800/2400 s are all ordinary cards; no 30-minute cut-off group', () => {
    const p = run(
      res([a({ routeName: '299', etaSeconds: 1799 }), a({ routeName: '12', etaSeconds: 1800 }), a({ routeName: '652', etaSeconds: 2400 })]),
      t0,
    );
    expect(p.timed.map(x => x.arrival.routeName)).toEqual(['299', '12', '652']);
    expect(p.statuses).toEqual([]);
    expect(p.statusGroups).toEqual([]);
    const html = renderCardsHtml(p);
    expect(html).toContain('29<small>分</small>');
    expect(html).toContain('30<small>分</small>');
    expect(html).toContain('40<small>分</small>');
    expect(html.match(/class="bus /g)!.length).toBe(3);
    expect(html).not.toContain('30分以上');
    expect(html).not.toContain('無預估');
    expect(html).not.toContain('無班次');
  });
  it('countdown: the same data renders minutes that fall as time passes, then 進站中', () => {
    const r = res([a({ routeName: '299', etaSeconds: 2400 })]);
    expect(renderCardsHtml(run(r, t0 + 30_000))).toContain('39<small>分</small>');
    expect(renderCardsHtml(run(r, t0 + 90_000))).toContain('38<small>分</small>');
    const due = run(res([a({ routeName: '299', etaSeconds: 240 })]), t0 + 200_000); // 40 s left, feed still aging
    expect(due.timed[0]!.label).toMatchObject({ kind: 'now', text: '進站中' });
    expect(renderCardsHtml(due)).toContain('dueNow');
  });
  it('overdue bus flips to 更新中 instead of claiming an arrival forever', () => {
    const p = run(res([a({ etaSeconds: 30 })]), t0 + 119_000);
    expect(p.timed).toEqual([]);
    expect(p.statuses[0]!.label.text).toBe('更新中');
  });
  it('banner notices: simulated, fetch error with/without a previous result', () => {
    expect(run(res([a({})], t0, { simulated: true })).notices[0]).toMatchObject({ kind: 'sim', text: '模擬資料，非即時到站時間' });
    expect(run(res([a({})]), t0 + 60_000, 'boom').notices[0]).toMatchObject({ kind: 'err', text: '更新失敗，顯示 65 秒前取得的資料' });
    const noResult = run(null, t0 + 60_000, 'boom');
    expect(noResult.notices).toEqual([{ kind: 'err', text: '無法取得到站資料，將自動重試' }]);
    expect(noResult.emptyText).toBeNull(); // loading state is the app's job, not the model's
    expect(run(null).notices).toEqual([]); // plain loading: no banners
  });
  it('reports an unchanged successful fetch without changing source freshness', () => {
    const normal = run(res([a({})]));
    const repeated = presentLocation({ result: res([a({})]), locationId: 'L1', now: t0 + 60_000, unchanged: true });
    expect(normal.notices).toEqual([]);
    expect(repeated.notices).toEqual([{ kind: 'unchanged', text: '來源時間未更新，顯示仍為同一筆資料' }]);
    expect(repeated.timed[0]!.label.text).toBe('4 分'); // still from the old source clock, not fetch time
  });
  it('peek mode has useful content even with no ETAs: status cards replace the empty line', () => {
    const html = renderCardsHtml(
      run(
        res([
          a({ routeName: '630', status: 'not_in_service', etaSeconds: null }),
          a({ routeName: '270', status: 'skipped', etaSeconds: null }),
        ]),
      ),
    );
    expect(html).toContain('class="bus status"'); // real cards, visible while the sheet is peeked
    expect(html).toContain('今日未營運');
    expect(html).toContain('交管不停靠');
    expect(html).not.toContain('class="empty"');
    expect(html).not.toContain('無班次');
  });
});

describe("the boarding side's own source clock", () => {
  const mixed = (ntpcSourceUpdatedAt: number | null) =>
    res([a({ routeId: 'tpe:R1' }), a({ routeId: 'ntpc:R2', sourceUpdatedAt: t0 - 7_200_000 })], t0, { ntpcSourceUpdatedAt });
  it('is the older feed clock of the cities serving the side, so a fresh Taipei feed never vouches for New Taipei', () => {
    expect(run(mixed(t0 - 90_000)).sourceUpdatedAt).toBe(t0 - 90_000);
    expect(run(mixed(t0 + 5_000)).sourceUpdatedAt).toBe(t0);
  });
  it('uses feed clocks, not a held forecast: a frozen prediction does not make a fresh feed look hours old', () => {
    expect(run(mixed(t0)).sourceUpdatedAt).toBe(t0); // the New Taipei row's own clock is two hours old
  });
  it("counts only the cities on this side: another side's or city's clock does not count", () => {
    const r = res([a({ routeId: 'tpe:R1' }), a({ routeId: 'ntpc:R2', locationId: 'L2' })], t0, { ntpcSourceUpdatedAt: 1 });
    expect(run(r).sourceUpdatedAt).toBe(t0);
    const onlyNtpc = res([a({ routeId: 'ntpc:R2' })], 1, { ntpcSourceUpdatedAt: t0 - 30_000 });
    expect(run(onlyNtpc).sourceUpdatedAt).toBe(t0 - 30_000);
  });
  it('leaves out a city with no usable clock, and is unknown only when none has one', () => {
    expect(run(mixed(null)).sourceUpdatedAt).toBe(t0); // New Taipei never loaded: the Taipei label still shows
    expect(run(res([a({})], null)).sourceUpdatedAt).toBeNull();
    expect(run(null).sourceUpdatedAt).toBeNull();
  });
  it('is the result clock when the side has no rows, or the result predates the New Taipei clock', () => {
    expect(run(res([a({ locationId: 'L2' })])).sourceUpdatedAt).toBe(t0);
    expect(run(res([a({ routeId: 'ntpc:R2' })], t0 - 10_000)).sourceUpdatedAt).toBe(t0 - 10_000);
  });
});

describe('an empty side served by New Taipei only', () => {
  // An unscoped stop request's `sourceUpdatedAt` is Taipei's; with no rows, the side is dated by its one city's own clock.
  const empty = (ntpcSourceUpdatedAt?: number | null) => res([], t0, ntpcSourceUpdatedAt === undefined ? {} : { ntpcSourceUpdatedAt });
  const show = (r: ArrivalsResult) => presentLocation({ result: r, locationId: 'L1', now: t0 + 60_000, city: 'ntpc' });
  it("reads New Taipei's clock, never Taipei's", () => {
    expect(show(empty(t0 - 30_000)).sourceUpdatedAt).toBe(t0 - 30_000);
  });
  it('shows a missing New Taipei clock as missing', () => {
    for (const r of [empty(), empty(null)]) {
      const p = show(r);
      expect(p.sourceUpdatedAt).toBeNull();
      expect(p.notices.map(n => n.kind)).toContain('unknown');
    }
  });
  it('a stale New Taipei clock is stale though Taipei is fresh', () => {
    expect(show(empty(t0 - 3_600_000)).notices.map(n => n.kind)).toContain('stale');
  });
  it("names a failed New Taipei download, instead of blaming the source's clock", () => {
    const p = show({ ...empty(null), failedSources: ['ntpc'] });
    expect(p.notices.map(n => n.text)).toEqual(['新北市到站資料暫時無法取得']);
  });
  it("an empty Taipei side next to New Taipei rows is not dated by New Taipei's clock", () => {
    const r = res([a({ routeId: 'ntpc:R2', locationId: 'L2' })], t0 - 20_000, { ntpcSourceUpdatedAt: t0 - 20_000 });
    const p = presentLocation({ result: r, locationId: 'L1', now: t0 + 60_000, city: 'tpe' });
    expect(p.sourceUpdatedAt).toBeNull();
    expect(p.notices.map(n => n.kind)).toContain('unknown');
  });
  it('without a city, an empty side keeps the result clock (Taipei)', () => {
    expect(presentLocation({ result: empty(t0 - 30_000), locationId: 'L1', now: t0 + 60_000 }).sourceUpdatedAt).toBe(t0);
  });
});

describe('recently departed rows', () => {
  const entry = (o: Partial<DepartedEntry> = {}): DepartedEntry => ({
    key: 'k',
    routeId: 'r',
    stopId: 's',
    locationId: 'L1',
    direction: 0,
    departedAt: t0,
    expiresAt: t0 + 100_000,
    evidence: 'rollover',
    nextImminent: false,
    ...o,
  });
  const log = (...es: DepartedEntry[]): DepartureLog => ({ last: new Map(), departed: new Map(es.map(x => [x.key, x])) });
  const go = (r: ArrivalsResult | null, departures: DepartureLog | null | undefined, now = t0 + 60_000, lastError: string | null = null) =>
    presentLocation({ result: r, locationId: 'L1', now, lastError, departures });

  it('moves the row to recent, out of timed, statuses and statusGroups', () => {
    const p = go(
      res([
        a({ etaSeconds: 900 }),
        a({ key: 'k2', routeName: '2', etaSeconds: 600 }),
        a({ key: 'k3', routeName: '3', status: 'not_departed', etaSeconds: null }),
      ]),
      log(entry()),
    );
    expect(p.recent.map(x => x.arrival.key)).toEqual(['k']);
    expect(p.recent[0]!.departed?.evidence).toBe('rollover');
    expect(p.timed.map(x => x.arrival.key)).toEqual(['k2']);
    expect(p.statuses.map(x => x.arrival.key)).toEqual(['k3']);
    expect(p.recent[0]!.label.kind).toBe('minutes'); // the label stays the truthful next-bus label
  });
  it('a departed not_departed row leaves statusGroups', () => {
    const p = go(res([a({ status: 'not_departed', etaSeconds: null })]), log(entry()));
    expect(p.recent).toHaveLength(1);
    expect(p.statuses).toEqual([]);
    expect(p.statusGroups).toEqual([]);
    expect(p.emptyText).toBeNull();
  });
  it('an imminent next bus stays in timed with the departed note attached', () => {
    const p = go(res([a({ etaSeconds: 200 })]), log(entry({ nextImminent: true })));
    expect(p.recent).toEqual([]);
    expect(p.timed[0]!.departed?.nextImminent).toBe(true);
  });
  it('a stale row hides its entry; an error banner does not', () => {
    const stale = res([a({ etaSeconds: 900 })], t0 - 400_000);
    expect(go(stale, log(entry()), t0).recent).toEqual([]);
    const ok = go(res([a({ etaSeconds: 900 })]), log(entry()), t0 + 60_000, 'boom');
    expect(ok.recent).toHaveLength(1);
    expect(ok.notices.some(n => n.kind === 'err')).toBe(true);
  });
  it('an expired entry is not shown; recent is newest first', () => {
    expect(go(res([a({ etaSeconds: 900 })]), log(entry({ expiresAt: t0 + 60_000 }))).recent).toEqual([]);
    const p = go(
      res([a({ etaSeconds: 900 }), a({ key: 'k2', routeName: '2', etaSeconds: 900 })]),
      log(entry(), entry({ key: 'k2', departedAt: t0 + 10_000 })),
    );
    expect(p.recent.map(x => x.arrival.key)).toEqual(['k2', 'k']);
  });
  it('without departures the output is unchanged', () => {
    const r = res([a({ etaSeconds: 900 }), a({ key: 'k3', status: 'not_departed', etaSeconds: null })]);
    const base = run(r);
    expect(base.recent).toEqual([]);
    expect(go(r, null)).toEqual(base);
    expect(go(r, undefined)).toEqual(base);
  });
});

describe('data failures at one boarding side', () => {
  const tpe = (s: Partial<Arrival> = {}) => a({ key: 'tpe', routeId: 'tpe:R1', routeName: '1', ...s });
  const ntpc = (s: Partial<Arrival> = {}) => a({ key: 'ntpc', routeId: 'ntpc:R2', routeName: '2', ...s });
  const at = (r: ArrivalsResult, now: number, lang: 'zh-Hant' | 'en' = 'zh-Hant') =>
    presentLocation({ result: r, locationId: 'L1', now, lang });

  it('Taipei failed with an earlier feed kept: names the failure, keeps its rows on their own old clock, no device-clock advice', () => {
    const r = res([tpe({ etaSeconds: 600 }), ntpc({ etaSeconds: 300, sourceUpdatedAt: t0 + 50_000 })], t0, {
      ntpcSourceUpdatedAt: t0 + 50_000,
      failedSources: ['tpe'],
    });
    const p = at(r, t0 + 60_000);
    expect(p.notices).toEqual([{ kind: 'err', text: '臺北市到站資料更新失敗，顯示較早的資料' }]);
    expect(p.timed.map(x => [x.arrival.routeName, x.label.text])).toEqual([
      ['2', '4 分'],
      ['1', '9 分'], // 600 s minus 60 s since its OWN clock, not refreshed
    ]);
    expect(at(r, t0 + 60_000, 'en').notices[0]!.text).toBe('Taipei arrival update failed; showing earlier data');
    expect(p.sourceUpdatedAt).toBe(t0); // the older clock labels the side
    // the kept Taipei rows age into 資料過舊 honestly while New Taipei stays live
    const later = at(
      { ...r, ntpcSourceUpdatedAt: t0 + 350_000, arrivals: [r.arrivals[0]!, { ...r.arrivals[1]!, sourceUpdatedAt: t0 + 350_000 }] },
      t0 + 360_000,
    );
    expect(later.statuses.map(x => [x.arrival.routeName, x.label.text])).toEqual([['1', '資料過舊']]);
    expect(later.notices.map(n => n.kind)).toEqual(['err', 'stale']);
  });

  it('Taipei failed with nothing kept: says unavailable, never "check the device clock"', () => {
    const r = res([tpe({ status: 'no_data', etaSeconds: null }), ntpc({ etaSeconds: 300, sourceUpdatedAt: t0 })], null, {
      ntpcSourceUpdatedAt: t0,
      failedSources: ['tpe'],
    });
    const zh = at(r, t0 + 60_000),
      en = at(r, t0 + 60_000, 'en');
    expect(zh.notices).toEqual([{ kind: 'err', text: '臺北市到站資料暫時無法取得' }]);
    expect(en.notices).toEqual([{ kind: 'err', text: 'Taipei arrival times are unavailable right now' }]);
    expect(zh.timed.map(x => x.arrival.routeName)).toEqual(['2']);
    expect(zh.statuses.map(x => x.label.text)).toEqual(['時間未知']);
  });

  it('New Taipei failed with nothing kept: its rows read unconfirmed and the notice names New Taipei', () => {
    const r = res([tpe({ etaSeconds: 300 }), ntpc({ status: 'unconfirmed', etaSeconds: null, sourceUpdatedAt: null })], t0, {
      ntpcSourceUpdatedAt: null,
      failedSources: ['ntpc'],
    });
    const p = at(r, t0 + 60_000);
    expect(p.notices).toEqual([{ kind: 'err', text: '新北市到站資料暫時無法取得' }]);
    expect(at(r, t0 + 60_000, 'en').notices).toEqual([{ kind: 'err', text: 'New Taipei arrival times are unavailable right now' }]);
    expect(p.statuses.map(x => x.label.text)).toEqual(['到站時間未確認']);
    const kept = res([tpe({ etaSeconds: 300 }), ntpc({ etaSeconds: 300, sourceUpdatedAt: t0 - 30_000 })], t0, {
      ntpcSourceUpdatedAt: t0 - 30_000,
      failedSources: ['ntpc'],
    });
    expect(at(kept, t0 + 60_000).notices).toEqual([{ kind: 'err', text: '新北市到站資料更新失敗，顯示較早的資料' }]);
    expect(at(kept, t0 + 60_000, 'en').notices[0]!.text).toBe('New Taipei arrival update failed; showing earlier data');
  });

  it('a failed city with no rows at this side adds no notice', () => {
    const r = res([tpe({ etaSeconds: 300 })], t0, { failedSources: ['ntpc'], ntpcSourceUpdatedAt: null });
    expect(at(r, t0 + 60_000).notices).toEqual([]);
  });

  it('missing vs future clock at a mixed side: each gets its own advice', () => {
    const r = res([tpe({ etaSeconds: 300 }), ntpc({ etaSeconds: 300, sourceUpdatedAt: t0 + 200_000 })], null, {
      ntpcSourceUpdatedAt: t0 + 200_000,
    });
    const p = at(r, t0 + 60_000);
    expect(p.notices).toEqual([
      { kind: 'unknown', text: '部分資料來源未提供更新時間，無法顯示其到站時間' },
      { kind: 'unknown', text: '部分資料時間無法確認，無法顯示其到站時間（請檢查裝置時間）' },
    ]);
    expect(at(r, t0 + 60_000, 'en').notices.map(n => n.text)).toEqual([
      'Some sources gave no update time; those arrival times are hidden',
      "Can't verify some data times; those arrival times are hidden (check the device clock)",
    ]);
  });

  it('a fetch error keeps the previous rows and says how old the fetch is, in both languages', () => {
    const r = res([a({})]);
    expect(presentLocation({ result: r, locationId: 'L1', now: t0 + 60_000, lastError: 'x', lang: 'en' }).notices[0]!.text).toBe(
      'Update failed; showing data fetched 65 seconds ago',
    );
  });

  it('resume after ten minutes in the background: old rows read 資料過舊 at once, never the old minutes', () => {
    const r = res([a({ etaSeconds: 900 })]);
    expect(run(r, t0 + 30_000).timed[0]!.label.text).toBe('14 分');
    const resumed = run(r, t0 + 600_000);
    expect(resumed.timed).toEqual([]);
    expect(resumed.statuses[0]!.label.text).toBe('資料過舊');
    expect(resumed.notices).toEqual([{ kind: 'stale', text: '資料已過舊，暫不顯示到站時間' }]);
  });
});

describe('公車在附近 on an overdue held estimate (#290)', () => {
  // A 30 s estimate first seen at t0, held: due at t0 + 30 s, overdue (到站時間未確認) from t0 + 75 s.
  const held = (over: Partial<Arrival> = {}) =>
    a({ key: 'h', routeName: '307', etaSeconds: 30, sourceUpdatedAt: t0, predictionExpiresAt: t0 + 75_000, ...over });
  const at = (rows: Arrival[], now: number, busNearby?: (x: Arrival) => boolean) =>
    presentLocation({ result: res([a({ key: 'f', routeName: '299', etaSeconds: 600 }), ...rows]), locationId: 'L1', now, busNearby });

  it('reads 公車在附近 as a due card, ahead of later buses, when live GPS puts the bus just before the stop', () => {
    const asked: string[] = [];
    const p = at([held()], t0 + 80_000, x => (asked.push(x.key), true));
    expect(asked).toEqual(['h']); // only the overdue row is asked about
    expect(p.timed.map(x => [x.arrival.routeName, x.label.text, x.label.kind, x.label.nearby])).toEqual([
      ['307', '公車在附近', 'now', true],
      ['299', '8 分', 'minutes', undefined],
    ]);
    expect(p.statuses).toEqual([]);
    const html = renderCardsHtml(p);
    expect(html).toContain('附近');
    expect(html).toContain('公車在附近'); // the accessible name says it in full
    for (const card of labelNotInName(html)) expect(card.missing, card.name).toEqual([]); // and every word the card shows (附近)
    expect(html).not.toContain('到站時間未確認');
    const en = presentLocation({ result: res([held()]), locationId: 'L1', now: t0 + 80_000, busNearby: () => true, lang: 'en' });
    expect(en.timed[0]!.label.text).toBe('Bus nearby');
    expect(renderCardsHtml(en, 'en')).toContain('Near');
  });

  it('keeps 到站時間未確認 without that GPS evidence, and never asks for a row that is not an overdue estimate', () => {
    const asked: string[] = [];
    const ask = (x: Arrival) => (asked.push(x.key), false);
    expect(at([held()], t0 + 80_000, ask).statuses.map(x => x.label.text)).toEqual(['到站時間未確認']);
    expect(at([held()], t0 + 80_000).statuses.map(x => x.label.text)).toEqual(['到站時間未確認']); // no live buses at all
    // Not overdue yet: still 進站中, whatever the GPS says.
    expect(at([held()], t0 + 20_000, () => true).timed.map(x => x.label.text)).toEqual(['進站中', '9 分']);
    // A row the feed itself left out (status unconfirmed) is not a held estimate: it keeps its status.
    const missing = a({ key: 'm', routeName: '843', status: 'unconfirmed', etaSeconds: null });
    expect(at([missing], t0 + 80_000, ask).statuses.map(x => x.label.text)).toEqual(['到站時間未確認']);
    expect(asked).toEqual(['h']);
  });
});
