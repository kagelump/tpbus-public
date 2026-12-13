// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { routeTimetableSlot } from '../src/features/route/timetable-slot';
import * as chunk from '../src/features/route/timetable';
import { timetableHtml } from '../src/features/route/timetable';
import type { RouteDetail } from '../src/core/route-detail';
import type { Lang } from '../src/core/i18n';

// 2026-12-14 08:00 Taipei, a Monday.
const NOW = Date.UTC(2026, 11, 14, 0, 0);
const HOSTS = { tpe: 'https://feeds/blobbus', ntpc: 'https://feeds/ntpcbus' };
const labels = { 'tpe:P1': { zh: 'B1', en: '' }, 'tpe:P2': { zh: 'B2', en: '' } };
const detail = (routeId = 'tpe:R1'): RouteDetail =>
  ({ routeId, servicePaths: { parentPageId: '', paths: {}, labels } }) as unknown as RouteDetail;
const INDEX = { routeIdByPath: { 'tpe:P1': 'tpe:R1', 'tpe:P2': 'tpe:R1', 'tpe:P7': 'tpe:R7', 'kl:P1': 'tpe:R1' } };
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
      now: () => NOW,
    },
    importChunk,
  );
  const render = (d = detail()) => {
    document.body.innerHTML = sectionHtml(d.routeId);
    mount(document.body, d);
    return document.querySelector<HTMLDetailsElement>('details');
  };
  return { fetch, importChunk, render };
}
const open = async (el: HTMLDetailsElement) => {
  el.open = true;
  el.dispatchEvent(new Event('toggle'));
  await flush();
};

afterEach(() => chunk.resetForTest());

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
    expect(body.querySelector('.rd-tt-branch-name')?.textContent).toBe('B1');
    expect([...body.querySelectorAll('li')].map(li => li.textContent)).toEqual(['07:00', '09:00–11:00every 10–15 min', '22:00 Last']);
    expect(body.querySelector('.rd-tt-dep')?.classList.contains('past')).toBe(true); // 07:00 before 08:00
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
    expect(zh).toContain('福美站 發車');
    expect(zh).toContain('末班');
    expect(timetableHtml(branches, 'en', NOW, true)).toContain('Today (Monday) · Taipei time');
    expect(timetableHtml(branches, 'en', NOW, true)).toContain('From 福美站');
  });
});
