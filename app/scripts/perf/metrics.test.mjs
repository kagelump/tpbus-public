import { test } from 'node:test';
import assert from 'node:assert/strict';
import { quantile, summarizeSample, summarizeRuns } from './metrics.mjs';
import { parseOptions } from './options.mjs';

test('phase metrics retain the gap caused by deferred work at settlement', () => {
  const sample = summarizeSample(
    {
      scenario: 'open',
      firstFrameMs: 10,
      settledMs: 30,
      cardsReadyMs: null,
      frames: [20, 80, 10],
      frameTimes: [10, 30, 110, 120],
      longTasks: [
        { start: 25, duration: 60 },
        { start: 35, duration: 55 },
      ],
      instrumentation: {
        diagnostics: [
          { kind: 'reloadSource', startMs: 30, ms: 2, detail: 'lanes' },
          { kind: 'reloadSource', startMs: 40, ms: 3, detail: 'lanes' },
        ],
      },
    },
    16.67,
  );
  assert.equal(sample.phases.motion.frameP95Ms, 20);
  assert.equal(sample.phases.post.frameMaxMs, 80);
  assert.equal(sample.phases.post.longTaskCount, 1);
  assert.deepEqual(sample.phases.post.rendering.reloadSource, { count: 2, totalMs: 5, maxMs: 3, sources: { lanes: 2 } });
  assert.equal(sample.phases.motion.rendering.reloadSource, undefined);
  assert.equal(summarizeRuns([sample]).open.cardsReadyMs.median, null);
});

test('run summaries use per-run statistics, not pooled intervals', () => {
  const make = frames =>
    summarizeSample(
      {
        scenario: 'open',
        firstFrameMs: 1,
        settledMs: 10000,
        cardsReadyMs: 10,
        frames,
        frameTimes: [1, ...frames.map((_, i) => i + 2)],
        longTasks: [],
      },
      16.67,
    );
  const summary = summarizeRuns([make([10, 20]), make(Array(30).fill(100))]);
  assert.equal(summary.open.phases.motion.frameP95Ms.median, 60);
  assert.equal(summary.open.phases.post.frameMaxMs.median, null);
  assert.equal(quantile([], 0.95), null);
  assert.equal(quantile([1, 2, 3, 4], 0.5), 2.5);
});

test('CLI rejects invalid measurements before starting a browser', () => {
  for (const args of [
    ['--iterations', '0'],
    ['--warmup', '1.5'],
    ['--cpu', 'NaN'],
    ['--cpu', 'Infinity'],
    ['--dpr', '0'],
    ['--experiment', 'missing'],
    ['--experiment', 'decor-after'], // retired in step 3.7
    ['--observe-ms', '60000'],
    ['--url', 'file:///tmp/app.html'],
    ['--freeze-global-state', '--experiment', 'overlays-after'],
  ])
    assert.throws(() => parseOptions(args), undefined, args.join(' '));
  const options = parseOptions(['--scenario', 'open', '--experiment', 'overlays-after', '--observe-ms', '0']);
  assert.equal(options.instrument, true);
  assert.equal(options.observeMs, 0);
  assert.equal(parseOptions(['--scenario', 'open', '--freeze-global-state']).experiment, 'theme-frozen');
});
