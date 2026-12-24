import { describe, it, expect } from 'vitest';
import { presentLocation } from '../src/core/present';
import { renderCardsHtml } from '../src/ui/cards';
import type { DepartedEntry, DepartureLog } from '../src/core/departures';
import type { Arrival, ArrivalsResult } from '../src/core/types';
import type { Lang } from '../src/core/i18n';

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
  etaSeconds: 900,
  ...s,
});
const entry = (key: string, o: Partial<DepartedEntry> = {}): DepartedEntry => ({
  key,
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
const render = (arrivals: Arrival[], entries: DepartedEntry[], lang: Lang = 'zh-Hant') => {
  const departures: DepartureLog = { last: new Map(), departed: new Map(entries.map(e => [e.key, e])) };
  const r: ArrivalsResult = { provider: 'tpe', simulated: false, arrivals, sourceUpdatedAt: t0, fetchedAt: t0 };
  return renderCardsHtml(presentLocation({ result: r, locationId: 'L1', now: t0 + 1000, lang, departures }), lang);
};

describe('departed card markup', () => {
  it('renders a neutral departed card with the next-bus line, in both languages', () => {
    const zh = render([a({})], [entry('k')]);
    expect(zh).toContain('class="bus departed"');
    expect(zh).toContain('剛離站');
    expect(zh).toContain('下一班 14 分');
    expect(zh).toContain('推斷');
    expect(zh).not.toMatch(/soon|dueNow|秒/);
    const en = render([a({})], [entry('k')], 'en');
    expect(en).toContain('Just left');
    expect(en).toContain('Next in 14 min');
    expect(en).toContain('inferred');
    expect(en).not.toMatch(/soon|dueNow|second/);
  });
  it('next line for 進站中, 未發車 and 末班已過', () => {
    expect(render([a({ etaSeconds: 20 })], [entry('k')])).toContain('下一班進站中');
    expect(render([a({ status: 'not_departed', etaSeconds: null })], [entry('k')])).toContain('下一班未發車');
    expect(render([a({ status: 'last_bus_gone', etaSeconds: null })], [entry('k')], 'en')).toContain('Last bus gone');
    expect(render([a({ status: 'not_departed', etaSeconds: null })], [entry('k')], 'en')).toContain('Next not departed yet');
  });
  it('a last bus past its time says in its name how long ago it was due', () => {
    const late = a({ status: 'last_bus_gone', etaSeconds: null, inferred: true, scheduledAt: t0 - 15 * 60_000 });
    expect(render([late], [])).toContain('末班誤點或已過，表定 15 分前到站');
    const en = render([late], [], 'en');
    expect(en).toContain('Last bus late/gone, due 15 min ago by the timetable');
    expect(en).toContain('aria-hidden="true">Last bus late/gone</span>'); // the card itself has no room for it
  });
  it('strip order: due cards, then departed, then minute cards', () => {
    const html = render(
      [a({ key: 'm', routeName: '5', etaSeconds: 600 }), a({ key: 'k', routeName: '1' }), a({ key: 'd', routeName: '9', etaSeconds: 20 })],
      [entry('k')],
    );
    const due = html.indexOf('dueNow'),
      dep = html.indexOf('departed'),
      min = html.indexOf('9<small>');
    expect(due).toBeLessThan(dep);
    expect(dep).toBeLessThan(min);
  });
  it('an imminent next bus keeps its ETA card with a previous-bus note', () => {
    const html = render([a({ etaSeconds: 200 })], [entry('k', { nextImminent: true })]);
    expect(html).not.toContain('class="bus departed"');
    expect(html).toContain('前一班剛離站');
    expect(html).toContain('3<small>');
  });
  it('departed then status cards when there are no timed cards', () => {
    const html = render([a({ key: 's2', routeName: '2', status: 'not_departed', etaSeconds: null }), a({ key: 'k' })], [entry('k')]);
    expect(html.indexOf('departed')).toBeLessThan(html.indexOf('bus status'));
    expect(html).not.toContain('class="group none"');
  });
  it('the imminent-next accessible label reads naturally in English', () => {
    const html = render([a({ etaSeconds: 200 })], [entry('k', { nextImminent: true })], 'en');
    expect(html).toContain('3 min, previous bus just left');
    expect(html).not.toContain('，');
  });
});

describe('the strip order hook (features/stop/tiles)', () => {
  const view = () => {
    const r: ArrivalsResult = {
      provider: 'tpe',
      simulated: false,
      arrivals: [
        a({ routeId: 'r1', stopId: 's1', routeName: '1', etaSeconds: 600 }),
        a({ routeId: 'r2', stopId: 's2', routeName: '2', etaSeconds: 60 }),
        a({ routeId: 'r3', stopId: 's3', routeName: '3', status: 'not_departed', etaSeconds: null }),
      ],
      sourceUpdatedAt: t0,
      fetchedAt: t0,
    };
    return presentLocation({ result: r, locationId: 'L1', now: t0 + 1000, lang: 'en' });
  };
  const routes = (html: string) => [...html.matchAll(/data-route-id="([^"]+)"/g)].map(m => m[1]);

  it('shows the cards in the order the hook gives, from the strip’s own order', () => {
    const p = view();
    expect(routes(renderCardsHtml(p, 'en'))).toEqual(['r2', 'r1']);
    let given: string[] = [];
    const html = renderCardsHtml(p, 'en', undefined, rows => {
      given = rows.map(r => r.arrival.routeId);
      return [...rows].reverse();
    });
    expect(given).toEqual(['r2', 'r1']);
    expect(routes(html)).toEqual(['r1', 'r2']);
    expect(html).toContain('No estimate'); // the status row is still summed up
  });

  it('makes a status row the hook adds a card, and leaves it out of the 無預估 summary', () => {
    const p = view();
    const html = renderCardsHtml(p, 'en', undefined, rows => [...rows, ...p.statuses]);
    expect(routes(html)).toEqual(['r2', 'r1', 'r3']);
    expect(html).toContain('class="bus status"');
    expect(html).not.toContain('No estimate');
  });

  it('keeps the status rows the hook leaves out in the summary beside one it made a card', () => {
    const p = view();
    const extra = { ...p.statuses[0]!, arrival: { ...p.statuses[0]!.arrival, routeId: 'r4', routeName: '4', routeNameEn: '4' } };
    p.statusGroups = [{ ...p.statusGroups[0]!, rows: [...p.statusGroups[0]!.rows, extra] }];
    const html = renderCardsHtml(p, 'en', undefined, rows => [...rows, ...p.statuses]);
    expect(routes(html)).toEqual(['r2', 'r1', 'r3']);
    expect(html).toMatch(/No estimate<\/strong><span><em>[^<]*<\/em> 4<\/span>/);
  });

  it('one number at both directions of a pole: the summary names the end, and leaves out what a better row says', () => {
    const coach = (n: string, id: string, to: string, more: Partial<Arrival>) =>
      a({
        routeId: `hua:${id}`,
        stopId: `s${id}`,
        routeName: n,
        routeNameEn: n,
        destination: to,
        destinationEn: to,
        etaSeconds: null,
        ...more,
      });
    const r: ArrivalsResult = {
      provider: 'tpe',
      simulated: false,
      arrivals: [
        coach('1139', '1', 'Hualien', { status: 'eta', etaSeconds: 420 }),
        coach('1139', '2', 'Guangfu', { status: 'last_bus_gone' }),
        coach('1139', '3', 'Hualien', { status: 'last_bus_gone' }), // a branch to the card's own end
        coach('1128', '4', 'Hualien', { status: 'last_bus_gone' }),
        coach('1128', '5', 'Hualien', { status: 'no_data' }),
        coach('1132', '6', 'Hualien', { status: 'last_bus_gone' }),
        coach('1132', '7', 'Taroko', { status: 'no_data' }),
        coach('308', '8', 'Hualien', { status: 'last_bus_gone' }),
        coach('308', '9', 'Airport', { status: 'last_bus_gone' }),
      ],
      sourceUpdatedAt: t0,
      fetchedAt: t0,
    };
    const summary = (lang: 'en' | 'zh-Hant') =>
      renderCardsHtml(presentLocation({ result: r, locationId: 'L1', now: t0 + 1000, lang }), lang)
        .split('class="group none">')[1]!
        .replace(/<[^>]+>/g, '');
    expect(summary('en')).toBe('No estimateLast bus gone 308, 1128, 1132 (to Hualien), 1139 (to Guangfu) · No data 1132 (to Taroko)');
    expect(summary('zh-Hant')).toBe('無預估末班已過 308、1128、1132（往 Hualien）、1139（往 Guangfu） · 無資料 1132（往 Taroko）');
  });

  it('of two patterns to one end, a bus that may be coming hides neither behind "gone" nor behind "no data"; a stop left out always shows', () => {
    const row = (n: string, id: string, more: Partial<Arrival>) => a({ routeId: `tpe:${id}`, stopId: `s${id}`, routeName: n, ...more });
    const gone = { status: 'last_bus_gone', etaSeconds: null } as const;
    const arrivals = [
      row('1', '1', { etaSeconds: 600 }),
      row('1', '2', { status: 'skipped', etaSeconds: null }),
      row('307', '3', gone),
      row('307', '4', { etaSeconds: 1, sourceUpdatedAt: t0 - 100_000 }), // its estimate has run out
      row('5', '5', gone),
      row('5', '6', { etaSeconds: 600, sourceUpdatedAt: t0 - 3_600_000 }),
      row('6', '7', { ...gone, destination: '' }),
      row('6', '8', { status: 'no_data', etaSeconds: null, destination: '' }),
    ];
    const r: ArrivalsResult = { provider: 'tpe', simulated: false, arrivals, sourceUpdatedAt: t0, fetchedAt: t0 };
    const html = renderCardsHtml(presentLocation({ result: r, locationId: 'L1', now: t0 + 1000, lang: 'en' }), 'en');
    const text = html.split('class="group none">')[1]!.replace(/<[^>]+>/g, '');
    expect(text).toBe('No estimateSkipped (traffic control) 1 · Last bus gone 6 · No data 6 · Updating 307 · Data too old 5');
  });
});
