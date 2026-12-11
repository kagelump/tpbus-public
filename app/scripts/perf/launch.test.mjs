import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkBudget, launchMetrics, summarizeLaunches } from './launch-metrics.mjs';
import { checkLaunchBundle, launchFiles } from './launch-bundle.mjs';

const line = (t, label) => [t, `[tpbus:t] 00:00:00.000 main+${t}ms ${label}`];

test('a launch: each step from its timing line, and the blocking before the stop data was applied', () => {
  const m = launchMetrics({
    lines: [
      line(200, 'boot start navMs=200'),
      line(900, 'map shown took=400ms'),
      line(1000, 'boot: data.init returned took=800ms source=seed'),
      line(1040, 'setIndex took=30ms'),
      line(1500, 'map: base source settled took=1000ms tiles=2'),
    ],
    tasks: [
      [300, 150],
      [950, 80],
      [1100, 300],
      [4500, 500],
    ],
    firstTileAsked: 640.4,
  });
  assert.deepEqual(m, {
    bootStart: 200,
    mapShown: 900,
    dataReady: 1000,
    dataApplied: 1040,
    firstTileAsked: 640,
    baseSettled: 1500,
    longTasks: 2,
    longestTaskMs: 150,
    blockedMs: 130,
    blockedFirst4sMs: 380,
    longestFirst4sMs: 300,
    blockedAfterShownMs: 30,
  });
  assert.equal(launchMetrics({ lines: [], tasks: [], firstTileAsked: null }).dataApplied, null);
});

test('medians over runs, and a budget a missing step fails', () => {
  assert.deepEqual(
    summarizeLaunches([
      { a: 1, b: null },
      { a: 3, b: 5 },
      { a: 2, b: 7 },
    ]),
    { a: 2, b: 6 },
  );
  assert.deepEqual(checkBudget({ a: 2, b: null, c: 9 }, { a: 2, b: 10, c: 5 }), [
    { metric: 'b', value: null, limit: 10 },
    { metric: 'c', value: 9, limit: 5 },
  ]);
});

test('the launch files of a built index.html, and the bundle budget', () => {
  const html = `<link rel="icon" href="/favicon.png" /><script type="module" crossorigin src="/assets/index-A.js"></script>
    <link rel="modulepreload" crossorigin href="/assets/map-gl-B.js"><link rel="stylesheet" crossorigin href="/assets/index-C.css">`;
  const files = launchFiles(html);
  assert.deepEqual(files, { scripts: ['/assets/index-A.js', '/assets/map-gl-B.js'], styles: ['/assets/index-C.css'] });
  const sizes = { '/assets/index-A.js': 600, '/assets/map-gl-B.js': 500, '/assets/index-C.css': 50 };
  assert.deepEqual(
    checkLaunchBundle(files, f => sizes[f], { scriptBytes: 1000, styleBytes: 100, notAtLaunch: ['map-gl', 'gl-renderer'] }),
    [
      { what: 'launch script bytes', value: 1100, limit: 1000 },
      { what: '/assets/map-gl-B.js loads at launch', value: '/assets/map-gl-B.js', limit: 'a lazy chunk' },
    ],
  );
  assert.deepEqual(
    checkLaunchBundle({ scripts: ['/assets/index-A.js'], styles: [] }, f => sizes[f], {
      scriptBytes: 1000,
      styleBytes: 100,
      notAtLaunch: ['map-gl'],
    }),
    [],
  );
});
