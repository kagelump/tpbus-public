// Exceptions for PostHog error tracking: uncaught errors, unhandled rejections and the app's named failures (observability ERROR_CAUSES),
// shaped as the `$exception` event PostHog's own SDK sends, so they count against the error-tracking allowance, not product analytics,
// and PostHog groups them into issues and can resolve their frames with source maps. Ryan chose this over custom error events
// (2026-12-15). A message keeps the error's own words but never a URL, a long number or more than MAX_MESSAGE characters, and a
// frame keeps only the script's path, function, line and column.
import { ERROR_CAUSES, type ErrorCause, type ErrorCode } from '../observability';

export interface ExceptionFrame {
  readonly platform: 'web:javascript';
  readonly filename: string;
  readonly function: string;
  readonly in_app: boolean;
  readonly lineno?: number;
  readonly colno?: number;
}

export interface ExceptionProperties {
  readonly $exception_list: readonly {
    readonly type: string;
    readonly value: string;
    readonly mechanism: { readonly type: string; readonly handled: boolean; readonly synthetic: boolean };
    readonly stacktrace?: { readonly type: 'raw'; readonly frames: readonly ExceptionFrame[] };
  }[];
  readonly $exception_level: 'error' | 'warning';
  readonly $exception_fingerprint?: string;
}

export type ExceptionMechanism = 'onerror' | 'onunhandledrejection' | 'generic';

export const MAX_MESSAGE = 200;
export const MAX_FRAMES = 30;
/** At most this many exceptions in one page load, and this many of any one kind (type and message, or named code and cause). */
export const MAX_EXCEPTIONS = 20;
export const MAX_PER_KIND = 3;

/** An error's own words without what could identify a person or a place: URLs, long numbers (ids, coordinates) and excess length. */
export function scrubMessage(text: unknown): string {
  const s = typeof text === 'string' ? text : '';
  const scrubbed = s
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, '<url>')
    .replace(/\d+(?:\.\d+)?/g, digits => (digits.replace('.', '').length >= 4 ? '<n>' : digits));
  return scrubbed.length > MAX_MESSAGE ? `${scrubbed.slice(0, MAX_MESSAGE - 1)}…` : scrubbed;
}

