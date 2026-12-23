// @vitest-environment happy-dom
// The bell's reply (core/bell-reply, features/journey/bell-reply): one reason code per refused tap, one line in the rider's words for
// each, and the reply placed under the tapped stop with the bell dimmed and pointing at it (features/journey/reminder-ui).
import { describe, expect, it, vi } from 'vitest';
import { bellReply, bellReplyRetries, bellReplyText, type BellReply } from '../src/core/bell-reply';
import type { JourneyProblem } from '../src/core/journey-controller';
import { stopKey } from '../src/core/journey-controller';
import type { RideRouteSnapshot } from '../src/core/ride-reminder';
import type { RideServiceVerdict } from '../src/core/ride-service-order';
import type { RouteDetail } from '../src/core/route-detail';
import { replyMarkup } from '../src/features/journey/bell-reply';
import { mount, settle } from './support/bell-reply-route';

const proximity = { mode: 'proximity' } as RideRouteSnapshot;
const verdict = (sharedThrough: number) => ({ sharedThrough }) as RideServiceVerdict;

describe('bellReply', () => {
  it('tells the GPS-only cases apart by what stopped stop-by-stop tracking', () => {
    // A route with several services whose official stop orders could not be fetched (route 307 at a stop near its start in QA).
    expect(bellReply({ occurrence: 7, draft: proximity, plan: { verdict: { reason: 'service-unavailable' } } })).toBe(
      'stop-order-unchecked',
    );
    // The orders came but do not confirm the stops shown: that lasts, so it is not "right now".
    expect(bellReply({ occurrence: 7, draft: proximity, plan: { verdict: { reason: 'service-mismatch' } } })).toBe(
      'stop-order-unconfirmed',
    );
    expect(bellReply({ occurrence: 7, draft: proximity, plan: { verdict: { reason: 'service-incomplete' } } })).toBe(
      'stop-order-unconfirmed',
    );
    expect(bellReply({ occurrence: 7, draft: proximity, plan: { verdict: verdict(5) } })).toBe('services-split');
    expect(bellReply({ occurrence: 7, draft: proximity, plan: { verdict: verdict(20) } })).toBe('no-stop-data');
    expect(bellReply({ occurrence: 7, draft: proximity })).toBe('no-stop-data');
    // Several services and no check made (a simulated bridge): unconfirmed, with no Retry.
    const branched = { variants: ['a', 'b'], directions: [{ duplicateSeq: false }] } as unknown as RouteDetail;
    expect(bellReply({ occurrence: 7, draft: proximity, plan: { detail: branched, direction: 0 } })).toBe('stop-order-unconfirmed');
    // A direction that repeats a sequence number is never checked: its stop order is what is broken.
    const repeated = { variants: ['a', 'b'], directions: [{ duplicateSeq: true }] } as unknown as RouteDetail;
    expect(bellReply({ occurrence: 7, draft: proximity, plan: { detail: repeated, direction: 0 } })).toBe('no-stop-data');
  });

  it('passes other reasons through, folding the missing-data ones into one', () => {
    expect(bellReply({ occurrence: 3, reason: 'destination-passed' })).toBe('destination-passed');
    expect(bellReply({ occurrence: 3, reason: 'permission-notification' })).toBe('permission-notification');
    for (const reason of ['missing-stops', 'unsupported-geometry', 'stop-alignment', 'unsupported-snapshot'] as const)
      expect(bellReply({ occurrence: 3, reason })).toBe('no-stop-data');
  });

  it('has one line per reason in both languages, offering GPS only when a GPS alert is offered', () => {
    const lines: [BellReply, boolean, string, string][] = [
      [
        'no-stop-data',
        true,
        '這條路線的路線資料不完整，無法逐站追蹤，可改用 GPS 提醒。',
        'This route’s map data is incomplete, so we can’t follow the bus stop by stop. Use a GPS alert instead.',
      ],
      [
        'no-stop-data',
        false,
        '這條路線的路線資料不完整，無法逐站追蹤。',
        'This route’s map data is incomplete, so we can’t follow the bus stop by stop.',
      ],
      [
        'stop-order-unchecked',
        true,
        '目前無法確認這條路線每班車的停靠順序，可改用 GPS 提醒。',
        'We couldn’t confirm the stop order for every bus on this route just now. Use a GPS alert instead.',
      ],
      [
        'stop-order-unconfirmed',
        true,
        '官方資料無法確認這條路線各班車的停靠順序，可改用 GPS 提醒。',
        'Official data doesn’t confirm the stop order of this route’s buses. Use a GPS alert instead.',
      ],
      [
        'stop-order-unconfirmed',
        false,
        '官方資料無法確認這條路線各班車的停靠順序。',
        'Official data doesn’t confirm the stop order of this route’s buses.',
      ],
      [
        'services-split',
        true,
        '這條路線的車在這站之前會走不同的路，無法逐站追蹤，可改用 GPS 提醒。',
        'Buses on this route go different ways before this stop, so we can’t follow yours stop by stop. Use a GPS alert instead.',
      ],
      [
        'services-split',
        false,
        '這條路線的車在這站之前會走不同的路，無法逐站追蹤。',
        'Buses on this route go different ways before this stop, so we can’t follow yours stop by stop.',
      ],
      ['destination-passed', false, '這站已經過了。', 'Your bus has already passed this stop.'],
      ['no-location', false, '這站沒有位置資料，無法設定到站通知。', 'This stop has no location data, so an alert can’t be set here.'],
      [
        'invalid-destination',
        false,
        '這站無法設定到站通知，請選擇前方的站點。',
        'An alert can’t be set for this stop. Choose a stop ahead.',
      ],
    ];
    for (const [reply, gps, zh, en] of lines) {
      expect(bellReplyText(reply, 'zh-Hant', gps)).toBe(zh);
      expect(bellReplyText(reply, 'en', gps)).toBe(en);
    }
  });

  it('ends every Chinese line with a full stop', () => {
    const replies: BellReply[] = ['stop-order-unchecked', 'stop-order-unconfirmed', 'services-split', 'no-stop-data', 'no-location'];
    for (const reply of [...replies, 'invalid-destination', 'destination-passed', 'service-unavailable', undefined] as BellReply[])
      for (const gps of [false, true]) expect(bellReplyText(reply, 'zh-Hant', gps)).toMatch(/。$/);
  });

  it('offers Retry only when the evidence failed for want of a connection', () => {
    expect(bellReplyRetries('stop-order-unchecked')).toBe(true);
    expect(bellReplyRetries('stop-order-unconfirmed')).toBe(false);
    expect(bellReplyRetries('service-unavailable')).toBe(true);
    expect(bellReplyRetries('service-mismatch')).toBe(false);
    expect(bellReplyRetries('no-stop-data')).toBe(false);
  });
});

