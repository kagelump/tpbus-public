import { tr, type Lang } from '../core/i18n';
import { readTelemetryChoice, TELEMETRY_DISCLOSURE_REVISION as revision, type TelemetryChoices } from '../measurement/choices';

const previewKey = 'tpbus.telemetry-preview.v2';
type PreviewStorage = Pick<Storage, 'getItem' | 'setItem'>;

/** Local rehearsal only. These choices cannot migrate to live consent or start a vendor. */
export function createTelemetryPreview(storage: PreviewStorage | null) {
  let raw: string | null = null;
  try {
    raw = storage?.getItem(previewKey) ?? null;
  } catch {
    // The preview still works in memory when storage is blocked.
  }
  let choices: TelemetryChoices = { revision, collection: readTelemetryChoice(raw, revision) };
  return {
    get choices() {
      return choices;
    },
    change(event: Event) {
      const input = event.target;
      if (!(input instanceof HTMLInputElement) || input.type !== 'checkbox') return;
      if (input.dataset.telemetryPreview !== 'collection') return;
      choices = { revision, collection: input.checked ? 'granted' : 'denied' };
      try {
        storage?.setItem(previewKey, JSON.stringify(choices));
      } catch {
        // Keep the new preview choice in memory for this page.
      }
    },
  };
}

export function renderTelemetryPreview(lang: Lang, choices: TelemetryChoices): string {
  return `<section aria-labelledby="telemetry-preview-title">
  <h3 class="page-sec" id="telemetry-preview-title">${tr(lang, '隱私選項預覽', 'Privacy choices preview')}</h3>
  <p>${tr(lang, '這是測試畫面。變更下列選項不會傳送資料，也不影響公車功能。', 'This is a test screen. These choices send no data and do not affect bus features.')}</p>
  <p><label><input type="checkbox" data-telemetry-preview="collection" data-focus-key="privacy:collection" aria-describedby="telemetry-preview-detail"${choices.collection === 'granted' ? ' checked' : ''}> ${tr(lang, '分享使用與診斷資料', 'Share usage and diagnostics')}</label><br><span id="telemetry-preview-detail">${tr(lang, '未來若啟用，搭巴啦會使用同一個安裝識別碼連結 PostHog 的使用資料、Sentry 的診斷資料，以及你主動送出的回報。關閉後仍可回報問題。', 'If enabled in a future release, Dabala will use one installation ID to link usage in PostHog, diagnostics in Sentry, and feedback you choose to send. You can still send feedback with sharing off.')}</span></p>
  </section>`;
}

type QaSignalState = { configured: boolean; on: boolean };

/**
 * The native telemetry QA build's status and test actions (app/telemetry-qa.ts). The "Share usage and diagnostics" switch turns
 * both projects on and off. Rendered only in a `--mode telemetry-qa` build.
 */
export function renderTelemetryQa(
  lang: Lang,
  state: Readonly<Record<'analytics' | 'diagnostics', QaSignalState>>,
  status: string,
  native?: QaSignalState,
): string {
  const line = (signal: 'analytics' | 'diagnostics' | 'native', label: string) => {
    const { configured, on } = signal === 'native' ? native! : state[signal];
    const value = !configured ? tr(lang, '未設定', 'not configured') : on ? tr(lang, '傳送中', 'sending') : tr(lang, '關閉', 'off');
    return `<li data-telemetry-qa="${signal}">${label}: ${value}</li>`;
  };
  const diagnosticsOn = state.diagnostics.on ? '' : ' disabled';
  return `<section aria-labelledby="telemetry-qa-title">
  <h3 class="page-sec" id="telemetry-qa-title">${tr(lang, '遙測測試版', 'Telemetry QA build')}</h3>
  <p>${tr(lang, '此為測試版本，僅將資料傳送至獨立的測試專案。以「分享使用情況與診斷資料」開關控制。', 'This is a test build. It sends data only to isolated QA projects. The Share usage and diagnostics switch controls it.')}</p>
  <ul>${line('analytics', tr(lang, 'PostHog 測試專案（搜尋結果）', 'PostHog QA project (search outcomes)'))}${line('diagnostics', tr(lang, 'Sentry 測試專案（診斷資料）', 'Sentry QA project (diagnostics)'))}${native ? line('native', tr(lang, 'Sentry 原生當機回報', 'Sentry native crash reporting')) : ''}</ul>
  <p><button type="button" class="app-dialog-button" data-telemetry-qa-action="error" data-focus-key="telemetry-qa:error"${diagnosticsOn}>${tr(lang, '傳送測試錯誤', 'Send test error')}</button>
  <button type="button" class="app-dialog-button" data-telemetry-qa-action="timing" data-focus-key="telemetry-qa:timing"${diagnosticsOn}>${tr(lang, '傳送測試計時', 'Send test timing')}</button>${
    native
      ? `
  <button type="button" class="app-dialog-button" data-telemetry-qa-action="crash" data-focus-key="telemetry-qa:crash"${native.on ? '' : ' disabled'}>${tr(lang, '測試原生當機', 'Test native crash')}</button>`
      : ''
  }</p>
  <p role="status" id="telemetry-qa-status">${status}</p>
  </section>`;
}
