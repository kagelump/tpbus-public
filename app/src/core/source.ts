// Source-clock text. The feed publishes its own update clock; the device fetch time is a different
// fact (it only says when this app last received bytes). Never turn "we fetched successfully" into
// "the source is fresh": freshness always comes from sourceUpdatedAt.
import { freshness } from './status';
import { type Lang, tr, DEFAULT_LANG } from './i18n';
import { deviceClockAhead, type DeviceClockEstimate } from './device-clock';
import { aheadClockCause, judgeFeedClock } from './eta-clock';

const pad = (n: number) => String(n).padStart(2, '0');

/** Source clock is Taipei local time; show it as published, never as a device-generated "just now". */
export function sourceClockText(sourceUpdatedAt: number | null, now: number): string | null {
  if (sourceUpdatedAt === null || !Number.isFinite(sourceUpdatedAt)) return null;
  const t = new Date(sourceUpdatedAt + 8 * 3600_000),
    n = new Date((Number.isFinite(now) ? now : Date.now()) + 8 * 3600_000);
  const time = `${pad(t.getUTCHours())}:${pad(t.getUTCMinutes())}:${pad(t.getUTCSeconds())}`;
  const sameDay = t.getUTCFullYear() === n.getUTCFullYear() && t.getUTCMonth() === n.getUTCMonth() && t.getUTCDate() === n.getUTCDate();
  if (sameDay) return time;
  return `${t.getUTCFullYear()}/${pad(t.getUTCMonth() + 1)}/${pad(t.getUTCDate())} ${time}`;
}

/**
 * Human-readable source status: the published update clock, an explicit missing-clock state, or an
 * explicit "cannot verify" state when the device clock makes the timestamp unusable.
 */
export function sourceTimeText(
  sourceUpdatedAt: number | null,
  now: number,
  lang: Lang = DEFAULT_LANG,
  deviceClock?: DeviceClockEstimate | null,
): string {
  const clock = sourceClockText(sourceUpdatedAt, now);
  if (!clock) return tr(lang, '來源未提供更新時間', 'Source did not provide an update time');
  const f = freshness(sourceUpdatedAt, now, deviceClock);
  if (f === 'unknown') {
    // Either the clock is ahead of the device (its cause, when trusted time can tell), or it is stale only by a fast device clock.
    const why =
      judgeFeedClock(sourceUpdatedAt, now) === 'ahead'
        ? aheadClockAdvice([sourceUpdatedAt], now, deviceClock, lang)
        : (deviceClockAheadText(deviceClock, lang) ?? tr(lang, '請檢查裝置時間', 'check the device clock'));
    return tr(lang, `資料時間 ${clock}（無法確認：${why}）`, `Source time ${clock} (unverified: ${why})`);
  }
  if (f === 'stale') return tr(lang, `資料時間 ${clock}（已過舊）`, `Source time ${clock} (stale)`);
  return tr(lang, `資料時間 ${clock}`, `Source time ${clock}`);
}

/**
 * Short "how old is this data" label for the refresh button ("剛剛", "1分前", "2小時前"). It is measured from the source clock, never from the
 * time we fetched, and stays empty when the source gave no usable time. `stale` marks data past the freshness window so it can be tinted.
 */
export function ageLabel(
  sourceUpdatedAt: number | null,
  now: number,
  lang: Lang = DEFAULT_LANG,
  deviceClock?: DeviceClockEstimate | null,
): { text: string; stale: boolean } {
  const f = freshness(sourceUpdatedAt, now, deviceClock);
  if (sourceUpdatedAt === null || !Number.isFinite(sourceUpdatedAt) || f === 'unknown') return { text: '', stale: false };
  const s = Math.max(0, Math.round((now - sourceUpdatedAt) / 1000)),
    stale = f === 'stale';
  if (s < 60) return { text: tr(lang, '剛剛', 'now'), stale };
  const m = Math.floor(s / 60);
  if (m < 60) return { text: tr(lang, `${m}分前`, `${m}m ago`), stale };
  const h = Math.floor(m / 60);
  if (h < 24) return { text: tr(lang, `${h}小時前`, `${h}h ago`), stale };
  const d = Math.floor(h / 24);
  return { text: tr(lang, `${d}天前`, `${d}d ago`), stale };
}

/** "12 分鐘" / "12 min" for an offset of `ms`: rounded to the unit shown (minutes under 2 h, hours under 2 days, then days). */
function offsetAmount(ms: number): [string, string] {
  const m = ms / 60_000;
  const n = m < 119.5 ? Math.round(m) : m < 47.5 * 60 ? Math.round(m / 60) : Math.round(m / 1440);
  return m < 119.5 ? [`${n} 分鐘`, `${n} min`] : m < 47.5 * 60 ? [`${n} 小時`, `${n} h`] : [`${n} 天`, `${n} days`];
}

/**
 * The advice for source clocks that read ahead of the device (core/eta-clock `judgeFeedClock` 'ahead'), the same for both cities (#264).
 * With a trusted-time estimate that settles it, it names the cause: the device clock is clearly fast (that advice, as for stale data),
 * every such clock is ahead of trusted time too ("the source's clock is ahead", no device advice), or the device clock is clearly slow (how slow, from the estimate's low end). Otherwise, as without an
 * estimate, "請檢查裝置時間": a clock ahead of the device is most often the device's.
 */
export function aheadClockAdvice(
  clocks: readonly (number | null | undefined)[],
  now: number,
  deviceClock: DeviceClockEstimate | null | undefined,
  lang: Lang = DEFAULT_LANG,
): string {
  // A device measured fast is wrong too: say so rather than "not your device" (a stamp ahead of a fast device is ahead of trusted time).
  const fast = deviceClockAheadText(deviceClock, lang);
  if (fast) return fast;
  const causes = clocks.map(c => aheadClockCause(c, now, deviceClock));
  if (causes.length && causes.every(c => c === 'source'))
    return tr(lang, '來源資料時間超前實際時間，非裝置問題', "the source's clock is ahead of the real time, not your device's");
  if (deviceClock && causes.includes('device')) {
    const [zh, en] = offsetAmount(-deviceClock.offsetMs - deviceClock.errorMs);
    return tr(lang, `裝置時間慢了約 ${zh}，請檢查裝置時間`, `the device clock is about ${en} slow; check the device clock`);
  }
  return tr(lang, '請檢查裝置時間', 'check the device clock');
}

/**
 * "裝置時間快了約 12 分鐘" when a trusted-time estimate shows the device clock clearly ahead (core/device-clock), else null. The amount is
 * the low end of the estimate, rounded to the unit shown (it is an "about" figure; the low end keeps it from growing with the error).
 */
export function deviceClockAheadText(deviceClock: DeviceClockEstimate | null | undefined, lang: Lang = DEFAULT_LANG): string | null {
  if (!deviceClockAhead(deviceClock)) return null;
  const [zh, en] = offsetAmount(deviceClock.offsetMs - deviceClock.errorMs);
  return tr(lang, `裝置時間快了約 ${zh}，請檢查裝置時間`, `the device clock is about ${en} fast; check the device clock`);
}
