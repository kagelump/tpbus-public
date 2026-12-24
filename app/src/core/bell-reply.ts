// The bell's answer when it cannot turn the get-off alert on at once: one reason code for what the planning found, and one line in the
// rider's words for each. Pure: features/journey/bell-reply draws it under the tapped stop (and is loaded only once a bell shows, so
// these words stay out of the launch bundle).
import { tr, type Lang } from './i18n';
import type { AlertPlan } from './journey';
import { needsRideServiceOrder, type RideReason, type RideRouteSnapshot, type RideServiceResult } from './ride-reminder';
import type { RouteDetail } from './route-detail';
import type { Direction } from './types';
import { isRideServiceFailure } from './ride-service-order';

/**
 * Why the bell answered instead of starting. A `RideReason` from the planning or the native start, or one of the GPS-only cases, told
 * apart by what stopped stop-by-stop tracking:
 * - `stop-order-unchecked`: the route has several services and their official stop orders could not be fetched just now
 *   (`service-unavailable`), so ordered tracking is not trusted. The stops themselves are fine: Retry may help.
 * - `stop-order-unconfirmed`: the official stop orders came but do not confirm the order (incomplete, or not matching the stops shown),
 *   or no check was made (a simulated bridge). Lasting: no Retry.
 * - `services-split`: the services part ways before this stop (it is beyond the stretch they all share), so only GPS near the stop works.
 * - `no-stop-data`: the route's stop-by-stop data is incomplete (stop locations or the stop order are missing, repeated or don't line up).
 * - `no-location`: this stop has no usable location, so no alert can ever work for it (the caller knows: the bell is dimmed before a tap).
 */
export type BellReply = RideReason | 'stop-order-unchecked' | 'stop-order-unconfirmed' | 'services-split' | 'no-stop-data' | 'no-location';

/** What a refused tap found: the problem under the stop, from the plan (core/plan-reminder `reminderOutcome`). */
export interface BellProblem {
  occurrence: number;
  reason?: RideReason;
  draft?: Pick<RideRouteSnapshot, 'mode'>;
  plan?: { verdict?: RideServiceResult; detail?: RouteDetail; direction?: Direction };
}

/** The reason code of a problem, or undefined when it is a service choice (the rider picks a bus; nothing was refused). */
export function bellReply(problem: BellProblem): BellReply | undefined {
  const { draft, reason, occurrence, plan } = problem;
  if (draft?.mode === 'proximity') {
    const verdict = plan?.verdict;
    if (isRideServiceFailure(verdict)) return verdict.reason === 'service-unavailable' ? 'stop-order-unchecked' : 'stop-order-unconfirmed';
    if (verdict) return verdict.sharedThrough < occurrence ? 'services-split' : 'no-stop-data';
    // No verdict: a direction that repeats a sequence number is never checked (core/plan-reminder `reminderNeeds`), its stop order is
    // what is broken; on another route with several services the check was not made (a simulated bridge).
    if (!plan?.detail || (plan.direction !== undefined && plan.detail.directions[plan.direction]?.duplicateSeq)) return 'no-stop-data';
    return needsRideServiceOrder(plan.detail) ? 'stop-order-unconfirmed' : 'no-stop-data';
  }
  if (reason === 'missing-stops' || reason === 'unsupported-geometry' || reason === 'stop-alignment' || reason === 'unsupported-snapshot')
    return 'no-stop-data';
  return reason;
}

/** Reasons the rider fixes in the system settings: the reply carries an Open Settings button. */
export const SETTINGS_REPLIES: readonly BellReply[] = [
  'permission-location',
  'permission-precise',
  'permission-notification',
  'location-disabled',
];

/**
 * Notifications refused at start. Native refuses more than a plain "off": iOS also when every alert style (Lock Screen, Notification
 * Center, Banners) is off with notifications allowed, Android also when one of the ride's channels (Stop alerts, Ride tracking) is off
 * with the app's notifications on. So the line names those switches, or a rider who sees "Allow Notifications" already on is stuck.
 */
