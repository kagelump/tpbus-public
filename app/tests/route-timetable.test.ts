// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { routeTimetableSlot } from '../src/features/route/timetable-slot';
import * as chunk from '../src/features/route/timetable';
import { timetableHtml } from '../src/features/route/timetable';
import type { RouteDetail } from '../src/core/route-detail';
import type { Lang } from '../src/core/i18n';
import { patchRouteSheet } from '../src/ui/route-detail';

// 2026-12-14 08:00 Taipei, a Monday.
const NOW = Date.UTC(2026, 11, 14, 0, 0);
let clockNow = NOW;
const HOSTS = { tpe: 'https://feeds/blobbus', ntpc: 'https://feeds/ntpcbus' };
const labels = { 'tpe:P1': { zh: 'B1', en: '' }, 'tpe:P2': { zh: 'B2', en: '' } };
const detail = (routeId = 'tpe:R1'): RouteDetail =>
  ({ routeId, servicePaths: { parentPageId: '', paths: {}, labels } }) as unknown as RouteDetail;
let INDEX: { routeIdByPath?: Record<string, string> } = {
  routeIdByPath: { 'tpe:P1': 'tpe:R1', 'tpe:P2': 'tpe:R1', 'tpe:P7': 'tpe:R7', 'kl:P1': 'tpe:R1' },
};
const sectionHtml = (routeId: string) =>
  `<div class="rd-info-wrap"><details class="rd-info rd-timetable" data-route-timetable="${routeId}"><summary>Today's timetable</summary><div class="rd-info-body" data-tt-body><p>Loading timetable…</p></div></details></div>`;
const FEEDS: Record<string, unknown> = {
  'https://feeds/blobbus/GetTimeTable.gz': {
    BusInfo: [
      { PathAttributeId: 1, DateType: '0', DateValue: '2', DepartureTime: '0700', IsLastBus: '0' },
      { PathAttributeId: 1, DateType: '0', DateValue: '2', DepartureTime: '2200', IsLastBus: '1' },
      { PathAttributeId: 3, DateType: '0', DateValue: '2', DepartureTime: '0600', IsLastBus: '0' },
    ],
  },
  'https://feeds/blobbus/GetSemiTimeTable.gz': {
    BusInfo: [
      { PathAttributeId: 1, DateType: '0', DateValue: '2', StartTime: '0900', EndTime: '1100', LongHeadway: '10', LowHeadway: '15' },
    ],
  },
};
const flush = async () => {
  for (let i = 0; i < 4; i++) await new Promise(r => setTimeout(r, 0));
};
function setup(o: { fetch?: (url: string) => Promise<unknown>; hosts?: typeof HOSTS | null; lang?: Lang } = {}) {
  const fetch = vi.fn(o.fetch ?? (async (url: string) => (url in FEEDS ? FEEDS[url] : Promise.reject(new Error('404')))));
  const importChunk = vi.fn(async () => chunk);
  const mount = routeTimetableSlot(
    {
      index: () => INDEX,
      hosts: o.hosts === undefined ? HOSTS : o.hosts,
      fetch: fetch as <T>(url: string) => Promise<T>,
      lang: () => o.lang ?? 'en',
      now: () => clockNow,
    },
    importChunk,
  );
  const render = (d = detail()) => {
    document.body.innerHTML = sectionHtml(d.routeId);
    mount(document.body, d);
    return document.querySelector<HTMLDetailsElement>('details');
  };
  return { fetch, importChunk, render, mount };
}
const open = async (el: HTMLDetailsElement) => {
  el.open = true;
  el.dispatchEvent(new Event('toggle'));
  await flush();
};

const BASE_INDEX = INDEX;
afterEach(() => {
  chunk.resetForTest();
  clockNow = NOW;
  INDEX = BASE_INDEX;
});

