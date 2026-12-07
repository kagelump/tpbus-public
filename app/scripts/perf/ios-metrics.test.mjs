import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readTable, processOf, traceStartMs } from './xctrace.mjs';
import { samplesByPid, classify, cpuAt, phasesFrom, phaseCpu, summarize, formatSummary, simProcesses } from './ios-metrics.mjs';

// The shape `xctrace export` writes for activity-monitor-process-live: ids on first use (nested ones too), refs after, sentinels for empty cells.
const row = (t, proc, pid, cpu, ids) =>
  `<row>${ids.t ? `<start-time id="${ids.t}" fmt="x">${t}</start-time>` : `<start-time ref="${ids.tr}"/>`}` +
  `${ids.p ? `<process id="${ids.p}" fmt="${proc} (${pid})"><pid id="${ids.p}p" fmt="${pid}">${pid}</pid></process>` : `<process ref="${ids.pr}"/>`}` +
  `<sentinel/><duration-on-core id="${ids.c}" fmt="x">${cpu}</duration-on-core></row>`;
const xml = `<?xml version="1.0"?>
<trace-query-result><node xpath='x'><schema name="activity-monitor-process-live">
<col><mnemonic>start</mnemonic></col><col><mnemonic>process</mnemonic></col><col><mnemonic>cpu-percent</mnemonic></col><col><mnemonic>cpu-total</mnemonic></col>
</schema>
${row(0, 'backboardd', 10, 0, { t: 't0', p: 'bb', c: 'c1' })}
${row(0, 'App', 20, 5e9, { tr: 't0', p: 'oldapp', c: 'c2' })}
${row(1e9, 'backboardd', 10, 0.1e9, { t: 't1', pr: 'bb', c: 'c3' })}
${row(1e9, 'App', 30, 0, { tr: 't1', p: 'app', c: 'c4' })}
${row(1e9, 'com.apple.WebKit.WebContent', 31, 0, { tr: 't1', p: 'wc', c: 'c5' })}
${row(3e9, 'App', 30, 1e9, { t: 't3', pr: 'app', c: 'c6' })}
${row(3e9, 'com.apple.WebKit.WebContent', 31, 2e9, { tr: 't3', pr: 'wc', c: 'c7' })}
${row(3e9, 'backboardd', 10, 0.5e9, { tr: 't3', pr: 'bb', c: 'c8' })}
</node></trace-query-result>`;

test('reads an xctrace table, resolving refs including nested ids', () => {
  const t = readTable(xml);
  assert.deepEqual(t.columns, ['start', 'process', 'cpu-percent', 'cpu-total']);
  assert.equal(t.rows.length, 8);
  assert.equal(t.rows[2].start.value, 1e9);
  assert.deepEqual(processOf(t.rows[2].process), { name: 'backboardd', pid: 10 });
  assert.equal(t.rows[0]['cpu-percent'], null);
});

test('reads the recording start from the toc', () => {
  assert.equal(
    traceStartMs('<run><info><target><start-date>2026-11-28T10:05:08.597+08:00</start-date>'),
    Date.parse('2026-11-28T02:05:08.597Z'),
  );
});

test("the app's processes are the ones that appear after the first sample", () => {
  const by = samplesByPid(readTable(xml));
  assert.deepEqual(classify(by), { app: [30], webcontent: [31], gpu: [], networking: [], backboardd: [10] });
});

test('cumulative CPU is interpolated between samples, zero before a process exists', () => {
  const pts = [
    { t: 1e9, cpu: 0 },
    { t: 3e9, cpu: 1e9 },
  ];
  assert.equal(cpuAt(pts, 0), 0);
  assert.equal(cpuAt(pts, 2e9), 0.5e9);
  assert.equal(cpuAt(pts, 5e9), 1e9);
});

test('phases pair start and end markers; CPU is cores busy over the trimmed phase', () => {
  const m = (event, fields) => ({ event, fields });
  const phases = phasesFrom([
    m('run-start', { t: 0 }),
    m('phase-start', { t: 1000, scenario: 'g', pass: 0, warmup: 'false', phase: 'idle' }),
    m('phase-end', { t: 3000, scenario: 'g', pass: 0, warmup: 'false', phase: 'idle', renders: 7 }),
  ]);
  assert.deepEqual(phases, [{ scenario: 'g', pass: 0, warmup: false, phase: 'idle', startMs: 1000, endMs: 3000, renders: 7 }]);
  const by = samplesByPid(readTable(xml));
  const [r] = phaseCpu(by, classify(by), phases, 0, { trimMs: 0 });
  assert.equal(r.wallMs, 2000);
  assert.equal(r.cores.app, 0.5); // 1 s of CPU over 2 s
  assert.equal(r.cores.webcontent, 1);
  assert.equal(r.cores.appTotal, 1.5);
  assert.equal(r.cores.backboardd, 0.2);
  const [s] = summarize([r, { ...r, pass: 1, cores: { ...r.cores, app: 1.5 } }, { ...r, warmup: true, cores: { ...r.cores, app: 9 } }]);
  assert.equal(s.passes, 2);
  assert.equal(s.cores.app, 1); // median of the measured passes, warm-up left out
  assert.equal(r.cores.withRender, 1.7);
  assert.match(formatSummary([s]), /g\/idle\s+170\.0\s+150\.0\s+100\.0/);
});

