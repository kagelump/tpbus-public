// @vitest-environment happy-dom
// The bell's reply (core/bell-reply, features/journey/bell-reply): one reason code per refused tap, one line in the rider's words for
// each, and the reply placed under the tapped stop with the bell dimmed and pointing at it (features/journey/reminder-ui).
import { describe, expect, it, vi } from 'vitest';
import { bellReply, bellReplyRetries, bellReplyText, type BellReply } from '../src/core/bell-reply';
import type { JourneyProblem, JourneyState } from '../src/core/journey-controller';
import { idleJourney, stopKey } from '../src/core/journey-controller';
import type { RideRouteSnapshot } from '../src/core/ride-reminder';
import type { RideServiceVerdict } from '../src/core/ride-service-order';
import { buildRouteDetail, type RouteDetail } from '../src/core/route-detail';
import { store } from '../src/core/store';
import type { StaticIndex, StopLocation } from '../src/core/types';
import { replyMarkup } from '../src/features/journey/bell-reply';
import { RideReminderUi } from '../src/features/journey/reminder-ui';
import type { JourneyRuntime } from '../src/services/journey';

const proximity = { mode: 'proximity' } as RideRouteSnapshot;
const verdict = (sharedThrough: number) => ({ sharedThrough }) as RideServiceVerdict;

describe('bellReply', () => {
  it('tells the GPS-only cases apart by what stopped stop-by-stop tracking', () => {
    // A route with several services whose official stop orders could not be checked (route 307 at a stop near its start in QA).
    expect(bellReply({ occurrence: 7, draft: proximity, plan: { verdict: { reason: 'service-unavailable' } } })).toBe(
      'stop-order-unchecked',
    );
    expect(bellReply({ occurrence: 7, draft: proximity, plan: { verdict: { reason: 'service-mismatch' } } })).toBe('stop-order-unchecked');
    expect(bellReply({ occurrence: 7, draft: proximity, plan: { verdict: verdict(5) } })).toBe('services-split');
    expect(bellReply({ occurrence: 7, draft: proximity, plan: { verdict: verdict(20) } })).toBe('no-stop-data');
    expect(bellReply({ occurrence: 7, draft: proximity })).toBe('no-stop-data');
    const branched = { variants: ['a', 'b'] } as RouteDetail;
    expect(bellReply({ occurrence: 7, draft: proximity, plan: { detail: branched } })).toBe('stop-order-unchecked');
  });

  it('passes other reasons through, folding the missing-data ones into one', () => {
    expect(bellReply({ occurrence: 3, reason: 'destination-passed' })).toBe('destination-passed');
    expect(bellReply({ occurrence: 3, reason: 'permission-notification' })).toBe('permission-notification');
    for (const reason of ['missing-stops', 'unsupported-geometry', 'stop-alignment', 'unsupported-snapshot'] as const)
      expect(bellReply({ occurrence: 3, reason })).toBe('no-stop-data');
  });

  it('has one line per reason in both languages, never the old contradicting one', () => {
    const lines: [BellReply, string, string][] = [
      ['no-stop-data', '這條路線沒有逐站資料，可改用 GPS 提醒', 'This route has no stop-by-stop data. Use a GPS alert instead.'],
      ['destination-passed', '這站已經過了', 'Your bus has already passed this stop.'],
      [
        'stop-order-unchecked',
        '目前無法確認這條路線各班次的停靠順序，可改用 GPS 提醒',
        'We couldn’t check the stop order of this route’s services right now. Use a GPS alert instead.',
      ],
      [
        'services-split',
        '這條路線的班次在這站之前分開行駛，無法逐站追蹤，可改用 GPS 提醒',
        'This route’s services split before this stop, so it can’t be tracked stop by stop. Use a GPS alert instead.',
      ],
      ['no-location', '這站沒有位置資料，無法設定到站提醒', 'This stop has no location data, so an alert can’t be set here.'],
    ];
    for (const [reply, zh, en] of lines) {
      expect(bellReplyText(reply, 'zh-Hant')).toBe(zh);
      expect(bellReplyText(reply, 'en')).toBe(en);
    }
  });

  it('offers Retry only when the evidence failed for want of a connection', () => {
    expect(bellReplyRetries('stop-order-unchecked', { reason: 'service-unavailable' })).toBe(true);
    expect(bellReplyRetries('stop-order-unchecked', { reason: 'service-mismatch' })).toBe(false);
    expect(bellReplyRetries('service-unavailable', undefined)).toBe(true);
    expect(bellReplyRetries('no-stop-data', undefined)).toBe(false);
  });
});

describe('replyMarkup', () => {
  const problem = (p: Partial<JourneyProblem>): JourneyProblem => ({ key: 'k', occurrence: 2, ...p });

  it('makes Use a GPS alert a button in the reply, with Retry when the check may pass later', () => {
    const html = replyMarkup(problem({ draft: proximity, plan: { verdict: { reason: 'service-unavailable' } } as never }), 'en');
    const box = document.createElement('div');
    box.innerHTML = html;
    expect(box.querySelector('#rr-why-2')?.textContent).toBe(bellReplyText('stop-order-unchecked', 'en'));
    expect([...box.querySelectorAll('button')].map(b => [b.dataset.rideAction, b.textContent])).toEqual([
      ['confirm', 'Use a GPS alert'],
      ['retry', 'Retry'],
    ]);
  });

  it('says a stop with no location can never have an alert, whatever the plan said', () => {
    const box = document.createElement('div');
    box.innerHTML = replyMarkup(problem({ reason: 'invalid-destination' }), 'zh-Hant', true);
    expect(box.querySelector('#rr-why-2')?.textContent).toBe('這站沒有位置資料，無法設定到站提醒');
    expect(box.querySelectorAll('button')).toHaveLength(0);
  });
});