describe('route timetable section', () => {
  it('loads nothing until opened, then lists today by branch, leaving out branches with no service', async () => {
    const { fetch, importChunk, render } = setup();
    const el = render()!;
    await flush();
    expect(importChunk).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    await open(el);
    expect(fetch.mock.calls.map(c => c[0]).sort()).toEqual([
      'https://feeds/blobbus/GetSemiTimeTable.gz',
      'https://feeds/blobbus/GetSpecTimeTable.gz',
      'https://feeds/blobbus/GetTimeTable.gz',
    ]);
    const body = el.querySelector('[data-tt-body]')!;
    expect(body.querySelectorAll('.rd-tt-branch')).toHaveLength(1);
    expect([...body.querySelectorAll('li')].map(li => li.textContent)).toEqual([
      '07:00 (passed)', // before 08:00: dimmed, and said so to screen readers
      'Now',
      '09:00–11:00 every 10–15 min',
      '22:00 Last bus',
    ]);
    expect(body.querySelector('.rd-tt-dep')?.classList.contains('past')).toBe(true);
    expect(body.querySelector('.rd-tt-now')?.getAttribute('aria-hidden')).toBe('true');
    expect(body.querySelector('.rd-tt-branch-name')?.textContent).toBe('B1 · scheduled departures');
    expect(body.querySelector('ul')?.getAttribute('aria-label')).toBe('B1 · scheduled departures');
    expect(body.textContent).toContain('Today (Monday)');
  });
  it('stays open with its body across re-renders, without downloading again', async () => {
    const { fetch, render } = setup();
    await open(render()!);
    const again = render()!;
    await flush();
    expect(again.open).toBe(true);
    expect(again.querySelectorAll('.rd-tt-dep')).toHaveLength(2);
    expect(fetch).toHaveBeenCalledTimes(3);
  });
  it('an ETA tick patches the sheet around an open timetable: its filled body stays, refilled in place to the minute', async () => {
    const { fetch, mount } = setup();
    document.body.innerHTML = '<div id="route-sheet"></div>';
    const scope = document.getElementById('route-sheet')!;
    const sheet = (eta: string) =>
      `<ol class="rd-stop-list"><li><button class="rd-stop" data-focus-key="rd:1">站 <span class="rd-eta">${eta}</span></button></li></ol>${sectionHtml('tpe:R1')}`;
    expect(patchRouteSheet(scope, false, sheet('3 min'))).toBe(false);
    mount(scope, detail());
    const section = scope.querySelector<HTMLDetailsElement>('details')!;
    await open(section);
    const body = section.querySelector('[data-tt-body]')!;
    const first = body.querySelector('li')!;
    const before = body.innerHTML;
    expect(body.querySelectorAll('.rd-tt-dep')).toHaveLength(2);
    // The fresh markup still carries "Loading timetable…" in the body: it is not compared, so the tick patches.
    expect(patchRouteSheet(scope, true, sheet('2 min'))).toBe(true);
    mount(scope, detail(), true);
    expect(scope.querySelector('details')).toBe(section);
    expect(section.open).toBe(true);
    expect(scope.querySelector('.rd-eta')?.textContent).toBe('2 min');
    expect(body.innerHTML).toBe(before); // nothing moved within the minute: untouched
    expect(body.querySelector('li')).toBe(first);
    // Later that evening a tick refills it: the last bus has passed and says so.
    clockNow = NOW + 14.5 * 3600_000;
    expect(patchRouteSheet(scope, true, sheet('1 min'))).toBe(true);
    mount(scope, detail(), true);
    expect([...body.querySelectorAll('li')].map(li => li.textContent)).toContain('22:00 Last bus (passed)');
    expect(fetch).toHaveBeenCalledTimes(3);
  });
  it('opens the re-rendered section when the sheet re-rendered while the chunk loaded', async () => {
    const { render } = setup();
    const first = render()!;
    first.open = true;
    first.dispatchEvent(new Event('toggle'));
    const second = render()!; // before the chunk resolves
    await flush();
    expect(second.open).toBe(true);
    expect(second.querySelectorAll('.rd-tt-dep')).toHaveLength(2);
  });
  it('says so when the source has nothing for the route today, and leaves the section out of the next fresh render', async () => {
    const { render } = setup();
    const el = render(detail('tpe:R7'))!;
    await open(el);
    expect(el.textContent).toContain('The source has no timetable for this route today.');
    el.open = false;
    el.dispatchEvent(new Event('toggle'));
    expect(render(detail('tpe:R7'))).toBeNull();
  });
  it('offers a retry when the download fails', async () => {
    let fail = true;
    const { render } = setup({ fetch: async url => (fail ? Promise.reject(new Error('offline')) : (FEEDS[url] ?? null)) });
    const el = render()!;
    await open(el);
    expect(el.textContent).toContain('The timetable could not be loaded.');
    fail = false;
    el.querySelector<HTMLButtonElement>('[data-tt-retry]')!.click();
    await flush();
    expect(el.querySelectorAll('.rd-tt-dep')).toHaveLength(2);
  });
  it('fills every open section when the download settles, not only the route that started it', async () => {
    let release!: () => void;
    const held = new Promise<void>(r => (release = r));
    const { render } = setup({ fetch: async url => (await held, FEEDS[url] ?? Promise.reject(new Error('404'))) });
    await open(render()!); // route 1 starts the download
    INDEX = { routeIdByPath: { ...BASE_INDEX.routeIdByPath, 'tpe:P3': 'tpe:R3' } };
    const other = render(detail('tpe:R3'))!;
    await open(other);
    expect(other.textContent).toContain('Loading timetable');
    release();
    await flush();
    expect([...other.querySelectorAll('.rd-tt-dep')].map(li => li.textContent)).toEqual(['06:00 (passed)']);
  });
  it("re-reads the branches when a city's branch ids arrive after launch", async () => {
    INDEX = { routeIdByPath: { 'tpe:P9': 'tpe:R9' } }; // a cached index without this route's branch ids
    const { render } = setup();
    const first = render()!;
    await open(first); // nothing to look up: says so, never "nothing today"
    expect(first.textContent).toContain("can't be matched");
    first.open = false;
    first.dispatchEvent(new Event('toggle'));
    expect(render()).toBeNull(); // and is left out of fresh renders while that lasts
    INDEX = BASE_INDEX; // adopted: a new routeIdByPath object
    await open(render()!);
    expect(document.querySelectorAll('.rd-tt-dep')).toHaveLength(2);
  });
  it("asks New Taipei for no operator plan, and shows the weekly tables when Taipei's plan fails", async () => {
    const ntpcFeeds: Record<string, unknown> = {
      'https://feeds/ntpcbus/GetTimeTable.gz': { BusInfo: [{ PathAttributeId: 5, DateType: '0', DateValue: '2', DepartureTime: '0900' }] },
      'https://feeds/ntpcbus/GetSemiTimeTable.gz': { BusInfo: [] },
    };
    INDEX = { routeIdByPath: { 'ntpc:P5': 'ntpc:R5' } };
    const { fetch, render } = setup({ fetch: async url => (url in ntpcFeeds ? ntpcFeeds[url] : Promise.reject(new Error('404'))) });
    await open(render(detail('ntpc:R5'))!);
    expect(fetch.mock.calls.map(c => c[0]).sort()).toEqual([
      'https://feeds/ntpcbus/GetSemiTimeTable.gz',
      'https://feeds/ntpcbus/GetTimeTable.gz',
    ]);
    expect([...document.querySelectorAll('.rd-tt-dep')].map(li => li.textContent)).toEqual(['09:00']);
  });
  it('downloads again on a new Taipei service day', async () => {
    let now = NOW;
    const fetch = vi.fn(async (url: string) => (url in FEEDS ? FEEDS[url] : Promise.reject(new Error('404'))));
    const mount = routeTimetableSlot(
      { index: () => INDEX, hosts: HOSTS, fetch: fetch as <T>(url: string) => Promise<T>, lang: () => 'en', now: () => now },
      async () => chunk,
    );
    const draw = () => {
      document.body.innerHTML = sectionHtml('tpe:R1');
      mount(document.body, detail());
      return document.querySelector<HTMLDetailsElement>('details')!;
    };
    await open(draw());
    now += 86_400_000; // Tuesday: no weekly rows in FEEDS
    draw();
    await flush();
    expect(fetch).toHaveBeenCalledTimes(6);
    expect(document.body.textContent).toContain('The source has no timetable for this route today.');
    now = Date.parse('2026-12-25T09:00:00+08:00'); // a public holiday
    draw();
    await flush();
    expect(document.body.textContent).toContain('Today is a public holiday, and this route has no Saturday timetable.');
  });
  it('closes again when the chunk fails to load, so the next open retries', async () => {
    const importChunk = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(chunk);
    const mount = routeTimetableSlot(
      {
        index: () => INDEX,
        hosts: HOSTS,
        fetch: (async (url: string) => FEEDS[url]) as <T>(url: string) => Promise<T>,
        lang: () => 'en',
        now: () => NOW,
      },
      importChunk,
    );
    document.body.innerHTML = sectionHtml('tpe:R1');
    mount(document.body, detail());
    const el = document.querySelector<HTMLDetailsElement>('details')!;
    await open(el);
    expect(el.open).toBe(false);
    await open(el);
    expect(el.querySelectorAll('.rd-tt-dep')).toHaveLength(2);
  });
  it('removes the section when timetables are off', () => {
    expect(setup({ hosts: null }).render()).toBeNull();
  });
});

