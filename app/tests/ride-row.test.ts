// @vitest-environment happy-dom
// The get-off stop's row and the alert's bar while an alert set from the route page is on: the row tells the rider's own ride from the
// next bus's times (features/journey/bell-reply `rideRow`), and the bar says when and how the alert comes just after it goes on.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { JourneyReminder } from '../src/core/journey-controller';
import type { RideStatus } from '../src/core/ride-reminder';
import { rideRow } from '../src/features/journey/bell-reply';
import { patchRouteSheet } from '../src/ui/route-detail';
import { mount } from './support/bell-reply-route';

const sheet = (eta: string, next = '4 站 · 1.9 km · 5 分') =>
  `<ol><li class="rd-li sel"><button class="rd-stop"><span class="sr-only">第 9 站，某站，已選取，${eta}，下一班公車：${next}</span><span class="rd-main"><span class="rd-name">某站</span><span class="rd-next-bus"><span class="rd-nb">${next}</span></span></span><span class="rd-trail"><span class="rd-eta minutes major">${eta}<i class="tier"></i></span></span></button></li></ol>`;

describe('rideRow', () => {
  const scope = () => {
    const el = document.createElement('section');
    el.innerHTML = sheet('5 分');
    return { el, li: el.querySelector<HTMLElement>('li')! };
  };

  it('shows the rider’s own ride and names the feed’s times as the next bus’s', () => {
    const { li } = scope();
    const base = li.querySelector('.sr-only')!.textContent!;
    const said = rideRow(li, 9, 'zh-Hant', base);
    expect(li.querySelector('.rd-name + .rr-ride')?.textContent).toBe('您的車：約 9 站');
    expect(li.querySelector('.rd-trail')?.textContent).toBe('下一班5 分');
    expect(li.querySelector('.rd-nb')?.textContent).toBe('下一班4 站 · 1.9 km · 5 分');
    expect(said).toBe('第 9 站，某站，已選取，下一班 5 分，下一班公車：4 站 · 1.9 km · 5 分');
    rideRow(li, 1, 'en');
    expect(li.querySelectorAll('.rr-ride, .rr-next')).toHaveLength(3); // rewritten, not repeated
    expect(li.querySelector('.rr-ride')?.textContent).toBe('Your ride: ~1 stop');
  });

  it('without a count only names the next bus, and leaves nothing once the alert is off', () => {
    const { li } = scope();
    const plain = li.innerHTML;
    rideRow(li, 9, 'zh-Hant');
    rideRow(li, undefined, 'zh-Hant');
    expect(li.querySelector('.rr-ride')).toBeNull();
    expect(li.querySelectorAll('.rr-next')).toHaveLength(2);
    rideRow(li, null, 'zh-Hant');
    expect(li.innerHTML).toBe(plain);
  });

  it('does not name a bus twice', () => {
    const el = document.createElement('section');
    el.innerHTML = sheet('5 min', 'Bus at the stop');
    const li = el.querySelector<HTMLElement>('li')!;
    rideRow(li, 3, 'en');
    expect(li.querySelector('.rd-nb')?.textContent).toBe('Bus at the stop');
  });

  it('stays through an ETA tick, which still patches the sheet in place', () => {
    const { el, li } = scope();
    rideRow(li, 9, 'zh-Hant');
    expect(patchRouteSheet(el, true, sheet('4 分'))).toBe(true);
    expect(el.contains(li)).toBe(true);
    expect(li.querySelector('.rd-trail')?.textContent).toBe('下一班4 分');
    expect(li.querySelector('.rr-ride')).not.toBeNull();
  });
});

