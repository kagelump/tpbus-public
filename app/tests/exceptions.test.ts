import { describe, expect, it, vi } from 'vitest';
import {
  MAX_MESSAGE,
  chunkIds,
  exceptionLimiter,
  exceptionProperties,
  framePath,
  namedFailureProperties,
  parseStack,
  scrubMessage,
} from '../src/measurement/exceptions';
import { watchUncaught } from '../src/app/telemetry-qa';

const v8Stack = `TypeError: Cannot read properties of undefined (reading 'eta')
    at renderRow (https://localhost/assets/index-abc123.js:12:345)
    at async refresh (https://localhost/assets/index-abc123.js:20:5)
    at https://localhost/assets/chunk-9.js?v=2:3:4
    at Array.map (<anonymous>)`;
const jscStack = `renderRow@capacitor://localhost/assets/index-abc123.js:12:345
refresh@capacitor://localhost/assets/index-abc123.js:20:5
@capacitor://localhost/assets/chunk-9.js:3:4
forEach@[native code]`;

describe('exceptions for PostHog error tracking', () => {
  it('parses Android (V8) and iOS (JavaScriptCore) stacks alike, outermost frame first', () => {
    const expected = [
      { platform: 'web:javascript', filename: '/assets/chunk-9.js', function: '?', in_app: true, lineno: 3, colno: 4 },
      { platform: 'web:javascript', filename: '/assets/index-abc123.js', function: 'refresh', in_app: true, lineno: 20, colno: 5 },
      { platform: 'web:javascript', filename: '/assets/index-abc123.js', function: 'renderRow', in_app: true, lineno: 12, colno: 345 },
    ];
    expect(parseStack(v8Stack)).toEqual(expected);
    expect(parseStack(jscStack)).toEqual(expected);
    expect(parseStack(undefined)).toEqual([]);
  });

  it('keeps only the path of a script URL', () => {
    expect(framePath('capacitor://localhost/assets/a.js?x=1#y')).toBe('/assets/a.js');
    expect(framePath('https://localhost')).toBe('/');
  });

  it('scrubs URLs, quoted and non-ASCII text and numbers from messages and caps their length', () => {
    expect(scrubMessage('fetch https://example.com/api?stop=123 failed for 2504231 at 25.0478')).toBe('fetch <url> failed for <n> at <n>');
    expect(scrubMessage('expected 3 items, got 12')).toBe('expected 3 items, got <n>');
    expect(scrubMessage(`Unexpected token '<', "<td>台北車站 307..." is not valid JSON`)).toBe(
      `Unexpected token '<', <q> is not valid JSON`,
    );
    expect(scrubMessage('no stop 台北車站 on route 307')).toBe('no stop <text> on route <n>');
    expect(scrubMessage('x'.repeat(500))).toHaveLength(MAX_MESSAGE);
    expect(scrubMessage(undefined)).toBe('');
  });

  it('never takes a V8 message line for a frame, and marks only the app’s own scripts in-app', () => {
    const frames = parseStack(
      'Error: bad time for stop at 08:15:30\n    at f (capacitor://localhost/a.js:1:2)\n    at g (https://cdn.example.com/lib.js:3:4)',
    );
    expect(frames.map(f => [f.filename, f.in_app])).toEqual([
      ['/lib.js', false],
      ['/a.js', true],
    ]);
  });

  it('shapes a thrown error as PostHog’s $exception does', () => {
    const error = new TypeError("Cannot read properties of undefined (reading 'eta')");
    error.stack = v8Stack;
    const p = exceptionProperties(error, 'onerror');
    expect(p.$exception_level).toBe('error');
    expect(p.$exception_list).toEqual([
      {
        type: 'TypeError',
        value: "Cannot read properties of undefined (reading 'eta')",
        mechanism: { type: 'onerror', handled: false, synthetic: false },
        stacktrace: { type: 'raw', frames: parseStack(v8Stack) },
      },
    ]);
  });

  it('adds the chunk ID a release build registers for each script, and nothing in any other build', () => {
    const index = '0193a5d2-6c1e-7f50-84fe-f808830df2e9',
      chunk = '0193a5d2-6c1e-7f50-84fe-000000000009';
    // What `hog error-tracking inject` puts in each script: its own load-time stack as the key (Android, then iOS).
    const registered = {
      'Error\n    at https://localhost/assets/index-abc123.js:1:77': index,
      '@capacitor://localhost/assets/chunk-9.js:1:88\nmoduleEvaluation@[native code]': chunk,
      'Error\n    at https://localhost/assets/other.js:1:2': 'not an id',
    };
    expect(Object.fromEntries(chunkIds(registered))).toEqual({ '/assets/index-abc123.js': index, '/assets/chunk-9.js': chunk });
    expect(chunkIds(undefined).size).toBe(0);

    const error = new TypeError('x');
    error.stack = v8Stack;
    const g = globalThis as { _posthogChunkIds?: unknown };
    g._posthogChunkIds = registered;
    try {
      const frames = exceptionProperties(error, 'onerror').$exception_list[0]!.stacktrace!.frames;
      expect(frames.map(f => [f.filename, f.chunk_id])).toEqual([
        ['/assets/chunk-9.js', chunk],
        ['/assets/index-abc123.js', index],
        ['/assets/index-abc123.js', index],
      ]);
      // A lazy chunk that loads later is picked up.
      (registered as Record<string, string>)['Error\n    at https://localhost/assets/late.js:1:5'] = chunk;
      expect(chunkIds().get('/assets/late.js')).toBe(chunk);
    } finally {
      delete g._posthogChunkIds;
    }
    expect(exceptionProperties(error, 'onerror').$exception_list[0]!.stacktrace!.frames.every(f => !('chunk_id' in f))).toBe(true);
  });

  it('never sends a rejected plain value, only its kind', () => {
    const p = exceptionProperties({ secret: 'home address' }, 'onunhandledrejection');
    expect(JSON.stringify(p)).not.toContain('home');
    expect(p.$exception_list[0]).toMatchObject({ type: 'NonError', value: 'Non-error value (object)' });
    expect(exceptionProperties('timeout', 'generic').$exception_list[0]).toMatchObject({ type: 'Error', value: 'timeout' });
  });

  it('turns a named failure into its own issue, with an unknown cause counted as other', () => {
    expect(namedFailureProperties('ota_failed', 'verify')).toEqual({
      $exception_list: [{ type: 'ota_failed', value: 'verify', mechanism: { type: 'named_failure', handled: true, synthetic: true } }],
      $exception_level: 'warning',
      $exception_fingerprint: 'ota_failed:verify',
    });
    expect(namedFailureProperties('feed_unavailable', 'nope' as never).$exception_fingerprint).toBe('feed_unavailable:other');
    expect(namedFailureProperties('worker_failed').$exception_fingerprint).toBe('worker_failed:none');
  });

  it('splits a named failure by its source (a city feed or a data file), with an unknown source counted as other', () => {
    expect(namedFailureProperties('feed_unavailable', 'timeout', 'tc')).toEqual({
      $exception_list: [
        { type: 'feed_unavailable', value: 'timeout tc', mechanism: { type: 'named_failure', handled: true, synthetic: true } },
      ],
      $exception_level: 'warning',
      $exception_fingerprint: 'feed_unavailable:timeout:tc',
      failure_source: 'tc',
    });
    expect(namedFailureProperties('static_data_failed', 'fetch', 'nowhere' as never).failure_source).toBe('other');
  });

  it('limits exceptions per kind and per page load', () => {
    const allow = exceptionLimiter(5, 2);
    const a = namedFailureProperties('ota_failed', 'verify'),
      b = namedFailureProperties('ota_failed', 'download');
    expect([allow(a), allow(a), allow(a)]).toEqual([true, true, false]);
    expect([allow(b), allow(b), allow(namedFailureProperties('worker_failed')), allow(namedFailureProperties('storage_failed'))]).toEqual([
      true,
      true,
      true,
      false,
    ]);
  });

  it('reports uncaught errors and rejections but not failed resource loads, until stopped', () => {
    const target = new EventTarget() as unknown as Window;
    const report = vi.fn();
    const stop = watchUncaught(target, report);
    target.dispatchEvent(Object.assign(new Event('error'), { message: 'boom', error: new RangeError('boom') }));
    target.dispatchEvent(new Event('error')); // an <img> that failed to load
    target.dispatchEvent(Object.assign(new Event('unhandledrejection'), { reason: new Error('late') }));
    expect(report.mock.calls.map(([e, m]) => [(e as Error).name, m])).toEqual([
      ['RangeError', 'onerror'],
      ['Error', 'onunhandledrejection'],
    ]);
    stop();
    target.dispatchEvent(Object.assign(new Event('error'), { message: 'again', error: new Error('again') }));
    expect(report).toHaveBeenCalledTimes(2);
  });
});
