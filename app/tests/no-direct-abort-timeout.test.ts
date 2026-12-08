// #601: every network timeout goes through platform/timeout-signal's `timeoutSignal`, which falls back to a timer on a WebView without
// `AbortSignal.timeout` (there a direct call throws, sometimes outside any catch). This scan keeps a new direct call from coming back.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC = fileURLToPath(new URL('../src', import.meta.url));
function* files(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) yield* files(path);
    else if (/\.(ts|mts|js|mjs)$/.test(name)) yield path;
  }
}

describe('network timeouts', () => {
  it('no app source calls AbortSignal.timeout directly (only platform/timeout-signal.ts)', () => {
    const offenders = [...files(SRC)]
      .filter(f => !f.endsWith(join('platform', 'timeout-signal.ts')))
      .filter(f => /AbortSignal\.timeout\s*\(/.test(readFileSync(f, 'utf8').replace(/\/\/.*$|\/\*[\s\S]*?\*\//gm, '')))
      .map(f => relative(SRC, f));
    expect(offenders).toEqual([]);
  });
});
