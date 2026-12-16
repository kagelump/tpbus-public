// The bell's answer when it cannot turn the get-off alert on at once: one reason code for what the planning found, and one line in the
// rider's words for each. Pure: features/journey/bell-reply draws it under the tapped stop (and is loaded only once a bell shows, so
// these words stay out of the launch bundle).
import { tr, type Lang } from './i18n';
import { needsRideServiceOrder, type RideReason, type RideRouteSnapshot, type RideServiceResult } from './ride-reminder';
import type { RouteDetail } from './route-detail';
import { isRideServiceFailure } from './ride-service-order';

/**
 * Why the bell answered instead of starting. A `RideReason` from the planning or the native start, or one of the GPS-only cases, told
 * apart by what stopped stop-by-stop tracking:
 * - `stop-order-unchecked`: the route has several services and their official stop orders could not be checked (not loaded, or not
 *   matching the stops shown), so ordered tracking is not trusted. The stops themselves are fine: Retry may help.
 * - `services-split`: the services part ways before this stop (it is beyond the stretch they all share), so only GPS near the stop works.
 * - `no-stop-data`: the route has no usable stop-by-stop data (stop locations or the stop order are missing or don't line up).
 * - `no-location`: this stop has no usable location, so no alert can ever work for it (the caller knows: the bell is dimmed before a tap).
 */
export type BellReply = RideReason | 'stop-order-unchecked' | 'services-split' | 'no-stop-data' | 'no-location';

/** What a refused tap found: the problem under the stop, from the plan (core/plan-reminder `reminderOutcome`). */
export interface BellProblem {
  occurrence: number;
  reason?: RideReason;
  draft?: Pick<RideRouteSnapshot, 'mode'>;
  plan?: { verdict?: RideServiceResult; detail?: RouteDetail };
}

/** The reason code of a problem, or undefined when it is a service choice (the rider picks a bus; nothing was refused). */
export function bellReply(problem: BellProblem): BellReply | undefined {
  const { draft, reason, occurrence } = problem;
  if (draft?.mode === 'proximity') {
    const verdict = problem.plan?.verdict;
    // No verdict on a route with several services: the check was not made (a simulated bridge), so the order is just as unchecked.
    if (isRideServiceFailure(verdict) || (!verdict && problem.plan?.detail && needsRideServiceOrder(problem.plan.detail)))
      return 'stop-order-unchecked';
    return verdict && verdict.sharedThrough < occurrence ? 'services-split' : 'no-stop-data';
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

/** One line per reason, in the rider's words. The GPS-only ones end on the way forward; the reply's button takes it. */
export function bellReplyText(reply: BellReply | undefined, lang: Lang): string {
  switch (reply) {
    case 'stop-order-unchecked':
      return tr(
        lang,
        '目前無法確認這條路線各班次的停靠順序，可改用 GPS 提醒',
        'We couldn’t check the stop order of this route’s services right now. Use a GPS alert instead.',
      );
    case 'services-split':
      return tr(
        lang,
        '這條路線的班次在這站之前分開行駛，無法逐站追蹤，可改用 GPS 提醒',
        'This route’s services split before this stop, so it can’t be tracked stop by stop. Use a GPS alert instead.',
      );
    case 'no-stop-data':
      return tr(lang, '這條路線沒有逐站資料，可改用 GPS 提醒', 'This route has no stop-by-stop data. Use a GPS alert instead.');
    case 'no-location':
      return tr(lang, '這站沒有位置資料，無法設定到站提醒', 'This stop has no location data, so an alert can’t be set here.');
    case 'invalid-destination':
      return tr(lang, '這站無法設定到站提醒，請選擇前方的站點', 'An alert can’t be set for this stop. Choose a stop ahead.');
    case 'destination-passed':
      return tr(lang, '這站已經過了', 'Your bus has already passed this stop.');
    case 'permission-location':
      return tr(lang, '請在設定中允許此 App 使用位置。', 'Allow location for this app in Settings.');
    case 'permission-precise':
      return tr(lang, '請在設定中開啟精確位置。', 'Enable precise location in Settings.');
    case 'location-disabled':
      return tr(lang, '請在裝置設定中啟用定位服務。', 'Enable location services in device settings.');
    case 'permission-notification':
      return tr(
        lang,
        '請在設定中允許此 App 的通知，才能提醒您下車，並在追蹤中斷時告訴您。',
        'Allow notifications for this app in Settings, so it can alert you and tell you if tracking stops.',
      );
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

/** The service evidence failed only for want of a connection: Retry can help. */
export const bellReplyRetries = (reply: BellReply | undefined, verdict: RideServiceResult | undefined): boolean =>
  reply === 'service-unavailable' ||
  (reply === 'stop-order-unchecked' && isRideServiceFailure(verdict) && verdict.reason === 'service-unavailable');
