// Cold start with no stop data: the worker found no cache, could not read the bundled seed and could not reach the live feeds.
// Without stop data the app has nothing to show, so instead of a lasting splash or an empty map it says so, with a retry that runs
// the data worker's init again (cache → seed → live). The rider can also just reconnect: going online retries on its own.
import { tr, type Lang } from '../core/i18n';
import { mascotSvg } from './mascot';

/** The panel's HTML; `busy` while a retry is running (the button is disabled and says so). */
export function renderStartupError(lang: Lang, busy: boolean): string {
  const msg = tr(lang, '無法載入站牌資料，請連線後重試', "Couldn't load stop data; connect and try again");
  const btn = busy ? tr(lang, '重試中…', 'Retrying…') : tr(lang, '重試', 'Retry');
  return (
    `<div class="startup-error-card">${mascotSvg('sorry')}<p id="startup-error-msg">${msg}</p>` +
    `<button type="button" data-startup-retry${busy ? ' disabled aria-busy="true"' : ''}>${btn}</button></div>`
  );
}

export interface StartupErrorDeps<T> {
  /** Where the panel goes (the app passes document.body). */
  host: HTMLElement;
  lang(): Lang;
  /** Runs the data load again; its rejection shows the panel again. */
  retry(): Promise<T>;
  /** Each failed attempt (for the log). */
  onError?(e: unknown): void;
  /** Where `online` is listened for; the app's window. */
  events?: Pick<EventTarget, 'addEventListener' | 'removeEventListener'>;
}

/**
 * Resolves with the first attempt that loads: `first`, else a retry. While attempts fail, a full-screen panel (above the splash) says
 * the stop data could not be loaded and offers a retry; it is removed when an attempt succeeds. Never rejects.
 */
export function loadWithRetry<T>(first: Promise<T>, deps: StartupErrorDeps<T>): Promise<T> {
  const events = deps.events ?? globalThis;
  return new Promise<T>(resolve => {
    let panel: HTMLElement | null = null,
      busy = false;
    const paint = () => {
      if (!panel) {
        panel = document.createElement('div');
        panel.id = 'startup-error';
        panel.setAttribute('role', 'alertdialog');
        panel.setAttribute('aria-labelledby', 'startup-error-msg');
        panel.addEventListener('click', e => {
          if ((e.target as HTMLElement).closest('[data-startup-retry]')) attempt(deps.retry);
        });
        deps.host.appendChild(panel);
      }
      panel.innerHTML = renderStartupError(deps.lang(), busy);
    };
    const onOnline = () => {
      if (panel && !busy) attempt(deps.retry);
    };
    const succeed = (v: T) => {
      events.removeEventListener('online', onOnline);
      panel?.remove();
      panel = null;
      resolve(v);
    };
    const fail = (e: unknown) => {
      deps.onError?.(e);
      busy = false;
      paint();
      panel?.querySelector<HTMLButtonElement>('[data-startup-retry]')?.focus();
    };
    function attempt(run: () => Promise<T>) {
      if (busy) return;
      busy = true;
      if (panel) paint();
      let p: Promise<T>;
      try {
        p = run();
      } catch (e) {
        p = Promise.reject(e);
      }
      p.then(succeed, fail);
    }
    events.addEventListener('online', onOnline);
    attempt(() => first);
  });
}
