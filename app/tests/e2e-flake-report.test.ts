import { describe, expect, it } from 'vitest';
// @ts-expect-error The standalone Node e2e runner is plain JavaScript.
import { flakeCounts, flakeMarkdown, incomplete } from '../e2e/flake-report.mjs';
// @ts-expect-error The standalone Node e2e runner is plain JavaScript.
import { allowedPageError } from '../e2e/page-errors-allowed.mjs';

const run = (...flows: [string, 'pass' | 'fail' | 'skipped', string?][]) => ({
  flows: flows.map(([name, status, why]) => ({ name, status, attempts: [{ ok: status !== 'fail', ...(why ? { why } : {}) }] })),
});

describe('nightly flake report', () => {
  it('lists flows that failed in some runs as flaky and in every run as broken, worst first', () => {
    const counts = flakeCounts([
      run(['a', 'pass'], ['b', 'fail', 'Error: x'], ['c', 'fail', 'Error: y']),
      run(['a', 'pass'], ['b', 'pass'], ['c', 'fail', 'Error: y']),
      run(['a', 'pass'], ['b', 'pass'], ['c', 'fail', 'Error: z'], ['d', 'skipped']),
    ]);
    expect(counts).toEqual([
      { name: 'c', runs: 3, failed: 3, reasons: ['Error: y', 'Error: z'] },
      { name: 'b', runs: 3, failed: 1, reasons: ['Error: x'] },
    ]);
    const md = flakeMarkdown(counts, 3);
    expect(md).toContain('| c | BROKEN | 3 of 3 | Error: y |');
    expect(md).toContain('| b | flaky | 1 of 3 | Error: x |');
  });

  it('says so when every flow passed', () => {
    expect(flakeMarkdown(flakeCounts([run(['a', 'pass'])]), 3)).toMatch(/every flow that ran passed in all 3/);
  });

  it('never reads flows that did not run as a pass', () => {
    expect(incomplete([run(['a', 'pass'])], 1)).toEqual([]);
    expect(incomplete([run(['a', 'pass'])], 3)).toEqual(['2 of 3 flow runs left no summary (the job failed before or during the run)']);
    expect(incomplete([{ shard: '1/6', error: 'dev server did not start', flows: [] }], 1)).toEqual([
      'shard 1/6: ended early: dev server did not start',
      'no flow ran',
    ]);
    expect(
      incomplete(
        [
          {
            shard: '2/6',
            flows: [
              { name: 'x', status: 'interrupted' },
              { name: 'y', status: 'pass' },
            ],
          },
        ],
        1,
      ),
    ).toEqual(['shard 2/6: interrupted: x']);
    expect(flakeMarkdown([], 3, ['no flow ran'])).toMatch(/Not every flow ran/);
  });
});

describe('page errors a flow expects', () => {
  it('matches only the named flow and pattern', () => {
    const allowed = [{ flow: 'data-failures', pattern: /^TypeError: boom/, why: 'test' }];
    expect(allowedPageError('data-failures', 'TypeError: boom here', allowed)).toBe(true);
    expect(allowedPageError('smoke', 'TypeError: boom here', allowed)).toBe(false);
    expect(allowedPageError('data-failures', 'RangeError: other', allowed)).toBe(false);
  });
});