function notificationLine(lang: Lang, platform: string | undefined): string {
  if (platform === 'ios')
    return tr(
      lang,
      '未開啟到站通知：本 App 無法顯示通知。請到設定開啟「允許通知」，並在「鎖定畫面」、「通知中心」、「橫幅」中至少開啟一項。回來後若鈴鐺仍未開啟，再點一次。',
      'The alert isn’t on: This app can’t show notifications. In Settings, turn on Allow Notifications and at least one of Lock Screen, Notification Center or Banners. If the alert is still off when you come back, tap the bell again.',
    );
  if (platform === 'android')
    return tr(
      lang,
      '未開啟到站通知：本 App 無法顯示通知。請到設定開啟通知，以及「到站通知」和「乘車追蹤」這兩個通知類別。回來後若鈴鐺仍未開啟，再點一次。',
      'The alert isn’t on: This app can’t show notifications. In Settings, turn on notifications and the Stop alerts and Ride tracking categories. If the alert is still off when you come back, tap the bell again.',
    );
  return tr(
    lang,
    '未開啟到站通知：本 App 無法顯示通知。請到設定允許通知。回來後若鈴鐺仍未開啟，再點一次。',
    'The alert isn’t on: This app can’t show notifications. Allow notifications in Settings. If the alert is still off when you come back, tap the bell again.',
  );
}

/**
 * One line per reason, in the rider's words. `platform` (Capacitor's: ios, android, web) names the switches the notification line points to.
 * A refusal the rider fixes in Settings leads with what failed ("The alert isn't on"), so a refused tap never reads as a tip. It ends on
 * the tap only if the alert is still off: after Open Settings the app turns it on itself, after another way into Settings it does not.
 */
/** The headline a Settings refusal leads with (bold; its steps follow in normal weight: features/journey/bell-reply). */
export const SETTINGS_HEAD = { zh: '未開啟到站通知：', en: 'The alert isn’t on: ' };

export function bellReplyText(reply: BellReply | undefined, lang: Lang, platform?: string): string {
  switch (reply) {
    case 'stop-order-unchecked':
      return tr(lang, '目前無法確認這條路線每班車的停靠順序。', 'We couldn’t confirm the stop order for every bus on this route just now.');
    case 'stop-order-unconfirmed':
      return tr(lang, '官方資料無法確認這條路線各班車的停靠順序。', 'Official data doesn’t confirm the stop order of this route’s buses.');
    case 'services-split':
      return tr(
        lang,
        '這條路線的車在這站之前會走不同的路，無法逐站追蹤。',
        'Buses on this route go different ways before this stop, so we can’t follow yours stop by stop.',
      );
    case 'no-stop-data':
      return tr(
        lang,
        '這條路線的路線資料不完整，無法逐站追蹤。',
        'This route’s map data is incomplete, so we can’t follow the bus stop by stop.',
      );
    case 'no-location':
      return tr(lang, '這站沒有位置資料，無法設定到站通知。', 'This stop has no location data, so an alert can’t be set here.');
    case 'invalid-destination':
      return tr(lang, '這站無法設定到站通知，請選擇前方的站點。', 'An alert can’t be set for this stop. Choose a stop ahead.');
    case 'destination-passed':
      return tr(lang, '這站已經過了。', 'Your bus has already passed this stop.');
    case 'permission-location':
      return tr(
        lang,
        '未開啟到站通知：本 App 無法使用您的位置。請到設定允許使用位置。回來後若鈴鐺仍未開啟，再點一次。',
        'The alert isn’t on: This app can’t use your location. Allow location in Settings. If the alert is still off when you come back, tap the bell again.',
      );
    case 'permission-precise':
      return tr(
        lang,
        '未開啟到站通知：需要精確位置。請到設定開啟「精確位置」。回來後若鈴鐺仍未開啟，再點一次。',
        'The alert isn’t on: It needs your precise location. Turn on Precise Location in Settings. If the alert is still off when you come back, tap the bell again.',
      );
    case 'location-disabled':
      return tr(
        lang,
        '未開啟到站通知：裝置的定位服務已關閉。請到設定開啟「定位服務」。回來後若鈴鐺仍未開啟，再點一次。',
        'The alert isn’t on: Location services are off on this device. Turn them on in Settings. If the alert is still off when you come back, tap the bell again.',
      );
    case 'permission-notification':
      return notificationLine(lang, platform);
    case 'session-conflict':
      return tr(lang, '通知已變更，請再試一次。', 'The alert changed. Try again.');
    case 'ambiguous-branch':
      return tr(lang, '無法確認所有行駛班次都會停靠這一站。', 'We couldn’t confirm that every service on this route stops here.');
    case 'service-unavailable':
      return tr(lang, '目前無法取得官方班次站序，請稍後再試。', 'Official service stop data is unavailable right now. Try again later.');
    case 'service-incomplete':
      return tr(
        lang,
        '官方資料未提供這條路線所有班次的站序。',
        'Official data does not list the stop order for every service on this route.',
      );
    case 'service-mismatch':
      return tr(
        lang,
        '官方班次站序與顯示的站序不一致，無法確認停靠順序。',
        'Official service stop data doesn’t match the stops shown, so the stop order can’t be confirmed.',
      );
    case 'ambiguous-proximity':
    case 'early-pass':
      return tr(
        lang,
        '路線可能提前經過這個地點，無法判斷正確的提醒時機。',
        'The route may pass this location earlier in the trip. A timely alert can’t be determined.',
      );
    case 'session-interrupted':
      return tr(lang, '系統已中斷背景追蹤。', 'The system interrupted background tracking.');
    case 'notification-failed':
    case 'submission-unknown':
      return tr(lang, '無法確認系統已發出通知。請留意站名。', 'The app could not confirm the alert was delivered. Check the stop name.');
    default:
      return tr(lang, '目前無法開始或維持到站通知。', 'The app could not start or keep the alert running.');
  }
}

