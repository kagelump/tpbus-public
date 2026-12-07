// Transport constants shared by the live Http (data/gunzip.ts) and its fake (sim/fake-http.ts), so a stalled request behaves the same
// in both.

/** Per-request transport timeout. It also covers the body read, so a stalled mobile connection cannot hang a poller forever. */
export const FETCH_TIMEOUT_MS = 20_000;
/** The longest delay a timer can take: setTimeout fires at once past 2^31-1 ms, so delays are clamped to it. */
export const MAX_TIMER_MS = 2_147_483_647;
/** A timer delay as setTimeout would honour it, clamped: NaN and negative are 0, anything past 2^31-1 ms (Infinity too) is the max. */
export const clampTimerMs = (ms: number): number => (Number.isNaN(ms) || ms <= 0 ? 0 : Math.min(ms, MAX_TIMER_MS));
