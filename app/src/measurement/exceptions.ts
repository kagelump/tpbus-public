// Exceptions for PostHog error tracking: uncaught errors, unhandled rejections and the app's named failures (observability ERROR_CAUSES),
// shaped as the `$exception` event PostHog's own SDK sends, so they count against the error-tracking allowance, not product analytics,
// and PostHog groups them into issues and can resolve their frames with source maps. Ryan chose this over custom error events
// (2026-12-15). A message keeps the error's own ASCII words but never a URL, quoted or non-ASCII text, a number of 2+ digits or more than MAX_MESSAGE characters, and a
// frame keeps only the script's path, function, line and column, plus the script's chunk ID in a release build (chunkIds).
import { ERROR_CAUSES, type ErrorArgs, type ErrorCode } from '../observability';
import { failureSource } from './failures';

export interface ExceptionFrame {
  readonly platform: 'web:javascript';
  readonly filename: string;
  readonly function: string;
  readonly in_app: boolean;
  readonly lineno?: number;
  readonly colno?: number;
  /** The build's ID for this script (chunkIds), which PostHog matches to the source map the release scripts uploaded. */
  readonly chunk_id?: string;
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
  /** A named failure's source (observability `FAILURE_SOURCES`): which city's feed or which data file. */
  readonly failure_source?: string;
}

export type ExceptionMechanism = 'onerror' | 'onunhandledrejection' | 'generic';

export const MAX_MESSAGE = 200;
export const MAX_FRAMES = 30;
/** At most this many exceptions in one page load, and this many of any one kind (type and message, or named code and cause). */
export const MAX_EXCEPTIONS = 20;
export const MAX_PER_KIND = 3;

/**
 * An error's own words without what could name a place, a route or a search: URLs, quoted text (a JSON parse error quotes the
 * response), non-ASCII text (stop and place names are Chinese), numbers of 2 or more digits (route numbers, ids, coordinates) and
 * excess length. Engine messages ("x is not a function", "Load failed") are ASCII and keep their shape.
 */
export function scrubMessage(text: unknown): string {
  const s = typeof text === 'string' ? text : '';
  const scrubbed = s
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, '<url>')
    .replace(/"[^"]*"?|“[^”]*”?|「[^」]*」?/g, '<q>')
    .replace(/[^\s -~]+(?:\s+[^\s -~]+)*/g, '<text>')
    .replace(/\d+(?:\.\d+)?/g, digits => (digits.replace('.', '').length >= 2 ? '<n>' : digits));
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
const OWN = /^(?:capacitor:\/\/localhost|https?:\/\/localhost(?::\d+)?)\//i;
const JSC = /^\s*(?:([^@]*)@)?(.+?):(\d+):(\d+)\s*$/;

/** Frames of an `Error.stack`, outermost first and the throwing frame last, as PostHog's raw stack traces expect. */
export function parseStack(stack: unknown): ExceptionFrame[] {
  if (typeof stack !== 'string') return [];
  const frames: ExceptionFrame[] = [];
  // A V8 stack opens with "Name: message", which is not a frame even when the message ends in ":1:2".
  const v8 = /^\s+at /m.test(stack);
  for (const line of stack.split('\n')) {
    const m = v8 ? V8.exec(line) : line.includes('@') || /:\d+:\d+\s*$/.test(line) ? JSC.exec(line) : null;
    if (!m) continue;
    const [, fn, url = '', lineno, colno] = m;
    if (!url || url === '<anonymous>' || url.startsWith('native')) continue;
    const filename = framePath(url).slice(0, 200);
    frames.push({
      platform: 'web:javascript',
      filename,
      function: fn && fn !== '<anonymous>' ? fn.slice(0, 100) : '?',
      // The app's own bundle (served from the app's local host); a WebView's injected script, an extension or a CDN is not ours.
      in_app: OWN.test(url),
      lineno: Number(lineno),
      colno: Number(colno),
    });
    if (frames.length >= MAX_FRAMES) break;
  }
  return frames.reverse();
}

const CHUNK_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
let chunkCache: { registered: object; size: number; ids: ReadonlyMap<string, string> } | undefined;

/**
 * Each script's chunk ID, by its frame path. A release build (store or OTA) has `hog error-tracking inject` run over it by the private
 * release scripts: every script then registers `globalThis._posthogChunkIds[new Error().stack] = <id>` as it loads, and the same ID
 * goes with its uploaded source map, so PostHog can turn a minified frame back into the source line. The key is a stack taken inside
 * that script, so its throwing frame names the script. Any other build registers nothing: frames go without an ID, as before.
 */
export function chunkIds(
  registered: unknown = (globalThis as { _posthogChunkIds?: unknown })._posthogChunkIds,
): ReadonlyMap<string, string> {
  if (!registered || typeof registered !== 'object') return new Map();
  const size = Object.keys(registered).length;
  // Scripts register once each, as they load: the map only changes when a new one (a lazy chunk) has loaded.
  if (chunkCache?.registered === registered && chunkCache.size === size) return chunkCache.ids;
  const ids = new Map<string, string>();
  for (const [stack, id] of Object.entries(registered as Record<string, unknown>)) {
    if (typeof id !== 'string' || !CHUNK_ID.test(id)) continue;
    const own = parseStack(stack).at(-1);
    if (own) ids.set(own.filename, id);
  }
  chunkCache = { registered, size, ids };
  return ids;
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
  const ids = chunkIds();
  const frames = parseStack(stack).map(f => {
    const chunk_id = ids.get(f.filename);
    return chunk_id ? { ...f, chunk_id } : f;
  });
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
export function namedFailureProperties(...[code, cause, source]: ErrorArgs): ExceptionProperties {
  const known: ErrorCode = typeof code === 'string' && Object.hasOwn(ERROR_CAUSES, code) ? code : 'unclassified';
  const causes: readonly string[] = ERROR_CAUSES[known];
  const why = cause !== undefined && causes.includes(cause) ? cause : cause === undefined ? 'none' : 'other';
  // A source splits the issue (one per city's feed), and its own per-kind limit applies to each.
  const where = source === undefined ? null : failureSource(source);
  return {
    $exception_list: [
      { type: known, value: where ? `${why} ${where}` : why, mechanism: { type: 'named_failure', handled: true, synthetic: true } },
    ],
    $exception_level: 'warning',
    $exception_fingerprint: where ? `${known}:${why}:${where}` : `${known}:${why}`,
    ...(where ? { failure_source: where } : {}),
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