/** A script URL as its path: the app's own scheme and host (capacitor://localhost, https://localhost) differ by platform, not by code. */
export function framePath(url: string): string {
  const bare = url.replace(/[?#].*$/, '');
  const m = /^[a-z][a-z0-9+.-]*:\/\/[^/]*(\/.*)?$/i.exec(bare);
  return m ? (m[1] ?? '/') : bare;
}

// V8 (Android WebView): "    at fn (url:1:2)", "    at url:1:2", "    at async fn (url:1:2)". JavaScriptCore (iOS): "fn@url:1:2", "url:1:2".
const V8 = /^\s*at (?:(?:async )?(.+?) \()?(.+?):(\d+):(\d+)\)?\s*$/;
const JSC = /^\s*(?:([^@]*)@)?(.+?):(\d+):(\d+)\s*$/;

/** Frames of an `Error.stack`, outermost first and the throwing frame last, as PostHog's raw stack traces expect. */
export function parseStack(stack: unknown): ExceptionFrame[] {
  if (typeof stack !== 'string') return [];
  const frames: ExceptionFrame[] = [];
  for (const line of stack.split('\n')) {
    const m = V8.exec(line) ?? (line.includes('@') || /:\d+:\d+\s*$/.test(line) ? JSC.exec(line) : null);
    if (!m) continue;
    const [, fn, url = '', lineno, colno] = m;
    if (!url || url === '<anonymous>' || url.startsWith('native')) continue;
    const filename = framePath(url);
    frames.push({
      platform: 'web:javascript',
      filename,
      function: fn && fn !== '<anonymous>' ? fn.slice(0, 100) : '?',
      // The app's own bundle; a WebView's injected script or an extension is not ours.
      in_app: filename.startsWith('/'),
      lineno: Number(lineno),
      colno: Number(colno),
    });
    if (frames.length >= MAX_FRAMES) break;
  }
  return frames.reverse();
}

function errorParts(error: unknown): { type: string; value: string; stack?: string } {
  if (error instanceof Error) return { type: error.name || 'Error', value: error.message, stack: error.stack };
  if (typeof error === 'string') return { type: 'Error', value: error };
  if (error && typeof error === 'object' && typeof (error as { message?: unknown }).message === 'string') {
    const e = error as { name?: unknown; message: string; stack?: unknown };
    return {
      type: typeof e.name === 'string' && e.name ? e.name : 'Error',
      value: e.message,
      stack: typeof e.stack === 'string' ? e.stack : undefined,
    };
  }
  // A rejection with a plain value: only its kind, never the value itself.
  return { type: 'NonError', value: `Non-error value (${error === null ? 'null' : typeof error})` };
}

/** `$exception` properties for a thrown value. */
export function exceptionProperties(error: unknown, mechanism: ExceptionMechanism, handled = mechanism === 'generic'): ExceptionProperties {
  const { type, value, stack } = errorParts(error);
  const frames = parseStack(stack);
  return {
    $exception_list: [
      {
        type: type.slice(0, 100),
        value: scrubMessage(value),
        mechanism: { type: mechanism, handled, synthetic: false },
        ...(frames.length ? { stacktrace: { type: 'raw' as const, frames } } : {}),
      },
    ],
    $exception_level: 'error',
  };
}

/** `$exception` properties for a named failure: its code is the type, its cause the message, and the two its issue. */
export function namedFailureProperties<C extends ErrorCode>(code: C, cause?: ErrorCause<C>): ExceptionProperties {
  const known = Object.hasOwn(ERROR_CAUSES, code) ? code : 'unclassified';
  const causes: readonly string[] = ERROR_CAUSES[known];
  const why = cause !== undefined && causes.includes(cause) ? cause : cause === undefined ? 'none' : 'other';
  return {
    $exception_list: [{ type: known, value: why, mechanism: { type: 'named_failure', handled: true, synthetic: true } }],
    $exception_level: 'warning',
    $exception_fingerprint: `${known}:${why}`,
  };
}

/** The kind an exception counts against for `MAX_PER_KIND`. */
export function exceptionKind(p: ExceptionProperties): string {
  const first = p.$exception_list[0];
  return p.$exception_fingerprint ?? `${first?.type}:${first?.value}`;
}

/** Page-load limits, so one broken loop or a failing feed cannot spend the allowance. */
export function exceptionLimiter(total = MAX_EXCEPTIONS, perKind = MAX_PER_KIND) {
  let sent = 0;
  const kinds = new Map<string, number>();
  return (p: ExceptionProperties): boolean => {
    const kind = exceptionKind(p),
      seen = kinds.get(kind) ?? 0;
    if (sent >= total || seen >= perKind) return false;
    sent++;
    kinds.set(kind, seen + 1);
    return true;
  };
}

/**
 * Reports uncaught errors and unhandled rejections on `target` (the window) until `stop`. A failed resource load (an image, a script
 * tag) is not an exception and is ignored. The reporter must never throw into the page's own error handling.
 */
export function watchUncaught(target: Pick<Window, 'addEventListener' | 'removeEventListener'>, report: (p: ExceptionProperties) => void) {
  const safe = (build: () => ExceptionProperties) => {
    try {
      report(build());
    } catch {
      // telemetry only
    }
  };
  const onError = (event: Event) => {
    const e = event as ErrorEvent;
    if (!('message' in e) && !('error' in e)) return; // a resource that failed to load
    safe(() => exceptionProperties(e.error ?? { name: 'Error', message: e.message }, 'onerror'));
  };
  const onRejection = (event: Event) => safe(() => exceptionProperties((event as PromiseRejectionEvent).reason, 'onunhandledrejection'));
  target.addEventListener('error', onError);
  target.addEventListener('unhandledrejection', onRejection);
  return () => {
    target.removeEventListener('error', onError);
    target.removeEventListener('unhandledrejection', onRejection);
  };
}