describe('timetableHtml', () => {
  const branches = [
    {
      key: 'tpe:P1',
      label: null,
      days: [
        {
          source: 'operator-plan' as const,
          firstStop: { zh: '福美站', en: null },
          items: [{ kind: 'departure' as const, time: '05:40', last: true }],
        },
      ],
    },
  ];
  it('names the first stop of an operator plan, and Taipei time only on a phone in another zone', () => {
    const zh = timetableHtml(branches, 'zh-Hant', NOW, false);
    expect(zh).toContain('今天（週一）');
    expect(zh).not.toContain('台北時間');
    expect(zh).toContain('從 福美站 發車');
    expect(zh).toContain('末班');
    expect(timetableHtml(branches, 'en', NOW, true)).toContain('Today (Monday) · Taipei time');
    expect(timetableHtml(branches, 'en', NOW, true)).toContain('From 福美站');
  });
  it('says on a public holiday that the weekly times are of a Saturday, but not of times listed for the date', () => {
    const weekly = [{ ...branches[0]!, days: [{ ...branches[0]!.days[0]!, source: 'weekly' as const }] }];
    const christmas = Date.parse('2026-12-25T08:00:00+08:00');
    expect(timetableHtml(weekly, 'zh-Hant', christmas, false)).toContain('今天是國定假日，以下為週六時刻，實際班次可能不同。');
    expect(timetableHtml(weekly, 'en', christmas, false)).toContain('Today is a public holiday: these are Saturday times and may differ.');
    expect(timetableHtml(branches, 'en', christmas, false)).not.toContain('holiday');
    expect(timetableHtml(weekly, 'en', NOW, false)).not.toContain('holiday');
  });
  it('escapes source names', () => {
    const hostile = [{ ...branches[0]!, label: '<img src=x>', days: [{ ...branches[0]!.days[0]!, firstStop: { zh: '"><b>', en: null } }] }];
    const html = timetableHtml(hostile, 'en', NOW, false);
    expect(html).not.toContain('<img');
    expect(html).toContain('From &quot;&gt;&lt;b&gt;');
    expect(html).toContain('&lt;img src=x&gt;');
  });
});