test("on a simulator, Mac apps' WebKit processes with the same names are left out", () => {
  const e = (pid, name, resp, t) => [
    pid,
    { pid, name, responsible: { name: resp, pid: resp === 'launchd_sim' ? 9 : 77 }, points: [{ t, cpu: 0 }] },
  ];
  const by = new Map([
    e(1, 'backboardd', 'launchd_sim', 0),
    e(2, 'App', 'launchd_sim', 5),
    e(3, 'com.apple.WebKit.GPU', 'launchd_sim', 5),
    e(4, 'com.apple.WebKit.GPU', 'SomeMacApp', 9),
  ]);
  assert.deepEqual(classify(by), { app: [2], webcontent: [], gpu: [3], networking: [], backboardd: [1] });
});

test('another app (the native map bound) is classified by its own process name, with no WebKit processes', () => {
  const e = (pid, name, t) => [pid, { pid, name, responsible: { name: 'launchd_sim', pid: 9 }, points: [{ t, cpu: 0 }] }];
  const by = new Map([e(1, 'backboardd', 0), e(2, 'App', 0), e(3, 'NativeMapBound', 5), e(4, 'App', 5)]);
  assert.deepEqual(classify(by, { appName: 'NativeMapBound' }), { app: [3], webcontent: [], gpu: [], networking: [], backboardd: [1] });
  assert.deepEqual(classify(by).app, [4]);
});

test("a simulator's app process is found by its name; WebKit processes only count after the Capacitor app", () => {
  const dev = '/Users/x/Library/Developer/CoreSimulator/Devices/U1/data/Containers/Bundle/Application/AAA';
  const rt =
    '/Library/Developer/CoreSimulator/Volumes/iOS_22D8/Library/Developer/CoreSimulator/Profiles/Runtimes/iOS 18.3.simruntime/Contents';
  const ps = [
    `  100 ${rt}/Resources/RuntimeRoot/usr/libexec/backboardd`,
    `  200 ${dev}/App.app/App`,
    `  210 ${rt}/Resources/RuntimeRoot/System/Library/Frameworks/WebKit.framework/XPCServices/com.apple.WebKit.WebContent.xpc/com.apple.WebKit.WebContent`,
    `  300 ${dev}/NativeMapBound.app/NativeMapBound`,
    `  400 /Users/x/Library/Developer/CoreSimulator/Devices/U2/data/NativeMapBound.app/NativeMapBound`,
  ].join('\n');
  assert.deepEqual(simProcesses(ps, 'U1'), { app: [200], webcontent: [210], gpu: [], networking: [], backboardd: [100] });
  assert.deepEqual(simProcesses(ps, 'U1', 'NativeMapBound'), { app: [300], webcontent: [], gpu: [], networking: [], backboardd: [100] });
});

test('an app with no WebView counts no WebKit process, even a fresh one sharing launchd', () => {
  const e = (pid, name, t) => [pid, { pid, name, responsible: { name: 'launchd', pid: 1 }, points: [{ t, cpu: 0 }] }];
  const by = new Map([e(1, 'backboardd', 0), e(2, 'NativeMapBound', 5), e(3, 'com.apple.WebKit.WebContent', 9)]);
  assert.deepEqual(classify(by, { appName: 'NativeMapBound', webkit: false }), {
    app: [2],
    webcontent: [],
    gpu: [],
    networking: [],
    backboardd: [1],
  });
});

test("a map-off phase's WebGL count is kept with the phase", () => {
  const m = (event, fields) => ({ event, fields });
  const at = { scenario: 'b', pass: 1, phase: 'map-pan', warmup: 'false' };
  assert.equal(phasesFrom([m('phase-start', { t: 0, ...at }), m('phase-end', { t: 10, ...at, renders: 5, gl: 0 })])[0].gl, 0);
  assert.equal('gl' in phasesFrom([m('phase-start', { t: 0, ...at }), m('phase-end', { t: 10, ...at, renders: 5 })])[0], false);
});