describe('replyMarkup', () => {
  const problem = (p: Partial<JourneyProblem>): JourneyProblem => ({ key: 'k', occurrence: 2, ...p });

  it('makes Use a GPS alert a button in the reply, with Retry when the check may pass later', () => {
    const html = replyMarkup(problem({ draft: proximity, plan: { verdict: { reason: 'service-unavailable' } } as never }), 'en');
    const box = document.createElement('div');
    box.innerHTML = html;
    expect(box.querySelector('#rr-why-2')?.textContent).toBe(bellReplyText('stop-order-unchecked', 'en', true));
    expect([...box.querySelectorAll('button')].map(b => [b.dataset.rideAction, b.textContent])).toEqual([
      ['confirm', 'Use a GPS alert'],
      ['retry', 'Retry'],
    ]);
  });

  it('gives a lasting reason no Retry, and Retry the secondary look', () => {
    const box = document.createElement('div');
    box.innerHTML = replyMarkup(problem({ draft: proximity, plan: { verdict: { reason: 'service-incomplete' } } as never }), 'en');
    expect(box.querySelector('.rr-why')?.textContent).toBe(bellReplyText('stop-order-unconfirmed', 'en', true));
    expect([...box.querySelectorAll('button')].map(b => b.dataset.rideAction)).toEqual(['confirm']);
  });

  it('does not offer a GPS alert in words when there is no GPS button', () => {
    // The native binary has no location alert (or its start failed): the reason reaches the rider without a draft.
    const box = document.createElement('div');
    box.innerHTML = replyMarkup(problem({ reason: 'unsupported-geometry' }), 'en');
    expect(box.querySelector('#rr-why-2')?.textContent).toBe(
      'This route’s map data is incomplete, so we can’t follow the bus stop by stop.',
    );
    expect(box.textContent).not.toContain('GPS');
    expect(box.querySelectorAll('button')).toHaveLength(0);
    box.innerHTML = replyMarkup(problem({ reason: 'missing-stops' }), 'zh-Hant');
    expect(box.textContent).not.toContain('GPS');
  });

  it('says a stop with no location can never have an alert, whatever the plan said', () => {
    const box = document.createElement('div');
    box.innerHTML = replyMarkup(problem({ reason: 'invalid-destination' }), 'zh-Hant', true);
    expect(box.querySelector('#rr-why-2')?.textContent).toBe('這站沒有位置資料，無法設定到站通知。');
    expect(box.querySelectorAll('button')).toHaveLength(0);
  });
});

