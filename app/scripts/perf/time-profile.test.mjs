import { test } from 'node:test';
import assert from 'node:assert/strict';
import { profileByPhase, formatProfile } from './time-profile.mjs';
import { simProcesses, jsByPhase, formatJs } from './ios-metrics.mjs';

// A `time-profile` export: per row a sample time, thread (with its process), process, weight and a backtrace, leaf first, with id/ref reuse.
const xml = `<?xml version="1.0"?><trace-query-result><node><schema name="time-profile">
<col><mnemonic>time</mnemonic></col><col><mnemonic>thread</mnemonic></col><col><mnemonic>process</mnemonic></col><col><mnemonic>weight</mnemonic></col><col><mnemonic>stack</mnemonic></col>
</schema>
<row><sample-time id="1">1000000000</sample-time><thread id="2" fmt="Main"><process id="3" fmt="com.apple.WebKit.WebContent (31)"><pid id="4">31</pid></process></thread><process ref="3"/><weight id="5">1000000</weight><backtrace id="6"><frame id="7" name="WebCore::RenderLayer::paint"><binary id="8" name="WebCore"/></frame><frame id="9" name="WebCore::Page::updateRendering"><binary ref="8"/></frame></backtrace></row>
<row><sample-time id="10">1500000000</sample-time><thread ref="2"/><process ref="3"/><weight ref="5"/><backtrace ref="6"/></row>
<row><sample-time id="11">1600000000</sample-time><thread ref="2"/><process ref="3"/><weight ref="5"/><backtrace id="12"><frame id="13" name="0x18b3970dd"><binary id="14" name="QuartzCore"/></frame><frame ref="9"/></backtrace></row>
<row><sample-time id="15">1700000000</sample-time><thread id="16" fmt="t"><process id="17" fmt="Safari (99)"><pid id="18">99</pid></process></thread><process ref="17"/><weight ref="5"/><backtrace ref="6"/></row>
<row><sample-time id="19">9000000000</sample-time><thread ref="2"/><process ref="3"/><weight ref="5"/><backtrace ref="6"/></row>
</node></trace-query-result>`;

test('Time Profiler samples are split by phase and process, with self, library and inclusive time', () => {
  const [p] = profileByPhase(xml, {
    groups: { webcontent: [31] },
    phases: [{ scenario: 's', pass: 1, phase: 'route', startMs: 1000, endMs: 2000 }],
    traceStartMs: 0,
  });
  const wc = p.groups.webcontent;
  assert.equal(wc.samples, 3); // Safari's sample and the one after the phase are left out
  assert.equal(wc.pct, 0.3); // 3 ms over a 1 s phase
  assert.deepEqual(
    wc.self.map(x => [x.k, x.pct]),
    [
      ['WebCore::RenderLayer::paint', 0.2],
      ['QuartzCore+0x18b3970dd', 0.1],
    ],
  );
  assert.deepEqual(wc.libs[0], { k: 'WebCore', pct: 0.2 });
  assert.equal(wc.inclusive.find(x => x.k === 'WebCore::Page::updateRendering').pct, 0.3);
  assert.match(formatProfile([p]), /webcontent: 0\.3% of a core/);
});

test("a simulator's app processes come from the Mac's process list", () => {
  const rt = '/Library/Developer/CoreSimulator/Volumes/iOS_X/Runtimes/iOS 18.3.simruntime/Contents/Resources/RuntimeRoot';
  const ps = [
    ` 10 ${rt}/usr/libexec/backboardd`,
    ` 20 /Users/me/Library/Developer/CoreSimulator/Devices/U1/data/Containers/Bundle/Application/A/App.app/App`,
    ` 21 ${rt}/System/Library/ExtensionKit/Extensions/WebContentExtension.appex/com.apple.WebKit.WebContent`,
    ` 22 ${rt}/System/Library/ExtensionKit/Extensions/GPUExtension.appex/com.apple.WebKit.GPU`,
    ` 15 ${rt}/System/Library/ExtensionKit/Extensions/GPUExtension.appex/com.apple.WebKit.GPU`,
    ` 23 /System/Library/Frameworks/WebKit.framework/XPCServices/com.apple.WebKit.GPU.xpc/Contents/MacOS/com.apple.WebKit.GPU`,
    ` 30 /Users/me/Library/Developer/CoreSimulator/Devices/OTHER/data/Containers/Bundle/Application/B/App.app/App`,
  ].join('\n');
  assert.deepEqual(simProcesses(ps, 'U1'), { app: [20], webcontent: [21], gpu: [22], networking: [], backboardd: [10] });
});

test('JavaScript totals and heaviest callbacks are collected per phase', () => {
  const m = (event, fields) => ({ event, fields });
  const at = { scenario: 'p', pass: 1, phase: 'route' };
  const rows = jsByPhase([
    m('phase-start', { t: 0, ...at, warmup: 'false' }),
    m('phase-end', { t: 2000, ...at, warmup: 'false', renders: 3 }),
    m('phase-js', { ...at, jsMs: 100, renders: 3, renderMs: 40, maxRenderMs: 20, callbacks: 7 }),
    m('phase-js-fn', { ...at, rank: 1, ms: 60, n: 120, max: 2, fn: 'frame_tick' }),
  ]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].wallMs, 2000);
  assert.deepEqual(rows[0].top, [{ fn: 'frame_tick', ms: 60, n: 120, max: 2 }]);
  assert.match(formatJs(rows), /p\/route p1\s+50\.0\s+20\.0\s+1\.5/);
});
