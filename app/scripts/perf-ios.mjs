// On-device CPU benchmark: builds a perf scenario bundle (fixture data, synthetic buses, pinned clock; src/core/perf-scenario.ts), installs
// it on an iPhone (or a simulator), records Instruments' Activity Monitor for all processes while the app plays its scripted scenarios, and
// reports CPU per phase for the app's own processes (app, WebKit WebContent/GPU/Networking) and the render server. See
// scripts/perf/README.md ("On-device CPU").
//   npm run perf:ios -- --device "Ry’s Fennekin" --label baseline
//   npm run perf:ios -- --sim "iPhone 16" --label baseline
//   npm run perf:ios -- --sim "iPhone 16e" --profile --label prof   # Time Profiler + per-callback JS time, per phase
//   npm run perf:ios -- --sim "iPhone 16e" --scenarios mapbound --map none --label nomap   # the app with the map drawing nothing
//   npm run perf:ios -- --sim "iPhone 16e" --native-bound --label native                  # a bare MapLibre Native app instead
//   npm run perf:ios -- --sim "iPhone 16e" --scenarios mapbound --map native --label n1   # the app on a native map (stage 4, N1)
//   npm run perf:ios -- --sim "iPhone 16e" --scenarios bridge --label bridge             # the Capacitor bridge benchmark
//   npm run perf:ios -- --analyze perf-results/ios/<run>          # redo the numbers from a saved run
import { spawn, execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { randomBytes } from 'node:crypto';
import { readTable, traceStartMs } from './perf/xctrace.mjs';
import {
  samplesByPid,
  classify,
  phasesFrom,
  phaseCpu,
  summarize,
  formatSummary,
  formatBridge,
  jsByPhase,
  formatJs,
  simProcesses,
} from './perf/ios-metrics.mjs';
import { profileByPhase, formatProfile } from './perf/time-profile.mjs';
import { runPlan } from './perf/ios-options.mjs';
import { NATIVE_DIR, prepareNativeBound } from './perf/native-bound.mjs';
import { parseMarker, scenariosFor, timeline } from '../src/core/perf-scenario.ts';

const HELP = `npm run perf:ios -- [options]
  --device NAME|UDID   A paired iPhone (devicectl name, identifier or UDID)
  --sim NAME|UDID      A simulator instead (booted if needed)
  --scenarios LIST     Comma-separated scenario names, or all (default: general,route; with --profile: profile; with --native-bound:
                       mapbound)
  --map gl|none|native none: the map draws nothing (VITE_PERF_MAP=none: no layers, no WebGL calls, canvas hidden) while the rest of
                       the app runs, the floor a native map could not remove. native: the MapLibre Native spike's map draws under the
                       WebView (VITE_NATIVE_MAP=1, src/ui/native-map), GL JS kept as a shadow that draws nothing. Default gl
  --native-bound       Build, install and run the bare MapLibre Native app (research/native-map-bound) instead of the Capacitor app:
                       the same camera script and markers, no WebView. Plays home and camera actions; logs a skip for the rest
  --fps N              With --native-bound or --map native: cap the native map's frame rate (MLNMapView.preferredFramesPerSecond;
                       default the platform's)
  --native-buses on|off  With --native-bound or --map native: draw the buses on the native bus overlay (native/BusOverlay) instead
                       of the WebView's bus canvas. Default off
  --team ID            With --native-bound on a phone: the signing team (default: the Capacitor project's DEVELOPMENT_TEAM)
  --profile            Where the time goes instead of how much: a VITE_PERF=1 unminified build (per-callback JS time and map render
                       time per phase, in the console), recorded with Time Profiler (call stacks of every process). Simulator only.
                       Profiling adds overhead: compare CPU between timing runs, not profiled ones
  --label NAME         Results go to --out/<time>-<label>/
  --out DIR            Default perf-results/ios (relative to app/)
  --bundle-id ID       Install under another bundle id (an Xcode build-setting override; no project change). Default: the app's own,
                       which replaces the installed app on the phone (its saved data is untouched: perf builds keep settings in memory).
                       The native bound app has its own (org.hinoka.tpbus.nativemapbound)
  --configuration C    Xcode configuration (default Release)
  --skip-build         Reuse the last build in --derived (the web bundle must have been built with the same scenarios)
  --derived DIR        Xcode derived data (default perf-results/ios-build; with --native-bound perf-results/native-bound-build)
  --trim-ms 1000       Dropped at both ends of each phase before measuring
  --analyze DIR        Only recompute results from a saved run directory (trace + console.log)
  --help`;

const { values: o } = parseArgs({
  options: {
    device: { type: 'string' },
    sim: { type: 'string' },
    scenarios: { type: 'string', default: '' },
    profile: { type: 'boolean', default: false },
    map: { type: 'string', default: 'gl' },
    'native-bound': { type: 'boolean', default: false },
    fps: { type: 'string', default: '' },
    'native-buses': { type: 'string', default: '' },
    team: { type: 'string', default: '' },
    label: { type: 'string', default: '' },
    out: { type: 'string', default: 'perf-results/ios' },
    'bundle-id': { type: 'string', default: '' },
    configuration: { type: 'string', default: 'Release' },
    'skip-build': { type: 'boolean', default: false },
    derived: { type: 'string', default: '' },
    'trim-ms': { type: 'string', default: '1000' },
    analyze: { type: 'string' },
    help: { type: 'boolean', default: false },
  },
});
if (o.help) {
  console.log(HELP);
  process.exit(0);
}
const project = fileURLToPath(new URL('../', import.meta.url));
const APP_ID = 'org.hinoka.tpbus';
const plan = runPlan(o);
const native = plan.app === 'native-bound';
const bundleId = plan.bundleId;
// CocoaPods (run by Xcode build phases) fails without a UTF-8 locale.
const ENV = { ...process.env, LANG: process.env.LANG || 'en_US.UTF-8', LC_ALL: process.env.LC_ALL || 'en_US.UTF-8' };
const sh = (cmd, args, opts = {}) => execFileSync(cmd, args, { cwd: project, encoding: 'utf8', maxBuffer: 256 << 20, env: ENV, ...opts });
/** Simulator traces make xctrace export print pages of dylib-overlap notes on stderr. */
const QUIET = { stdio: ['ignore', 'pipe', 'ignore'] };
const say = (...a) => console.log('[perf:ios]', ...a);

async function analyze(dir) {
  const trace = join(dir, 'activity.trace');
  const run = existsSync(join(dir, 'run.json')) ? JSON.parse(await readFile(join(dir, 'run.json'), 'utf8')) : {};
  const toc = sh('xcrun', ['xctrace', 'export', '--input', trace, '--toc'], QUIET);
  const markers = (await readFile(join(dir, 'console.log'), 'utf8')).split('\n').map(parseMarker).filter(Boolean);
  const start = traceStartMs(toc);
  const trimMs = Number(o['trim-ms']);
  const runStart = markers.find(m => m.event === 'run-start');
  const results = {
    schemaVersion: 1,
    profile: !!run.profile,
    app: run.app ?? 'capacitor',
    map: run.map ?? 'gl',
    fps: run.fps ?? null,
    buses: run.buses ?? null,
    traceStart: new Date(start).toISOString(),
    run: runStart?.fields ?? null,
    skips: markers.filter(m => m.event === 'skip' || m.event === 'action-error').map(m => m.fields),
    rides: markers.filter(m => m.event === 'ride-started').map(m => m.fields),
    cameraChecks: markers.filter(m => m.event === 'camera-check').map(m => m.fields), // the native bound app: camera reached vs asked
    bridge: markers.filter(m => m.event === 'bridge-stats').map(m => m.fields), // the bridge benchmark: delivery per step
    busStats: markers.filter(m => m.event === 'bus-stats').map(m => m.fields), // the native bus overlay's counters per phase
    js: jsByPhase(markers),
  };
  if (run.profile) {
    // Time Profiler: CPU and call stacks per phase for the processes the run listed (see simProcesses)
    const out = join(dir, 'time-profile.xml');
    sh(
      'xcrun',
      ['xctrace', 'export', '--input', trace, '--xpath', '/trace-toc/run/data/table[@schema="time-profile"]', '--output', out],
      QUIET,
    );
    const phases = phasesFrom(markers)
      .filter(p => !p.warmup)
      .map(p => ({ ...p, startMs: p.startMs + trimMs, endMs: p.endMs - trimMs }));
    results.processes = run.pids;
    results.profilePhases = profileByPhase(await readFile(out, 'utf8'), { groups: run.pids, phases, traceStartMs: start });
    await rm(out, { force: true }); // large; the trace keeps it
    await writeFile(join(dir, 'results.json'), JSON.stringify(results, null, 2));
    say('processes', JSON.stringify(run.pids));
    console.log(
      '\nWhere CPU went (Time Profiler; % of one core over the phase, top libraries and leaf functions)' +
        formatProfile(results.profilePhases),
    );
  } else {
    const xml = sh(
      'xcrun',
      ['xctrace', 'export', '--input', trace, '--xpath', '/trace-toc/run/data/table[@schema="activity-monitor-process-live"]'],
      QUIET,
    );
    const byPid = samplesByPid(readTable(xml));
    const groups = classify(byPid, { appName: run.appName ?? 'App', webkit: (run.app ?? 'capacitor') !== 'native-bound' });
    if (!groups.app.length) throw Error('no app process appeared after the recording started; was the app launched after recording began?');
    const phases = phaseCpu(byPid, groups, phasesFrom(markers), start, { trimMs });
    Object.assign(results, {
      processes: Object.fromEntries(Object.entries(groups).map(([g, pids]) => [g, pids.map(p => `${byPid.get(p).name} (${p})`)])),
      phases,
      summary: summarize(phases),
    });
    // A map-off run is a floor only if the map really drew nothing: every phase must report zero WebGL calls.
    if (results.map === 'none') {
      const drew = phases.filter(p => p.gl !== 0);
      results.invalid = drew.length
        ? `map-off phases with WebGL calls or no count: ${drew.map(p => `${p.phase}#${p.pass}=${p.gl}`).join(', ')}`
        : null;
    }
    await writeFile(join(dir, 'results.json'), JSON.stringify(results, null, 2));
    if (results.invalid) throw Error(`not a valid W-nomap floor: ${results.invalid}`);
    const uncovered = phases.filter(p => !p.covered);
    if (uncovered.length) say(`warning: ${uncovered.length} phases start before the recording`);
    say('processes', JSON.stringify(results.processes));
    console.log('\nCPU, % of one core (median of measured passes)\n' + formatSummary(results.summary));
  }
  if (results.skips.length) say('skipped actions', JSON.stringify(results.skips));
  // The native bound app says how its start wait ended: `timeout` or load errors mean it may draw less than the web app does.
  const nr = results.run ?? {};
  if (results.app === 'native-bound' && (nr.ready !== 'idle' || Number(nr.loadErrors) > 0))
    say(
      `warning: the native map started on ${nr.ready ?? 'an unknown wait'} with ${nr.loadErrors ?? '?'} load errors (see map-error markers)`,
    );
  if (results.bridge.length) console.log('\nBridge benchmark: messages and one-way latency (ms) per step\n' + formatBridge(results.bridge));
  if (results.js.length) console.log('\nMain-thread JavaScript per phase (perf build hooks; per second of phase)\n' + formatJs(results.js));
  say(`results: ${join(dir, 'results.json')}`);
}

if (o.analyze) {
  await analyze(resolve(project, o.analyze));
  process.exit(0);
}

// ---- target ----
if (!!o.device === !!o.sim) {
  console.error('give exactly one of --device or --sim\n\n' + HELP);
  process.exit(2);
}
function resolveDevice(q) {
  const tmp = join(project, 'perf-results', '.devices.json');
  sh('xcrun', ['devicectl', 'list', 'devices', '--json-output', tmp], { stdio: 'ignore' });
  const list = JSON.parse(sh('cat', [tmp])).result.devices;
  const d = list.find(
    x => [x.identifier, x.hardwareProperties?.udid, x.deviceProperties?.name].includes(q) && x.hardwareProperties?.platform === 'iOS',
  );
  if (!d) throw Error(`no iOS device "${q}"; have: ${list.map(x => x.deviceProperties?.name).join(', ')}`);
  return { kind: 'device', id: d.identifier, udid: d.hardwareProperties.udid, name: d.deviceProperties.name };
}
function resolveSim(q) {
  const all = Object.values(JSON.parse(sh('xcrun', ['simctl', 'list', 'devices', 'available', '--json'])).devices).flat();
  const s = all.find(x => x.udid === q) ?? all.filter(x => x.name === q).sort((a, b) => (b.state === 'Booted') - (a.state === 'Booted'))[0];
  if (!s) throw Error(`no simulator "${q}"`);
  if (s.state !== 'Booted') sh('xcrun', ['simctl', 'boot', s.udid]);
  return { kind: 'sim', id: s.udid, udid: s.udid, name: s.name };
}
const target = o.device ? resolveDevice(o.device) : resolveSim(o.sim);
if (o.profile && target.kind !== 'sim') throw Error('--profile supports --sim only for now (the process list comes from the Mac)');
const scenarios = scenariosFor(plan.scenarios);
const totalMs = timeline(scenarios).at(-1).end;
say(
  `target ${target.kind} ${target.name} (${target.udid}); ${plan.app}, map ${plan.map}${plan.fps ? ` at ${plan.fps} fps` : ''}${plan.buses ? `, native buses ${plan.buses}` : ''}; ` +
    `scenarios ${scenarios.map(s => s.name)}; ${Math.round(totalMs / 1000)} s of script`,
);

// ---- build ----
const derived = resolve(project, plan.derived);
const buildId = `${new Date().toISOString().replace(/[:.]/g, '-')}-${randomBytes(3).toString('hex')}`;
const sdk = target.kind === 'sim' ? 'iphonesimulator' : 'iphoneos';
const appPath = join(derived, 'Build', 'Products', `${o.configuration}-${sdk}`, `${plan.appName}.app`);
let expectBuild = null;
if (!o['skip-build'] && native) {
  // The bare MapLibre Native app: its style and camera script are generated from the web app's (scripts/perf/native-bound.mjs).
  await prepareNativeBound({ scenarios: scenarios.map(s => s.name).join(','), buildId });
  say(`xcodebuild ${o.configuration} for ${sdk} (research/native-map-bound)`);
  const args = [
    '-project',
    join(NATIVE_DIR, 'NativeMapBound.xcodeproj'),
    '-scheme',
    'NativeMapBound',
    '-configuration',
    o.configuration,
    '-destination',
    `id=${target.udid}`,
    '-derivedDataPath',
    derived,
    '-clonedSourcePackagesDirPath',
    join(derived, 'SourcePackages'),
    '-quiet',
  ];
  if (target.kind === 'device') {
    const team =
      o.team || /DEVELOPMENT_TEAM = (\w+);/.exec(await readFile(join(project, 'ios/App/App.xcodeproj/project.pbxproj'), 'utf8'))?.[1];
    args.push('-allowProvisioningUpdates', ...(team ? [`DEVELOPMENT_TEAM=${team}`] : []));
  }
  if (o['bundle-id']) args.push(`PRODUCT_BUNDLE_IDENTIFIER=${bundleId}`);
  sh('xcodebuild', [...args, 'build'], { stdio: 'inherit' });
  expectBuild = buildId;
} else if (!o['skip-build']) {
  // Timing builds leave the perf hooks out (they wrap every callback and add a 25 ms stall timer); profiled builds need them, unminified
  // so callbacks keep their names.
  const env = {
    ...ENV,
    VITE_PERF_SCENARIO: scenarios.map(s => s.name).join(','),
    VITE_PERF_BUILD_ID: buildId,
    ...(o.profile ? { VITE_PERF: '1' } : {}),
    // The iOS app picks MapLibre Native at startup when its NativeMap plugin is there (src/app/platform.ts): `gl` and `none` force GL JS.
    ...(plan.map === 'none' ? { VITE_PERF_MAP: 'none' } : plan.map === 'gl' ? { VITE_PERF_MAP: 'gl' } : {}),
    ...(plan.map === 'shadow' ? { VITE_NATIVE_MAP: '1' } : {}),
    ...(plan.map === 'shadow' && plan.buses === 'on' ? { VITE_NATIVE_BUSES: '1' } : {}),
    ...(plan.map === 'native' && plan.buses === 'off'
      ? { VITE_PERF_FLAGS: [process.env.VITE_PERF_FLAGS, 'webbuses'].filter(Boolean).join(',') }
      : {}),
  };
  if (plan.map !== 'none' && plan.map !== 'gl') delete env.VITE_PERF_MAP;
  if (plan.map !== 'shadow') delete env.VITE_NATIVE_MAP;
  if (!(plan.map === 'shadow' && plan.buses === 'on')) delete env.VITE_NATIVE_BUSES;
  delete env.VITE_DEBUG;
  if (!o.profile) delete env.VITE_PERF;
  say(
    `web build${o.profile ? ' (perf hooks, unminified)' : ''}${plan.map === 'none' ? ' (map switched off)' : ''}` +
      `${plan.map === 'native' || plan.map === 'shadow' ? ` (${plan.map === 'native' ? 'MapLibre Native, no GL JS' : 'native map, GL JS shadow'}${plan.buses === 'on' ? ', native buses' : ''})` : ''}`,
  );
  sh(process.execPath, ['node_modules/vite/bin/vite.js', 'build', ...(o.profile ? ['--minify', 'false'] : [])], { env, stdio: 'inherit' });
  sh('npx', ['cap', 'copy', 'ios'], { stdio: 'inherit' }); // web assets only: the native project and pods are as checked in
  say(`xcodebuild ${o.configuration} for ${sdk}`);
  const args = [
    '-workspace',
    'ios/App/App.xcworkspace',
    '-scheme',
    'App',
    '-configuration',
    o.configuration,
    '-destination',
    `id=${target.udid}`,
    '-derivedDataPath',
    derived,
    '-quiet',
  ];
  if (target.kind === 'device') args.push('-allowProvisioningUpdates');
  if (bundleId !== APP_ID) args.push(`APP_BUNDLE_IDENTIFIER=${bundleId}`);
  // Capacitor forwards the WebView console (the scenario markers) only in Debug builds unless told otherwise. The copied config is generated
  // (git-ignored, rewritten by every cap copy/sync); it is restored after the build.
  const copied = join(project, 'ios/App/App/capacitor.config.json'),
    original = await readFile(copied, 'utf8');
  await writeFile(copied, JSON.stringify({ ...JSON.parse(original), loggingBehavior: 'production' }, null, '\t'));
  try {
    sh('xcodebuild', [...args, 'build'], { stdio: 'inherit' });
  } finally {
    await writeFile(copied, original);
    // put the plain web build back, so neither dist/ nor the iOS project is left holding the perf bundle
    say('restoring the plain web build');
    const plain = { ...ENV };
    for (const k of [
      'VITE_PERF_SCENARIO',
      'VITE_PERF_BUILD_ID',
      'VITE_PERF_MAP',
      'VITE_PERF',
      'VITE_PERF_FLAGS',
      'VITE_DEBUG',
      'VITE_NATIVE_MAP',
      'VITE_NATIVE_BUSES',
    ])
      delete plain[k];
    sh(process.execPath, ['node_modules/vite/bin/vite.js', 'build'], { stdio: 'ignore', env: plain });
    sh('npx', ['cap', 'copy', 'ios'], { stdio: 'ignore' });
  }
  expectBuild = buildId;
}
if (!existsSync(appPath)) throw Error(`no app at ${appPath}; build first (drop --skip-build)`);
say('install');
if (target.kind === 'device') sh('xcrun', ['devicectl', 'device', 'install', 'app', '--device', target.id, appPath], { stdio: 'inherit' });
else sh('xcrun', ['simctl', 'install', target.udid, appPath], { stdio: 'inherit' });

// ---- record + run ----
const dir = resolve(project, o.out, `${new Date().toISOString().replace(/[:.]/g, '-')}${o.label ? '-' + o.label : ''}`);
await mkdir(dir, { recursive: true });
const trace = join(dir, 'activity.trace');
await rm(trace, { recursive: true, force: true });
// stop any running copy first, so the launch below starts fresh processes the recording sees appear
try {
  if (target.kind === 'sim') sh('xcrun', ['simctl', 'terminate', target.udid, bundleId], { stdio: 'ignore' });
} catch {}
const limitS = Math.ceil(totalMs / 1000) + 120;
if (target.kind === 'device') {
  // Activate Developer Disk Image services before xctrace connects so Instruments does not immediately disconnect on iOS 18+.
  try {
    sh('xcrun', ['devicectl', 'device', 'info', 'ddiServices', '--device', target.id], { stdio: 'ignore' });
  } catch {}
}
say(`recording (up to ${limitS} s)`);
const rec = spawn(
  'xcrun',
  [
    'xctrace',
    'record',
    '--template',
    o.profile ? 'Time Profiler' : 'Activity Monitor',
    // a simulator has no Activity Monitor service of its own: its apps are Mac processes, so record the Mac
    ...(target.kind === 'sim' ? [] : ['--device', target.udid]),
    '--all-processes',
    '--time-limit',
    `${limitS}s`,
    '--output',
    trace,
  ],
  { cwd: project, stdio: ['ignore', 'pipe', 'pipe'] },
);
const recDone = new Promise(r => rec.on('exit', code => r(code)));
await new Promise((res, rej) => {
  const t = setTimeout(() => rej(Error('xctrace did not start recording within 60 s')), 60_000);
  const look = b => {
    process.stdout.write(b);
    if (/Starting recording|Ctrl-C to stop/i.test(String(b))) {
      clearTimeout(t);
      res();
    }
  };
  rec.stdout.on('data', look);
  rec.stderr.on('data', look);
  rec.on('exit', c => rej(Error(`xctrace exited early (${c})`)));
});
await new Promise(r => setTimeout(r, 3000)); // the first samples, before the app's processes exist
say('launch');
// the native apps read these from UserDefaults' argument domain
const appArgs = [
  ...(target.kind === 'device' ? ['-perfKeepAwake', '1'] : []),
  ...(plan.fps ? ['-fps', String(plan.fps)] : []),
  ...(plan.buses ? ['-buses', plan.buses === 'on' ? '1' : '0'] : []),
];
const launch =
  target.kind === 'device'
    ? spawn(
        'xcrun',
        ['devicectl', 'device', 'process', 'launch', '--device', target.id, '--terminate-existing', '--console', bundleId, ...appArgs],
        { cwd: project, stdio: ['ignore', 'pipe', 'pipe'] },
      )
    : spawn('xcrun', ['simctl', 'launch', '--console-pty', '--terminate-running-process', target.udid, bundleId, ...appArgs], {
        cwd: project,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
const lines = [];
let ended = false,
  buildSeen = null,
  mapSeen = null,
  busesSeen = null,
  pids = null;
const runEnd = new Promise((res, rej) => {
  const t = setTimeout(() => rej(Error('no run-end marker before the time limit')), (limitS - 10) * 1000);
  let buf = '';
  const onData = b => {
    buf += b;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      lines.push(line);
      const m = parseMarker(line);
      if (!m) continue;
      console.log('  ' + line.slice(line.indexOf('[tpbus:perf]')));
      if (m.event === 'run-start') {
        buildSeen = String(m.fields.build);
        mapSeen = String(m.fields.map ?? 'gl');
        busesSeen = m.fields.buses === undefined ? null : String(m.fields.buses);
        if (target.kind === 'sim') pids = simProcesses(sh('ps', ['-axo', 'pid=,comm=']), target.udid, plan.appName);
      }
      if (m.event === 'run-end') {
        clearTimeout(t);
        ended = true;
        res();
      }
    }
  };
  launch.stdout.on('data', onData);
  launch.stderr.on('data', onData);
  launch.on('exit', c => ended || rej(Error(`the app's console closed before run-end (${c})`)));
});
try {
  await runEnd;
} finally {
  launch.kill('SIGINT');
  await writeFile(join(dir, 'console.log'), lines.join('\n'));
  rec.kill('SIGINT'); // ends the recording early and saves it
  say('saving trace');
  await recDone;
}
const slept = lines.map(parseMarker).filter(m => m?.event === 'visibility' && m.fields.hidden === 'true');
if (slept.length)
  throw Error(`the app was hidden ${slept.length}x during the run (screen locked or app switched); set Auto-Lock to Never and rerun`);
if (expectBuild && buildSeen !== expectBuild)
  throw Error(`the app ran build ${buildSeen}, not ${expectBuild}: an OTA bundle may be shadowing the installed one`);
if (mapSeen !== plan.map) throw Error(`the app ran with map=${mapSeen}, not ${plan.map}`);
if (plan.buses && busesSeen !== plan.buses)
  throw Error(`the app ran with buses=${busesSeen}, not ${plan.buses}: rebuild without --skip-build`);
await writeFile(
  join(dir, 'run.json'),
  JSON.stringify(
    {
      target,
      app: plan.app,
      perfFlags: process.env.VITE_PERF_FLAGS || null,
      appName: plan.appName,
      map: plan.map,
      fps: plan.fps,
      buses: plan.buses,
      bundleId,
      configuration: o.configuration,
      scenarios: scenarios.map(s => s.name),
      buildId: buildSeen,
      profile: o.profile,
      pids,
    },
    null,
    2,
  ),
);
await analyze(dir);