describe('when and how the alert comes', () => {
  afterEach(() => vi.useRealTimers());
  const reminder = (extra: Partial<RideStatus> = {}): JourneyReminder => ({
    sessionId: 's1',
    revision: 0,
    status: {
      sessionId: 's1',
      destinationRevision: 0,
      routeId: 'tpe:R1',
      direction: 0,
      routeName: '1',
      destinationOccurrence: 2,
      destinationName: 'Stop 2',
      expiresAtMs: Date.now() + 3_600_000,
      state: 'acquiring',
      confidence: 'low',
      notificationSubmission: 'none',
      ...extra,
    },
  });
  const connected = async (first: JourneyReminder | null = null, host = {}) => {
    const m = mount({ reminder: first }, true, 2, host);
    Object.assign(m.runtime.session, { connect: () => Promise.resolve(true), reconcile: () => Promise.resolve(), pageHidden() {} });
    await vi.waitFor(() => expect(document.querySelector('.rr-caption')).not.toBeNull());
    await new Promise(r => setTimeout(r, 50)); // the reply module is in
    await m.ui.connect();
    return m;
  };
  const how = () => document.querySelector('#bar .jb-how')?.textContent;

  it('is said once the bell goes on, for half a minute', async () => {
    const announce = vi.fn();
    const { journeyState } = await connected(null, { announce });
    vi.useFakeTimers();
    journeyState.set({ ...journeyState.get(), reminder: reminder() });
    expect(how()).toBe('We’ll alert you once, one stop before. Sound and vibration follow your phone’s settings.');
    vi.advanceTimersByTime(100);
    expect(announce.mock.calls.filter(c => c[0] === how())).toHaveLength(1);
    vi.advanceTimersByTime(31_000);
    expect(how()).toBeUndefined();
  });

  it('is said again when the alert moves to another stop, but not with one stop left', async () => {
    const announce = vi.fn();
    const { journeyState } = await connected(null, { announce });
    vi.useFakeTimers();
    const move = (revision: number, extra: Partial<RideStatus> = {}) => {
      journeyState.set({ ...journeyState.get(), reminder: { ...reminder(extra), revision } });
      vi.advanceTimersByTime(100);
    };
    move(0);
    announce.mockClear();
    move(1);
    expect(announce.mock.calls.map(c => c[0])).toEqual(['', how()]);
    announce.mockClear();
    move(2, { remainingStops: 1 });
    expect(how()).toBeUndefined();
    expect(announce).not.toHaveBeenCalled();
  });

  it('marks the row of the alert’s stop, follows it to another stop, and leaves nothing once it ends', async () => {
    const { journeyState, runtime, row } = await connected();
    let destination: number | undefined = 2;
    Object.assign(runtime, { destination: () => destination });
    const tracking = { state: 'tracking', confidence: 'high', remainingStops: 2, lastPassedOccurrence: 0, nextOccurrence: 1 } as const;
    const show = (on: boolean) =>
      journeyState.set({ ...journeyState.get(), reminder: on ? reminder({ ...tracking, lastFixAtMs: Date.now() }) : null });
    const name = (n: number) => row(n).querySelector('.rd-stop > .sr-only')?.textContent;
    show(true);
    expect(row(2).querySelector('.rr-ride')?.textContent).toBe('Your ride: ~2 stops');
    expect(name(2)).toBe('Stop 2, get-off stop, alert on, Your ride: ~2 stops');
    destination = 3;
    show(true);
    expect(row(2).querySelector('.rr-ride')).toBeNull();
    expect(name(2)).toBe('Stop 2');
    expect(row(3).querySelector('.rr-ride')?.textContent).toBe('Your ride: ~2 stops');
    destination = undefined;
    show(false);
    expect(document.querySelector('.rr-ride')).toBeNull();
    expect(name(3)).toBe('Stop 3');
  });

  it('promises no stop count for a GPS alert', async () => {
    const { journeyState } = await connected();
    journeyState.set({ ...journeyState.get(), reminder: reminder({ mode: 'proximity' }) });
    expect(how()).toBe('We’ll alert you once, about 20 seconds before the stop. Sound and vibration follow your phone’s settings.');
  });

  it('says what the installed app’s alert does', async () => {
    const { journeyState, runtime } = await connected();
    Object.assign(runtime.session, { alertPlan: { steps: 'ready-first' } });
    journeyState.set({ ...journeyState.get(), reminder: reminder({ mode: 'proximity', state: 'tracking', lastFixAtMs: Date.now() }) });
    expect(how()).toBe('We’ll alert you about 1–2 minutes before, then repeatedly just before the stop.');
    // The line says when, so the state above it does not; once the line goes, it does.
    const state = () => document.querySelector('#bar .jb-state')?.textContent;
    const name = () => document.querySelector('#bar .jb-main > .sr-only')?.textContent;
    expect(state()).toBe('GPS alert on');
    expect(name()).toBe(`Stop 2. Route 1. GPS alert on. ${how()}`);
    vi.useFakeTimers({ now: Date.now() + 31_000 });
    journeyState.set({ ...journeyState.get(), reminder: reminder({ mode: 'proximity', state: 'tracking', lastFixAtMs: Date.now() }) });
    expect(how()).toBeUndefined();
    expect(state()).toBe('GPS alert on · about 1–2 minutes before');
    expect(name()).toBe('Stop 2. Route 1. GPS alert on, about 1–2 minutes before.');
  });

  it('says that the alert comes again once "Get ready" has come, also while it still said how', async () => {
    const { journeyState, runtime } = await connected();
    Object.assign(runtime.session, { alertPlan: { steps: 'ready-first' } });
    const place = { mode: 'proximity', state: 'tracking', lastFixAtMs: Date.now() } as const;
    journeyState.set({ ...journeyState.get(), reminder: reminder(place) });
    expect(how()).toBeDefined();
    journeyState.set({ ...journeyState.get(), reminder: reminder({ ...place, getReady: true }) });
    expect(how()).toBeUndefined();
    expect(document.querySelector('#bar .jb-state')?.textContent).toBe('Almost there. Get ready · we’ll alert you again before the stop');
  });

  it('is not said for an alert already on when the app opens, nor in a simulation', async () => {
    await connected(reminder());
    expect(document.querySelector('#bar .jb-main')).not.toBeNull();
    expect(how()).toBeUndefined();
    const { journeyState } = await connected(null, { simulated: true });
    journeyState.set({ ...journeyState.get(), reminder: reminder() });
    expect(how()).toBeUndefined();
  });
});