// ---- the reply in the route list
const loc = (id: string, lat: number): StopLocation => ({ id, name: id, address: '', lat, lon: 121.5, bearing: 'N' });
const LOCS = [loc('tpe:L1', 25.0), loc('tpe:L2', 25.01), loc('tpe:L3', 25.02), loc('tpe:L4', 25.03)];
function index(withLocation = true): StaticIndex {
  const sequence = LOCS.map((l, seq) => ({
    routeId: 'tpe:R1',
    stopId: `tpe:S${seq}`,
    direction: 0,
    seq,
    locationId: !withLocation && seq === 3 ? null : l.id,
    name: `Stop ${seq}`,
  }));
  return {
    builtAt: 1,
    locations: Object.fromEntries(LOCS.map(l => [l.id, l])),
    routes: { 'tpe:R1': { id: 'tpe:R1', name: '1', departure: 'A', destination: 'B' } },
    sequences: { 'tpe:R1:0': sequence },
    visitsByLocation: {},
  } as unknown as StaticIndex;
}

function mount(state: Partial<JourneyState>, withLocation = true, selected = 2) {
  const detail = buildRouteDetail(index(withLocation), 'tpe:R1', 'en')!;
  document.body.innerHTML = `<div id="bar"></div><section id="scope"><div class="rd-panel" data-route-id="tpe:R1" data-direction="0"><div class="rd-stops"><ol class="rd-stop-list">${detail.directions[0].stops
    .map(
      s =>
        `<li class="rd-li" data-occurrence="${s.occurrence}"><button class="rd-stop" data-occurrence="${s.occurrence}"><span class="sr-only">${s.name}</span><span class="rd-name">${s.name}</span></button>${
          s.occurrence === selected
            ? '<div class="rd-expand"><div class="rd-expand-actions"><button class="rd-open">Open</button></div></div>'
            : ''
        }</li>`,
    )
    .join('')}</ol></div></div></section><div id="after-list"></div>`;
  const journeyState = store<JourneyState>({ ...idleJourney(0), view: { routeId: 'tpe:R1', direction: 0, lang: 'en' }, ...state });
  const runtime = {
    state: journeyState,
    session: { ready: true, expireUndo() {}, undo: undefined, holdPlate() {} },
    view: () => journeyState.set({ ...journeyState.get() }),
    prefetch: () => Promise.resolve(),
    destination: () => undefined,
    language: () => {},
  } as unknown as JourneyRuntime;
  const ui = new RideReminderUi(runtime, { bar: document.getElementById('bar')!, language: () => 'en', layout: () => {} });
  const scope = document.getElementById('scope')!;
  ui.route({ scope, detail, direction: 0, selected, expanded: true });
  return { scope, row: (occurrence: number) => scope.querySelector<HTMLElement>(`.rd-li[data-occurrence="${occurrence}"]`)! };
}
/** The reply module is loaded once a bell shows; the list repaints when it is in. */
const settle = (selector: string) => vi.waitFor(() => expect(document.querySelector(selector)).not.toBeNull());

describe('the reply under the tapped stop', () => {
  it('sits in the tapped row, is scrolled into view, and the bell stays off, dimmed and described by it', async () => {
    const reveal = vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(() => {});
    const key = stopKey({ routeId: 'tpe:R1', direction: 0, lang: 'en' }, 2);
    const { row, scope } = mount({
      problem: { key, occurrence: 2, draft: proximity, plan: { verdict: { reason: 'service-unavailable' } } as never },
    });
    await settle('#rr-why-2');
    const why = row(2).querySelector<HTMLElement>('.rd-expand-actions > .rr-inline #rr-why-2')!;
    expect(why.textContent).toBe(bellReplyText('stop-order-unchecked', 'en'));
    expect(scope.querySelectorAll('.rr-problem')).toHaveLength(1);
    const bell = row(2).querySelector<HTMLElement>('.rr-bell')!;
    expect(bell.getAttribute('aria-pressed')).toBe('false');
    expect(bell.classList.contains('rr-off')).toBe(true);
    expect(bell.getAttribute('aria-describedby')).toBe('rr-why-2');
    expect(row(2).querySelector('[data-ride-action="confirm"]')?.textContent).toBe('Use a GPS alert');
    expect(reveal.mock.contexts.some(el => el === why.closest('.rr-inline'))).toBe(true);
    // The rows below the tapped one carry nothing.
    expect(row(3).querySelector('.rr-inline')).toBeNull();
    reveal.mockRestore();
  });

  it('dims a bell that can never work before any tap, with the reason under the stop in place of the caption', async () => {
    const { row } = mount({}, false, 3);
    await settle('#rr-why-3');
    const bell = row(3).querySelector<HTMLElement>('.rr-bell')!;
    expect(bell.classList.contains('rr-off')).toBe(true);
    expect(bell.getAttribute('aria-pressed')).toBe('false');
    expect(bell.getAttribute('aria-describedby')).toBe('rr-why-3');
    expect(row(3).querySelector('#rr-why-3')?.textContent).toBe(bellReplyText('no-location', 'en'));
    expect(row(3).querySelector('.rr-caption')).toBeNull();
  });

  it('leaves a bell that can work as it was', async () => {
    const { row } = mount({});
    await settle('.rr-caption');
    await new Promise(resolve => setTimeout(resolve, 20)); // the reply module is in by now
    const bell = row(2).querySelector<HTMLElement>('.rr-bell')!;
    expect(bell.classList.contains('rr-off')).toBe(false);
    expect(bell.hasAttribute('aria-describedby')).toBe(false);
    expect(row(2).querySelector('.rr-caption')).not.toBeNull();
  });
});
