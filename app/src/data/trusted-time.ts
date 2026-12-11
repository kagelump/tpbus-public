// The device clock check (#263): when a feed reads stale on the device clock, ask a trusted clock once so the app can tell "the data is
// old" from "the device clock is fast" (core/device-clock); and when a feed's clock reads ahead of the device, so it can tell "the device
// clock is slow" from "the feed's clock is wrong" (core/eta-clock `aheadClockCause`, #264). The trusted clock is the New Taipei proxy's `GET /ntpc/time` (config
// TRUSTED_TIME_URL), a Worker on the Workers Free plan whose 100,000 requests a day every Worker shares: so the app never asks while its
// data reads fresh, asks at most once per SAMPLE_INTERVAL_MS while it reads stale or ahead, and keeps no timer of its own.
//
// The estimate only ever changes the wording of data that is already hidden (core/status `freshness`): it never makes data read fresher.
import {
  deviceClockAhead,
  deviceClockBehind,
  estimateDeviceClock,
  sampleFromResponse,
  type DeviceClockEstimate,
  type TimeSample,
} from '../core/device-clock';
import { judgeFeedClock } from '../core/eta-clock';
import { freshness } from '../core/status';
import type { ArrivalsResult } from '../core/types';

/** At most one sample per this long (monotonic time). A sample stays usable for CLOCK_SAMPLE_MAX_AGE_MS (15 min), so this keeps one
 *  estimate alive while the data stays stale, and a failure (the proxy down, offline) waits as long before the next try. */
export const SAMPLE_INTERVAL_MS = 10 * 60_000;
/** Once a sample shows the device clock is right, the data really is stale (an outage every open app sees at once): wait this long. */
export const CLOCK_OK_INTERVAL_MS = 30 * 60_000;
/** A trusted-time request that has not answered by then says too little (core/device-clock CLOCK_SAMPLE_MAX_RTT_MS) and is dropped. */
export const SAMPLE_TIMEOUT_MS = 10_000;
/** Samples kept: the estimate intersects them, newest first. */
const MAX_SAMPLES = 4;

export interface TrustedTimeDeps {
  /** One round trip to the trusted clock: the parsed body (null when it is not JSON) and the `Date` header (null when hidden). Rejects on
   *  any failure. */
  fetchTime(signal: AbortSignal): Promise<{ body: unknown; date: string | null }>;
  /** The device's wall clock (ms): the clock being checked. */
  now(): number;
  /** A monotonic clock (ms) for the rate limit, so a clock the person changes cannot hold the check back or let it run on. On iOS
   *  `performance.now()` stops while the device sleeps, so the wait can run longer in wall time: fewer requests, never more. */
  monotonic(): number;
  /** The estimate changed: repaint what shows freshness. */
  onChange(): void;
}

export interface DeviceClockMonitor {
  /** The current estimate (null without a recent sample). */
  estimate(): DeviceClockEstimate | null;
  /** Feed clocks just shown to the person: samples the trusted clock when one reads stale or ahead on the device clock and the rate limit
   *  allows. */
  observe(clocks: Iterable<number | null | undefined>): void;
}

export function createDeviceClockMonitor(d: TrustedTimeDeps): DeviceClockMonitor {
  let samples: TimeSample[] = [];
  let lastTry = -Infinity,
    inFlight = false,
    /** The last answered sample showed the device clock right (neither clearly ahead nor behind): the wait is CLOCK_OK_INTERVAL_MS. Kept
     *  past the estimate's 15 min. */
    clockOk = false,
    shown: DeviceClockEstimate | null = null;

  const estimate = () => estimateDeviceClock(samples, d.now());

  async function sample() {
    inFlight = true;
    lastTry = d.monotonic();
    const ctl = new AbortController(),
      timer = setTimeout(() => ctl.abort(), SAMPLE_TIMEOUT_MS);
    try {
      const sentAt = d.now();
      const { body, date } = await d.fetchTime(ctl.signal);
      const s = sampleFromResponse(sentAt, d.now(), body, date);
      if (s) samples = [s, ...samples].slice(0, MAX_SAMPLES);
    } catch {
      // No trusted time (offline, the proxy down or not yet deployed): the wording stays as the device clock alone says.
    } finally {
      clearTimeout(timer);
      inFlight = false;
    }
    const next = estimate();
    clockOk = !!next && !deviceClockAhead(next) && !deviceClockBehind(next);
    if (next?.offsetMs !== shown?.offsetMs || next?.errorMs !== shown?.errorMs) {
      shown = next;
      d.onChange();
    }
  }

  return {
    estimate,
    observe(clocks) {
      const wait = clockOk ? CLOCK_OK_INTERVAL_MS : SAMPLE_INTERVAL_MS;
      if (inFlight || d.monotonic() - lastTry < wait) return;
      const now = d.now();
      for (const c of clocks)
        if (typeof c === 'number' && (freshness(c, now) === 'stale' || judgeFeedClock(c, now) === 'ahead')) {
          void sample();
          return;
        }
    },
  };
}

/** The feed clocks an arrivals answer is judged by: its own and each live row's (a timetable row has none to judge). */
export function* resultClocks(r: Pick<ArrivalsResult, 'sourceUpdatedAt' | 'arrivals'> | null | undefined): Iterable<number | null> {
  if (!r) return;
  yield r.sourceUpdatedAt;
  for (const a of r.arrivals) if (a.tier !== 'scheduled' && a.sourceUpdatedAt !== undefined) yield a.sourceUpdatedAt;
}

/** The trusted clock over `fetch`: never cached, the body's `now` and the `Date` header (core/device-clock `sampleFromResponse`). */
export const fetchTrustedTime =
  (url: string) =>
  async (signal: AbortSignal): Promise<{ body: unknown; date: string | null }> => {
    const r = await fetch(url, { cache: 'no-store', signal });
    if (!r.ok) throw new Error(`trusted time: HTTP ${r.status}`);
    const body: unknown = await r.json().catch(() => null);
    return { body, date: r.headers.get('date') };
  };