describe('the reply under the tapped stop', () => {
  it('sits in the tapped row, is scrolled into view, and the bell stays off, dimmed and described by it', async () => {
    const reveal = vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(() => {});
    const key = stopKey({ routeId: 'tpe:R1', direction: 0, lang: 'en' }, 2);
    const scrollList = vi.fn((move: () => void) => move());
    const announce = vi.fn();
    const { row, scope } = mount(
      { problem: { key, occurrence: 2, draft: proximity, plan: { verdict: { reason: 'service-unavailable' } } as never } },
      true,
      2,
      { scrollList, announce },
    );
    await settle('#rr-why-2');
    const why = row(2).querySelector<HTMLElement>('.rd-expand-actions > .rr-inline #rr-why-2')!;
    expect(why.textContent).toBe(bellReplyText('stop-order-unchecked', 'en', true));
    expect(scope.querySelectorAll('.rr-problem')).toHaveLength(1);
    const bell = row(2).querySelector<HTMLElement>('.rr-bell')!;
    expect(bell.getAttribute('aria-pressed')).toBe('false');
    expect(bell.classList.contains('rr-off')).toBe(true);
    expect(bell.getAttribute('aria-describedby')).toBe('rr-why-2');
    expect(row(2).querySelector('[data-ride-action="confirm"]')?.textContent).toBe('Use a GPS alert');
    expect(reveal.mock.contexts.some(el => el === why.closest('.rr-inline'))).toBe(true);
    // The reveal is the app's own scroll (the route list's programmatic path), and the reply is said once painted.
    expect(scrollList).toHaveBeenCalled();
    await vi.waitFor(() => expect(announce).toHaveBeenLastCalledWith(bellReplyText('stop-order-unchecked', 'en', true)));
    expect(why.hasAttribute('role')).toBe(false);
    // The rows below the tapped one carry nothing.
    expect(row(3).querySelector('.rr-inline')).toBeNull();
    reveal.mockRestore();
  });

  it('says a reply once: a repaint keeps quiet, a new tap with the same answer speaks again', async () => {
    const key = stopKey({ routeId: 'tpe:R1', direction: 0, lang: 'en' }, 2);
    const scrollList = vi.fn((move: () => void) => move());
    const announce = vi.fn();
    const problem = { key, occurrence: 2, draft: proximity, plan: { verdict: { reason: 'service-unavailable' } } as never };
    const { journeyState } = mount({ problem }, true, 2, { scrollList, announce });
    await settle('#rr-why-2');
    const said = bellReplyText('stop-order-unchecked', 'en', true);
    await vi.waitFor(() => expect(announce).toHaveBeenLastCalledWith(said));
    const spoken = () => announce.mock.calls.filter(c => c[0] === said).length;
    const once = spoken();
    journeyState.set({ ...journeyState.get() });
    await new Promise(r => setTimeout(r, 120));
    expect(spoken()).toBe(once);
    journeyState.set({ ...journeyState.get(), problem: { ...problem } });
    await vi.waitFor(() => expect(spoken()).toBe(once + 1));
  });

  it('keeps still when a service is picked in the reply, and brings it in again when the bell is tapped again', async () => {
    const key = stopKey({ routeId: 'tpe:R1', direction: 0, lang: 'en' }, 2);
    const scrollList = vi.fn((move: () => void) => move());
    const base = { key, occurrence: 2, draft: proximity, plan: { verdict: { reason: 'service-unavailable' } } as never };
    const problem = { ...base, selection: { choices: [], skipped: [], untracked: [] } as never };
    const { journeyState } = mount({ problem }, true, 2, { scrollList });
    await settle('.rr-inline .rr-problem');
    await vi.waitFor(() => expect(scrollList).toHaveBeenCalledTimes(1));
    journeyState.set({
      ...journeyState.get(),
      problem: { ...problem, selection: { ...(problem.selection as object), chosen: 'p1' } as never },
    });
    await new Promise(r => setTimeout(r, 120));
    expect(scrollList).toHaveBeenCalledTimes(1);
    journeyState.set({ ...journeyState.get(), problem: { ...problem } });
    await vi.waitFor(() => expect(scrollList).toHaveBeenCalledTimes(2));
  });

  it('dims a bell that can never work before any tap, with the reason under the stop in place of the caption', async () => {
    const { row } = mount({}, false, 3);
    await settle('#rr-why-3');
    const bell = row(3).querySelector<HTMLElement>('.rr-bell')!;
    expect(bell.classList.contains('rr-off')).toBe(true);
    expect(bell.getAttribute('aria-pressed')).toBe('false');
    expect(bell.getAttribute('aria-describedby')).toBe('rr-why-3');
    expect(bell.getAttribute('aria-disabled')).toBe('true');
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

  it('offers no bell at the first stop, points the bus only drives past before it aside', async () => {
    const names = ['Virtual Stop', '國道3號50Km(虛擬站不停靠)', 'First', 'Second'];
    expect(mount({}, true, 2, {}, names).row(2).querySelector('.rr-bell')).toBeNull();
    expect(mount({}, true, 3, {}, names).row(3).querySelector('.rr-bell')).not.toBeNull();
    expect(mount({}, true, 2).row(2).querySelector('.rr-bell')).not.toBeNull();
  });

  it('points the bell at no line while Retry checks again', async () => {
    const key = stopKey({ routeId: 'tpe:R1', direction: 0, lang: 'en' }, 3);
    const { row } = mount({ problem: { key, occurrence: 3, checking: true } }, false, 3);
    await settle('.rr-problem[role="status"]');
    const bell = row(3).querySelector<HTMLElement>('.rr-bell')!;
    expect(bell.hasAttribute('aria-describedby')).toBe(false);
    expect(bell.classList.contains('rr-off')).toBe(false);
  });
});

describe('a refusal fixed in Settings', () => {
  const key = stopKey({ routeId: 'tpe:R1', direction: 0, lang: 'en' }, 2);

  it('leads with what failed and names the switches each platform refuses on', () => {
    for (const reply of ['permission-location', 'permission-precise', 'location-disabled', 'permission-notification'] as BellReply[])
      for (const platform of ['ios', 'android', 'web']) {
        expect(bellReplyText(reply, 'en', false, platform)).toMatch(
          /^The alert isn’t on: [A-Z].*If the alert is still off when you come back, tap the bell again\.$/,
        );
        expect(bellReplyText(reply, 'zh-Hant', false, platform)).toMatch(/^未開啟到站通知：.*。回來後若鈴鐺仍未開啟，再點一次。$/);
      }
    // iOS refuses with notifications allowed when every alert style is off; Android when one of the ride's channels is off.
    expect(bellReplyText('permission-notification', 'en', false, 'ios')).toContain('Allow Notifications and at least one of Lock Screen');
    expect(bellReplyText('permission-notification', 'zh-Hant', false, 'ios')).toContain('「允許通知」');
    expect(bellReplyText('permission-notification', 'en', false, 'android')).toContain('the Stop alerts and Ride tracking categories');
    expect(bellReplyText('permission-notification', 'zh-Hant', false, 'android')).toContain('「到站通知」和「乘車追蹤」這兩個通知類別');
  });

  it('shows the platform line with Open Settings', () => {
    const box = document.createElement('div');
    box.innerHTML = replyMarkup({ key, occurrence: 2, reason: 'permission-notification' }, 'en', false, 'ios');
    expect(box.querySelector('.rr-why')?.textContent).toBe(bellReplyText('permission-notification', 'en', false, 'ios'));
    expect(box.querySelector('.rr-why.rr-steps > b')?.textContent).toBe('The alert isn’t on: ');
    expect(box.querySelector('[data-ride-action="settings"]')?.textContent).toBe('Open Settings');
  });

  it('flashes the reason line on every refused tap, the same words included', async () => {
    const problem: JourneyProblem = { key, occurrence: 2, reason: 'permission-notification' };
    const { journeyState, row } = mount({ problem }, true, 2, { scrollList: move => move() });
    await settle('#rr-why-2');
    const why = row(2).querySelector<HTMLElement>('#rr-why-2')!;
    expect(why.classList.contains('rr-said')).toBe(true);
    why.classList.remove('rr-said');
    journeyState.set({ ...journeyState.get() }); // a repaint is not a tap
    await new Promise(r => setTimeout(r, 50));
    expect(why.classList.contains('rr-said')).toBe(false);
    journeyState.set({ ...journeyState.get(), problem: { ...problem } }); // the same refusal again
    await vi.waitFor(() => expect(row(2).querySelector('#rr-why-2')?.classList.contains('rr-said')).toBe(true));
  });

  it('taps the bell again on return from Open Settings, only after the app went away and only for the reply still showing', async () => {
    const problem: JourneyProblem = { key, occurrence: 2, reason: 'permission-notification' };
    const { ui, runtime, journeyState, row } = mount({ problem }, true, 2, { scrollList: move => move() });
    const bell = vi.fn(() => Promise.resolve());
    const openSettings = vi.fn();
    Object.assign(runtime, { bell, openSettings });
    Object.assign(runtime.session, { connect: () => Promise.resolve(true), reconcile: () => Promise.resolve(), pageHidden() {} });
    await ui.connect();
    await settle('#rr-why-2');
    const visibility = async (hidden: boolean) => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
      document.dispatchEvent(new Event('visibilitychange'));
      await new Promise(r => setTimeout(r, 0));
    };
    // Coming back without Open Settings taps nothing.
    await visibility(true);
    await visibility(false);
    expect(bell).not.toHaveBeenCalled();
    row(2).querySelector<HTMLElement>('[data-ride-action="settings"]')!.click();
    expect(openSettings).toHaveBeenCalledWith('permission-notification');
    // A visible event before the app went away (iOS may send one as Settings opens) is not the return.
    await visibility(false);
    expect(bell).not.toHaveBeenCalled();
    await visibility(true);
    await visibility(false);
    expect(bell).toHaveBeenCalledTimes(1);
    expect(bell).toHaveBeenCalledWith(2);
    // Once only.
    await visibility(true);
    await visibility(false);
    expect(bell).toHaveBeenCalledTimes(1);
    // The rider moved on (another stop's reply) while in Settings: nothing is tapped for them.
    row(2).querySelector<HTMLElement>('[data-ride-action="settings"]')!.click();
    await visibility(true);
    journeyState.set({ ...journeyState.get(), problem: null });
    await visibility(false);
    expect(bell).toHaveBeenCalledTimes(1);
  });

  describe('back from Open Settings', () => {
    /** The refusal, Open Settings, and back in the app: the session's re-read and the start are the test's to finish. */
    async function returned() {
      const problem: JourneyProblem = { key, occurrence: 2, reason: 'permission-notification' };
      const announce = vi.fn();
      const { ui, runtime, journeyState, row } = mount({ problem }, true, 2, { scrollList: move => move(), announce });
      let on = false;
      /** The session's status is in, after the start answered: the order the phones have. */
      const statusIn = async () => {
        on = true;
        journeyState.set({ ...journeyState.get() });
        await new Promise(r => setTimeout(r, 60));
      };
      let reread = () => {};
      let started = (_: JourneyProblem | null) => {};
      const bell = vi.fn(
        () =>
          new Promise<void>(resolve => {
            started = refusal => {
              journeyState.set({ ...journeyState.get(), problem: refusal, starting: undefined });
              resolve();
            };
          }),
      );
      Object.assign(runtime, { bell, openSettings() {}, destination: () => (on ? 2 : undefined) });
      const reconcile = vi.fn(() => Promise.resolve());
      Object.assign(runtime.session, { connect: () => Promise.resolve(true), reconcile, pageHidden() {} });
      await ui.connect();
      await settle('#rr-why-2');
      reconcile.mockImplementation(() => new Promise<void>(resolve => (reread = resolve)));
      const settings = row(2).querySelector<HTMLElement>('[data-ride-action="settings"]')!;
      settings.focus();
      settings.click();
      for (const hidden of [true, false]) {
        Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
        document.dispatchEvent(new Event('visibilitychange'));
      }
      const button = () => row(2).querySelector<HTMLElement>('.rr-bell')!;
      const start = async (refusal: JourneyProblem | null) => {
        reread();
        await vi.waitFor(() => expect(bell).toHaveBeenCalled());
        started(refusal);
        await new Promise(r => setTimeout(r, 60));
        if (refusal) return;
        expect(row(2).querySelector('.rr-why')?.textContent).toBe('Turning the alert on…');
        await statusIn();
      };
      return {
        row,
        bell,
        button,
        announce,
        start,
        journeyState,
        reread: () => reread(),
        line: () => row(2).querySelector('.rr-why')?.textContent,
      };
    }

    it('drops the refusal at once, and a tap while the alert is being turned on does nothing', async () => {
      const { row, bell, button, line } = await returned();
      expect(bell).not.toHaveBeenCalled(); // the session is still being read
      expect(line()).toBe('Turning the alert on…');
      expect(row(2).querySelector('[data-ride-action="settings"]')).toBeNull();
      expect(button().getAttribute('aria-busy')).toBe('true');
      expect(button().classList.contains('rr-off')).toBe(false);
      expect(document.activeElement).toBe(button());
      button().click();
      expect(bell).not.toHaveBeenCalled();
    });

    it('says the alert is on; the tap the refusal asked for is answered, and the next one turns it off', async () => {
      const { bell, button, announce, start, line } = await returned();
      await start(null);
      expect(line()).toBe('The alert is on.');
      expect(announce).toHaveBeenLastCalledWith('The alert is on.');
      expect(button().getAttribute('aria-pressed')).toBe('true');
      button().click();
      expect(bell).toHaveBeenCalledTimes(1);
      expect(line()).toBe('The alert is already on. To turn it off, tap the bell again.');
      button().click();
      expect(bell).toHaveBeenCalledTimes(2);
    });

    it('starts nothing, and lets go at once, when the rider moved on during the re-read', async () => {
      const { row, bell, button, journeyState, reread } = await returned();
      journeyState.set({ ...journeyState.get(), problem: null });
      reread();
      await vi.waitFor(() => expect(button().getAttribute('aria-busy')).toBeNull());
      expect(bell).not.toHaveBeenCalled();
      expect(row(2).querySelector('.rr-why')).toBeNull();
    });

    it('gives the bell back when nothing answers', async () => {
      vi.useFakeTimers();
      try {
        const { row, button, line } = await returned();
        expect(line()).toBe('Turning the alert on…');
        vi.advanceTimersByTime(15_000);
        expect(line()).toMatch(/^The alert isn’t on: /);
        expect(button().getAttribute('aria-busy')).toBeNull();
        expect(row(2).querySelector('[data-ride-action="settings"]')).not.toBeNull();
      } finally {
        vi.useRealTimers();
      }
    });

    it('takes a later tap as off', async () => {
      const { bell, button, start } = await returned();
      await start(null);
      const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 10_001);
      button().click();
      now.mockRestore();
      expect(bell).toHaveBeenCalledTimes(2);
    });

    it('shows the refusal again when the permission is still off', async () => {
      const { row, bell, button, start, line } = await returned();
      await start({ key, occurrence: 2, reason: 'permission-notification' });
      expect(line()).toMatch(/^The alert isn’t on: /);
      expect(row(2).querySelector('[data-ride-action="settings"]')).not.toBeNull();
      expect(button().classList.contains('rr-off')).toBe(true);
      button().click();
      expect(bell).toHaveBeenCalledTimes(2);
    });
  });
});
