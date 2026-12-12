import { tr, type Lang } from '../core/i18n';
import { SITE_ORIGIN } from '../config';
import type { CollectionSignal } from '../measurement/choices';

/**
 * The real "Share usage and diagnostics" switch in Settings → Privacy. Rendered only where turning it on has an effect, and it
 * describes only the signals this build would send (`offered`).
 */
export function renderSharingChoice(lang: Lang, on: boolean, offered: readonly CollectionSignal[]): string {
  const telemetry = offered.includes('analytics') || offered.includes('diagnostics');
  const reports = offered.includes('feedback_link');
  const detail = [
    telemetry
      ? tr(
          lang,
          '協助我們改善 App 效能、功能及穩定性。使用情況與診斷資料不包含 GPS 位置或搜尋內容，也不進行跨 App 追蹤或廣告追蹤。',
          "Help us improve app performance, features and stability. We don't collect GPS location or search text in usage and diagnostic telemetry, and we don't track you across apps or for advertising.",
        )
      : '',
    reports
      ? tr(
          lang,
          `開啟時，${telemetry ? '這些資料與' : ''}你送出的回報（含診斷資料時）會附上這支 App 的安裝識別碼。從回報開啟 LINE 後的 30 分鐘內，LINE 客服可查看此安裝在過去一天的回報。關閉後，先前的回報將不再與此安裝連結。`,
          `While on, ${telemetry ? 'this data and ' : ''}reports you send with diagnostics include this app’s installation ID. For 30 minutes after you open LINE from a report, LINE support can see this installation’s reports from the past day. Turning it off unlinks earlier reports.`,
        )
      : telemetry
        ? tr(lang, '這些資料會附上這支 App 的安裝識別碼。', 'This data includes this app’s installation ID.')
        : '',
    tr(lang, '你可以隨時關閉分享，關閉時仍可回報問題。', 'You can turn sharing off at any time and still send feedback.'),
  ]
    .filter(Boolean)
    .join(' ');
  const privacy = `${SITE_ORIGIN}${lang === 'en' ? '/privacy/' : '/privacy/zh-Hant/'}`;
  return `<section aria-labelledby="sharing-choice-title">
  <h3 class="page-sec" id="sharing-choice-title">${tr(lang, '隱私權', 'Privacy')}</h3>
  <div class="page-card"><button type="button" class="lab" role="switch" aria-checked="${on}" data-sharing-choice="collection" data-focus-key="privacy:sharing" aria-describedby="sharing-choice-detail"><span class="lab-name">${tr(lang, '分享使用情況與診斷資料', 'Share usage and diagnostics')}</span><small id="sharing-choice-detail" class="lab-desc">${detail}</small></button><a class="page-link" href="${privacy}" target="_blank" rel="noopener">${tr(lang, '隱私權政策', 'Privacy policy')}</a></div>
  </section>`;
}