/** What leads the reply when only a GPS alert can work here: the way on, before why (`bellReplyText`). */
export const gpsOfferText = (lang: Lang): string =>
  tr(lang, '這條路線改用 GPS 提醒：快到站時通知您', 'This route uses a GPS alert: we’ll notify you near the stop');

/**
 * Just after the alert goes on: when it comes, and how. `gps`: a GPS alert, which counts no stops. `plan`: what the installed app's alert
 * does on this ride. Riders sleep on these words, so an app whose alert is one notification says "once".
 */
export function alertHowText(lang: Lang, gps: boolean, { steps, short }: AlertPlan): string {
  if (gps && steps === 'ready-first')
    return tr(
      lang,
      '到站前約 1～2 分鐘先通知，快到站時再連續提醒',
      'We’ll alert you about 1–2 minutes before, then repeatedly just before the stop.',
    );
  const once = steps === 'once';
  let text: string;
  if (!gps)
    text = once
      ? tr(lang, '到站前一站通知一次', 'We’ll alert you once, one stop before.')
      : tr(lang, '到站前一站連續提醒', 'We’ll alert you repeatedly, one stop before.');
  else if (short)
    text = once
      ? tr(lang, '到站前不到 20 秒通知一次', 'We’ll alert you once, less than 20 seconds before the stop.')
      : tr(lang, '到站前不到 20 秒起連續提醒', 'We’ll alert you repeatedly, starting less than 20 seconds before the stop.');
  else
    text = once
      ? tr(lang, '到站前約 20 秒通知一次', 'We’ll alert you once, about 20 seconds before the stop.')
      : tr(lang, '到站前約 20 秒起連續提醒', 'We’ll alert you repeatedly, starting about 20 seconds before the stop.');
  return text + tr(lang, '，依手機的聲音設定響鈴或震動', ' Sound and vibration follow your phone’s settings.');
}

/** Back from Open Settings, where the app turns the alert on by itself: what it is doing, then that it is on. */
export function backText(lang: Lang, turning: boolean, tapped: boolean): string {
  if (turning) return tr(lang, '正在開啟到站通知…', 'Turning the alert on…');
  return tapped
    ? tr(lang, '到站通知已開啟。要關閉的話，再點一次鈴鐺。', 'The alert is already on. To turn it off, tap the bell again.')
    : tr(lang, '到站通知已開啟。', 'The alert is on.');
}

/** The stop-order evidence failed only for want of a connection: Retry can help. */
export const bellReplyRetries = (reply: BellReply | undefined): boolean =>
  reply === 'service-unavailable' || reply === 'stop-order-unchecked';
