// The app root's telemetry wiring, moved out of bootstrap.ts unchanged (#137): the one "Share usage and diagnostics" switch
// (measurement/sharing), the release build's or QA build's PostHog and Sentry (app/telemetry-qa), native crash reporting, the local
// privacy preview, and Settings → Privacy's parts for them. Build flags are read here as they were in bootstrap.ts, so a build folds them
// to constants and drops what they guard (the preview outside dev builds, the QA controls outside `--mode telemetry-qa`).
import { Capacitor } from '@capacitor/core';
import { tr, type Lang } from '../core/i18n';
import { allowsProductionTelemetry } from '../measurement/rollout-policy';
import { readTelemetryChoice, TELEMETRY_DISCLOSURE_REVISION } from '../measurement/choices';
import { createSharingChoice } from '../measurement/sharing';
import { firstLaunchOfBuild, noteFreshBuild } from '../measurement/startup-state';
import { createNativeDiagnostics } from '../adapters/native-diagnostics';
import { reportReleaseInfo, supportPlatform } from '../adapters/report-integrity';
import { installationIdentity } from '../adapters/installation-identity';
import { isNativeApp } from '../data/location';
import { capacitorUpdater, nativeVersion, type OtaRuntime } from '../ota';
import { renderSharingChoice } from '../ui/sharing-choice';
import { createTelemetryPreview, renderTelemetryPreview, renderTelemetryQa } from '../ui/telemetry-preview';
import { createTelemetryQa, watchUncaught } from './telemetry-qa';
import { restoreFocus, snapshotFocus } from '../ui/focus';

export interface TelemetryWiringDeps {
  /** The page's query: `?fixture&privacy-preview` turns on the local preview in a dev build. */
  query: URLSearchParams;
  /** Where the choices are kept (null: none). */
  storage: Pick<Storage, 'getItem' | 'setItem'> | null;
  /** Settings → Privacy: where the sharing switch, the QA buttons and the local preview are painted and listened to. */
  privacyHost: HTMLElement;
  /** The OTA runtime, whose updater reports the native version when the integrity plugin does not. */
  ota: OtaRuntime | null;
  uiLang(): Lang;
  /** Repaint Settings → Privacy and About (whose privacy wording follows what this build offers). */
  refreshAbout(): void;
  /** Start or stop the responsiveness watches to match analytics. */
  syncResponsiveness(): void;
}

