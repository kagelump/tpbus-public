// How far the device clock is from a trusted time (#263). Freshness is `now − sourceUpdatedAt` on the device clock, so a device clock that
// runs ahead makes a fresh feed read 資料過舊, and on its own the app cannot tell that from a stuck feed. A trusted time (the New Taipei
// proxy's `/ntpc/time`, or any response whose `Date` header is CORS-readable) settles it.
//
// The estimate is only ever used to say "the device clock is wrong" instead of "the data is too old". It never makes data read fresher:
// arrival times stay hidden either way (core/status `freshness`).

/** One round trip to a trusted clock: device times when the request left and the answer arrived, and the server's time in between. */
export interface TimeSample {
  /** Device clock (ms) just before the request was sent. */
  sentAt: number;
  /** Device clock (ms) when the response arrived. */
  receivedAt: number;
  /** The server's time (ms) at some moment between the two. */
  serverTime: number;
  /** How coarse `serverTime` is: an HTTP `Date` header is truncated to whole seconds (1000), a millisecond body time is 0. */
  resolutionMs: number;
}

/** offset = device − trusted: positive when the device clock is ahead. The true offset is within `errorMs` of `offsetMs`. */
export interface DeviceClockEstimate {
  offsetMs: number;
  errorMs: number;
  /** Device time of the newest sample behind the estimate. */
  at: number;
}

/** A sample older than this (device time) no longer counts: the person may have fixed the clock since. */
export const CLOCK_SAMPLE_MAX_AGE_MS = 15 * 60_000;
/** A round trip longer than this says too little to be worth keeping. */
export const CLOCK_SAMPLE_MAX_RTT_MS = 10_000;
/** The device clock is "clearly ahead" (or "clearly behind") only when even the smallest offset the evidence allows is past this. */
export const CLOCK_AHEAD_MS = 60_000;
/** An HTTP `Date` header has one-second resolution (RFC 9110 IMF-fixdate). */
export const DATE_HEADER_RESOLUTION_MS = 1000;

/** The interval [lo, hi] of offsets one sample allows. The server time was read at a device time in [sentAt, receivedAt], and the true
 *  server time then was in [serverTime, serverTime + resolutionMs) (a `Date` header is truncated, never rounded up). */
function bounds(s: TimeSample): [number, number] {
  return [s.sentAt - (s.serverTime + s.resolutionMs), s.receivedAt - s.serverTime];
}

const usable = (s: TimeSample) =>
  [s.sentAt, s.receivedAt, s.serverTime, s.resolutionMs].every(Number.isFinite) &&
  s.resolutionMs >= 0 &&
  s.receivedAt >= s.sentAt &&
  s.receivedAt - s.sentAt <= CLOCK_SAMPLE_MAX_RTT_MS;

/**
 * The device clock's offset from trusted time, from the samples taken within CLOCK_SAMPLE_MAX_AGE_MS of `now` (device time). Samples are
 * intersected newest first, each narrowing the interval; one that cannot agree with the newer ones (the clock was changed between them)
 * ends the walk, so the estimate always rests on the newest sample. Null when no sample is usable.
 */
export function estimateDeviceClock(samples: readonly TimeSample[], now: number): DeviceClockEstimate | null {
  const recent = samples
    .filter(s => usable(s) && now - s.receivedAt <= CLOCK_SAMPLE_MAX_AGE_MS && s.sentAt <= now)
    .sort((a, b) => b.receivedAt - a.receivedAt);
  if (!recent.length) return null;
  let [lo, hi] = bounds(recent[0]!);
  for (const s of recent.slice(1)) {
    const [l, h] = bounds(s);
    if (l > hi || h < lo) break;
    lo = Math.max(lo, l);
    hi = Math.min(hi, h);
  }
  return { offsetMs: (lo + hi) / 2, errorMs: (hi - lo) / 2, at: recent[0]!.receivedAt };
}

/**
 * A sample from a trusted-time response: the body's millisecond `now` when it has one (the proxy's `/ntpc/time`), else its `Date`
 * header. Null when neither is readable (a `Date` header a browser hides behind CORS reads as null).
 */
export function sampleFromResponse(sentAt: number, receivedAt: number, body: unknown, dateHeader: string | null): TimeSample | null {
  const bodyNow = (body as { now?: unknown } | null)?.now;
  if (typeof bodyNow === 'number' && Number.isFinite(bodyNow)) return { sentAt, receivedAt, serverTime: bodyNow, resolutionMs: 0 };
  const date = dateHeader === null ? NaN : Date.parse(dateHeader);
  if (!Number.isFinite(date)) return null;
  return { sentAt, receivedAt, serverTime: date, resolutionMs: DATE_HEADER_RESOLUTION_MS };
}

/** The device clock is ahead of trusted time beyond doubt (by more than CLOCK_AHEAD_MS even at the low end of the estimate). */
export const deviceClockAhead = (c: DeviceClockEstimate | null | undefined): c is DeviceClockEstimate =>
  !!c && c.offsetMs - c.errorMs > CLOCK_AHEAD_MS;

/** The device clock is behind trusted time beyond doubt (by more than CLOCK_AHEAD_MS even at the low end of the estimate). A slow clock
 *  makes a correct source clock look ahead of the device (core/eta-clock `aheadClockCause`, #264). */
export const deviceClockBehind = (c: DeviceClockEstimate | null | undefined): c is DeviceClockEstimate =>
  !!c && -c.offsetMs - c.errorMs > CLOCK_AHEAD_MS;