export function wireTelemetry(d: TelemetryWiringDeps) {
  const { query: Q, storage: homeStorage, privacyHost, ota: OTA, uiLang } = d;
  const refreshAbout = () => d.refreshAbout();
  const telemetryPreview =
    import.meta.env.DEV &&
    !isNativeApp() &&
    ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname) &&
    Q.has('fixture') &&
    Q.has('privacy-preview')
      ? createTelemetryPreview(homeStorage)
      : undefined;
  if (telemetryPreview) privacyHost.addEventListener('change', telemetryPreview.change);
  // Native telemetry QA: only a `vite build --mode telemetry-qa` bundle in the iOS/Android app; production builds drop this code.
  let telemetryRelease: { app_version?: string; app_build?: number } | undefined;
  let telemetryQaStatus = '';
  const qaBuild = import.meta.env.MODE === 'telemetry-qa';
  // A QA build sends to the QA projects; a release build to the PostHog project its build settings name (none in a stock build).
  const telemetry =
    qaBuild || import.meta.env.PROD
      ? createTelemetryQa({
          environment: qaBuild ? 'beta' : 'production',
          platform: isNativeApp() ? Capacitor.getPlatform() : 'web',
          bundleVersion: __APP_VERSION__,
          release: () => telemetryRelease,
          posthog: qaBuild
            ? { projectToken: import.meta.env.VITE_POSTHOG_QA_PROJECT_TOKEN, region: import.meta.env.VITE_POSTHOG_QA_REGION }
            : { projectToken: import.meta.env.VITE_POSTHOG_PROJECT_TOKEN, region: import.meta.env.VITE_POSTHOG_REGION },
          sentryDsn: qaBuild ? import.meta.env.VITE_SENTRY_QA_DSN : undefined,
          loadSentry: () => import('../adapters/sentry'),
          now: () => performance.now(),
          identity: installationIdentity,
        })
      : undefined;
  /** The QA build's test controls in About: never in a release build. */
  const telemetryQa = qaBuild ? telemetry : undefined;
  /** Native crash reporting: known once the binary answers; a stock binary has no DSN and stays unconfigured. */
  const nativeDiagnostics = createNativeDiagnostics();
  const nativeCrash = { configured: false, on: false };
  /**
   * The one "Share usage and diagnostics" switch. A QA build sends a signal only after an explicit grant, and only to its QA
   * projects; a release build sends what it was built with unless the person turned the switch off (the rollout policy).
   */
  const sharing = createSharingChoice({
    storage: homeStorage,
    allows: (signal, savedChoices) => {
      if (qaBuild) {
        const configured =
          signal === 'feedback_link'
            ? import.meta.env.VITE_REPORT_CHANNEL === 'qa'
            : !!telemetry && (telemetry.state[signal].configured || (signal === 'diagnostics' && nativeCrash.configured));
        return configured && readTelemetryChoice(savedChoices ?? null, TELEMETRY_DISCLOSURE_REVISION) === 'granted';
      }
      return allowsProductionTelemetry(signal, {
        environment: import.meta.env.PROD ? 'production' : 'development',
        platform: supportPlatform(),
        // The WebView's Sentry is QA-only: diagnostics in a release build means native crash reporting.
        ready: { analytics: !!telemetry?.state.analytics.configured, diagnostics: nativeCrash.configured, feedback_link: true },
        savedChoices,
      });
    },
  });
  // Only once the binary has answered: an early "off" would close native reporting started at launch and drop its queued crashes.
  void nativeDiagnostics.status().then(status => {
    if (!status?.configured) return;
    nativeCrash.configured = true;
    const sync = () =>
      void nativeDiagnostics.setEnabled(sharing.allows('diagnostics')).then(running => {
        nativeCrash.on = running;
        refreshAbout();
      });
    sharing.subscribe(sync);
    sync();
  });
  privacyHost.addEventListener('click', event => {
    if (!(event.target as HTMLElement | null)?.closest('[data-sharing-choice="collection"]')) return;
    sharing.set(!sharing.on);
    refreshAbout();
  });
  if (telemetry) {
    window.addEventListener('pagehide', telemetry.leave);
    // Uncaught errors and rejections to PostHog error tracking, while usage sharing is on (telemetry-qa drops them otherwise).
    watchUncaught(window, telemetry.captureException);
    const syncTelemetry = () =>
      void Promise.all((['analytics', 'diagnostics'] as const).map(signal => telemetry.set(signal, sharing.allows(signal)))).then(() => {
        refreshAbout();
        d.syncResponsiveness();
      });
    // Sessions read the native version and build when they start, so start them once the shell has reported both (an OTA
    // install's events then carry the store build it runs on). The integrity plugin gives both; the updater only the version.
    const release = async () => {
      // A shell that never answers must not keep telemetry off: after 3 s, start without the native fields.
      const timeout = new Promise<undefined>(resolve => setTimeout(() => resolve(undefined), 3000));
      const info = await Promise.race([reportReleaseInfo().catch(() => undefined), timeout]);
      if (info) return { app_version: info.app_version, app_build: info.app_build };
      const version = await nativeVersion(OTA?.updater ?? capacitorUpdater);
      return version ? { app_version: version } : undefined;
    };
    void release().then(info => {
      telemetryRelease = info;
      noteFreshBuild(firstLaunchOfBuild(homeStorage, info));
      sharing.subscribe(syncTelemetry);
      syncTelemetry();
    });
  }
  if (telemetryQa) {
    const report = (zh: string, en: string) => {
      telemetryQaStatus = tr(uiLang(), zh, en);
      refreshAbout();
    };
    privacyHost.addEventListener('click', event => {
      const action = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-telemetry-qa-action]')?.dataset.telemetryQaAction;
      if (action === 'crash') {
        void nativeDiagnostics.testCrash().then(ok => ok || report('原生當機回報未開啟', 'Native crash reporting is off'));
        return;
      }
      if (action !== 'error' && action !== 'timing') return;
      const sent = action === 'error' ? telemetryQa.testError() : telemetryQa.testTiming();
      if (!sent) report('診斷資料未開啟', 'Diagnostics are off');
      else if (action === 'error') report('已傳送測試錯誤', 'Test error sent');
      else report('已傳送測試計時', 'Test timing sent');
    });
  }
  /** The switch is offered only with an installation ID, and the feedback link only with a report sheet. */
  const offeredNow = (hasReportSheet: boolean) =>
    installationIdentity.current() ? sharing.offered.filter(signal => signal !== 'feedback_link' || hasReportSheet) : [];
  /** What the switch sends in this build, for About's privacy wording; null where it sends neither usage nor diagnostic data. */
  const telemetryOffered = (hasReportSheet: boolean) => {
    const offered = offeredNow(hasReportSheet),
      analytics = offered.includes('analytics'),
      diagnostics = offered.includes('diagnostics');
    return analytics || diagnostics ? { analytics, diagnostics } : null;
  };
  /**
   * Settings → Privacy: the sharing switch, the QA build's test controls and the local preview. Empty (and the section with it) where the
   * build offers none of them.
   */
  const paintPrivacy = (hasReportSheet: boolean) => {
    const offered = offeredNow(hasReportSheet),
      snap = snapshotFocus(privacyHost); // a repaint (the switch, a QA button, a late native answer) keeps the focused control
    privacyHost.innerHTML =
      (offered.length ? renderSharingChoice(uiLang(), sharing.on, offered) : '') +
      (telemetryQa
        ? renderTelemetryQa(uiLang(), telemetryQa.state, telemetryQaStatus, nativeCrash.configured ? nativeCrash : undefined)
        : '') +
      (telemetryPreview ? renderTelemetryPreview(uiLang(), telemetryPreview.choices) : '');
    if (snap) restoreFocus(privacyHost, snap, () => privacyHost.querySelector<HTMLElement>('[data-focus-key]'));
  };
  return { telemetry, sharing, paintPrivacy, telemetryOffered };
}
