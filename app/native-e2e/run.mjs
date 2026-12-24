// Native app regression gate: the installed Capacitor app on an iOS Simulator and an Android emulator, driven through its
// accessibility tree by Maestro, on the bundled fixture data. See native-e2e/README.md.
//   npm run native-e2e                                # build both apps, run every flow on every platform this machine has
//   npm run native-e2e -- --platform ios --flows launch,stop-journey
//   npm run native-e2e -- --skip-build                # reuse the last test builds
//   npm run native-e2e -- --build-only                # only build the test apps (CI: before the emulator boots, see README)
//   npm run native-e2e -- --list                      # flows, what each covers, and where it can run
//   npm run native-e2e -- --rerecord                  # download the replay flows' recorded feeds again
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { findJdk21 } from '../../scripts/lib.mjs';
import { android, androidAvailable, ios, iosAvailable, listFiles, maestroBin, sh } from './lib/devices.mjs';
import { basemapFailures } from './lib/app-log.mjs';
import { decodePng, detailShare, MAP_DRAWN_MIN_DETAIL } from './lib/png.mjs';
import { layTestRegion } from './lib/region.mjs';
import {
  bumpPatch,
  recordedFeeds,
  REPLAY_ORIGIN,
  replayCapacitorConfig,
  replayKey,
  scenarioFeeds,
  startReplay,
  TUNNEL_FLUSH_MS,
} from './lib/replay.mjs';
import { DEFAULT_TARGETS, exitCode, FLOWS, summarize, TARGETS, variantOf, verdict, XINYI_DUNHUA } from './flows.mjs';

const { values: o } = parseArgs({
  options: {
    platform: { type: 'string', default: 'all' },
    flows: { type: 'string', default: '' },
    'skip-build': { type: 'boolean', default: false },
    'build-only': { type: 'boolean', default: false },
    retries: { type: 'string', default: '1' },
    sim: { type: 'string', default: '' },
    avd: { type: 'string', default: '' },
    out: { type: 'string', default: 'native-e2e/out' },
    list: { type: 'boolean', default: false },
    rerecord: { type: 'boolean', default: false },
    help: { type: 'boolean', default: false },
  },
});
if (o.help) {
  console.log(
    readFileSync(fileURLToPath(import.meta.url), 'utf8')
      .split('\n')
      .filter(l => l.startsWith('//'))
      .join('\n'),
  );
  process.exit(0);
}
if (o.list) {
  for (const f of FLOWS) console.log(`${f.name.padEnd(22)} ${f.platforms.join('+').padEnd(12)} ${f.covers}`);
  process.exit(0);
}

const project = fileURLToPath(new URL('../', import.meta.url));
const APP_VERSION = JSON.parse(readFileSync(join(project, 'package.json'), 'utf8')).version;
process.chdir(project);
const say = (...a) => console.log('[native-e2e]', ...a);
/** Wall-clock time (UTC, to the millisecond) for the runner's lines in maestro.out, to line up with replay.json and the app log. */
const clock = () => new Date().toISOString().slice(11, 23);
const jdk = findJdk21();
const maestro = maestroBin();
const wanted = o.platform === 'all' ? DEFAULT_TARGETS : o.platform.split(',');
for (const p of wanted) if (!TARGETS[p]) die(`no platform ${p}: ${Object.keys(TARGETS).join(', ')} or all`);
const retries = Number(o.retries);
if (!Number.isInteger(retries) || retries < 0) die(`--retries must be a whole number, not ${o.retries}`);
const drivers = { ios, android };
// --build-only needs the toolchains, not Maestro or an emulator (CI builds before it installs or boots one).
const buildOnly = o['build-only'];
const osUnavailable = {
  ios: !maestro && !buildOnly ? 'Maestro not installed (see README)' : iosAvailable(),
  android: !maestro && !buildOnly ? 'Maestro not installed (see README)' : androidAvailable(jdk, { buildOnly }),
};
const unavailable = Object.fromEntries(Object.entries(TARGETS).map(([t, { os }]) => [t, osUnavailable[os]]));
const selected = o.flows
  ? o.flows
      .split(',')
      .map(n => n.trim())
      .filter(Boolean)
      .map(n => FLOWS.find(f => f.name === n) ?? die(`no flow ${n} (see --list)`))
  : FLOWS;
if (o.flows && !selected.length) die(`--flows names no flow (see --list)`);
function die(msg) {
  console.error(`[native-e2e] ${msg}`);
  process.exit(2);
}

const git = (...a) => spawnSync('git', a, { encoding: 'utf8' }).stdout.trim();
const commit = git('rev-parse', '--short', 'HEAD'),
  dirty = git('status', '--porcelain', '--untracked-files=no') !== '';
const runDir = resolve(o.out, `${new Date().toISOString().replace(/[:.]/g, '-')}-${commit}${dirty ? '-dirty' : ''}`);
mkdirSync(runDir, { recursive: true });
const builds = resolve(o.out, 'build');
/** Each target's test app per variant (flows.mjs variantOf): `fixture` on the bundled fixture data, `replay` on the replay server. */
const appPath = (t, variant = 'fixture') =>
  join(builds, variant === 'fixture' ? t : `${t}-${variant}`, TARGETS[t].os === 'ios' ? 'App.app' : 'app-debug.apk');
/** The OTA bundle the replay server offers each target: the replay build again, one patch version newer. */
const OTA_VERSION = bumpPatch(APP_VERSION);
const otaZip = t => join(builds, `${t}-ota`, `${OTA_VERSION}.zip`);
const variants = new Set(selected.map(variantOf));
/** The replay build's OTA key: made once and kept beside the builds that compile its public half in. */
const key = variants.has('replay') ? replayKey(join(builds, 'replay-key.json')) : null;

const platforms = wanted.filter(p => !unavailable[p]);
for (const p of wanted) if (unavailable[p]) say(`${p}: not run: ${unavailable[p]}`);

// ---- build: the shipped web bundle with VITE_NATIVE_E2E=1 (fixture data), copied into each native project ----
if (!o['skip-build'] && platforms.length) {
  // Only VITE_NATIVE_E2E differs from a store build: no debug, demo or perf hooks or renderer switches from the shell
  // (VITE_NATIVE_* covers VITE_NATIVE_E2E and perf-ios's VITE_NATIVE_MAP / VITE_NATIVE_BUSES).
  const plain = { ...process.env };
  for (const k of Object.keys(plain)) if (/^VITE_(NATIVE_|DEBUG|DEMO|PERF|ANDROID_NATIVE_RENDERER)/.test(k)) delete plain[k];
  // Put the plain bundle back, so neither dist/ nor a native project is left holding the test build: after the build, and on Ctrl-C.
  const oses = [...new Set(platforms.map(t => TARGETS[t].os))];
  const restore = () => {
    say('restoring the plain web build');
    sh(process.execPath, ['node_modules/vite/bin/vite.js', 'build', '--logLevel', 'error'], { env: plain, stdio: 'ignore' });
    for (const os of oses) sh('npx', ['--no-install', 'cap', 'copy', os], { stdio: 'ignore' });
  };
  const interrupted = signal => {
    restore();
    process.exit(signal === 'SIGINT' ? 130 : 143);
  };
  process.once('SIGINT', interrupted);
  process.once('SIGTERM', interrupted);
  try {
    const web = flags => {
      say(
        `web build (${Object.entries(flags)
          .map(([k, v]) => `${k}=${k.endsWith('_KEY') ? '…' : v}`)
          .join(' ')})`,
      );
      sh(process.execPath, ['node_modules/vite/bin/vite.js', 'build', '--logLevel', 'warn'], {
        env: { ...plain, ...flags },
        stdio: 'inherit',
      });
    };
    for (const t of platforms) {
      const { os, build } = TARGETS[t];
      for (const variant of variants) {
        // The replay build reads its blob and OTA hosts from the runner's server and trusts the run's own OTA key (src/config.ts).
        const flags = {
          VITE_NATIVE_E2E: '1',
          ...(variant === 'replay' ? { VITE_NATIVE_E2E_REPLAY: REPLAY_ORIGIN, VITE_NATIVE_E2E_OTA_KEY: key.publicHex } : {}),
          ...build,
        };
        if (variant === 'replay') {
          // The OTA bundle first: the same build one version newer, zipped as scripts/ota-publish.mjs zips dist/.
          web({ ...flags, VITE_NATIVE_E2E_APP_VERSION: OTA_VERSION });
          mkdirSync(join(builds, `${t}-ota`), { recursive: true });
          rmSync(otaZip(t), { force: true });
          sh('zip', ['-qrX', otaZip(t), '.'], { cwd: 'dist' });
        }
        say(`${t} ${variant}: the ${os} app`);
        web(flags);
        if (variant === 'replay') layTestRegion('dist'); // the regional-stops flow's; the other flows stay in Taipei
        sh('npx', ['--no-install', 'cap', 'copy', os], { stdio: 'ignore' });
        if (variant === 'replay') {
          // The updater must download from the replay server's plain http (lib/replay.mjs); the next `cap copy` restores the config.
          const copied = os === 'ios' ? 'ios/App/App/capacitor.config.json' : 'android/app/src/main/assets/capacitor.config.json';
          writeFileSync(copied, JSON.stringify(replayCapacitorConfig(JSON.parse(readFileSync(copied, 'utf8'))), null, 2));
        }
        if (os === 'ios') {
          const app = ios.build({ derived: join(builds, `derived-${t}`) });
          rmSync(appPath(t, variant), { recursive: true, force: true });
          mkdirSync(join(appPath(t, variant), '..'), { recursive: true });
          cpSync(app, appPath(t, variant), { recursive: true });
        } else android.build({ jdk, apk: appPath(t, variant) });
      }
    }
  } finally {
    process.off('SIGINT', interrupted);
    process.off('SIGTERM', interrupted);
    restore();
  }
}
for (const t of platforms)
  for (const v of variants) if (!existsSync(appPath(t, v))) die(`no ${t} ${v} test build at ${appPath(t, v)}: run without --skip-build`);
for (const t of platforms)
  if (variants.has('replay') && !existsSync(otaZip(t))) die(`no ${t} OTA bundle at ${otaZip(t)}: run without --skip-build`);
if (buildOnly) {
  if (!platforms.length) die(`nothing to build: ${wanted.map(p => `${p}: ${unavailable[p]}`).join('; ')}`);
  say(`built ${platforms.join(', ')} (${[...variants].join(', ')}) in ${builds}`);
  process.exit(0);
}

// ---- the replay server, for flows on the replay build: recorded feeds (downloaded once) and OTA manifests ----
let replay = null,
  replayUnavailable = null;
if (variants.has('replay') && platforms.length) {
  try {
    const feeds = scenarioFeeds(await recordedFeeds(resolve(o.out, 'replay-feeds'), { rerecord: o.rerecord }), XINYI_DUNHUA);
    const bundles = Object.fromEntries(platforms.map(t => [t, { version: OTA_VERSION, zip: readFileSync(otaZip(t)) }]));
    const nativeVersion = JSON.parse(readFileSync('native-version.json', 'utf8')).version;
    replay = await startReplay({ feeds, bundles, nativeVersion, privateKeyPem: key.privatePem });
    say(`replay server on ${REPLAY_ORIGIN} (OTA bundle ${OTA_VERSION}, native ${nativeVersion})`);
  } catch (e) {
    replayUnavailable = `replay server unavailable: ${e.message.split('\n')[0]}`;
    say(replayUnavailable);
  }
}

// ---- run ----
// Ctrl-C while flows run: shut down an emulator this run booted (the gate's own simulator stays booted).
for (const signal of ['SIGINT', 'SIGTERM'])
  process.once(signal, () => {
    for (const d of Object.values(drivers)) d.cleanup();
    void replay?.close();
    process.exit(signal === 'SIGINT' ? 130 : 143);
  });
const results = [];
/** How long a `page` or `screen` step waits for its check to hold (a changed setting takes the slow emulator a few seconds to lay out). */
const PAGE_CHECK_MS = 30_000;
/** How long an `alerts` step waits for the get-off alert's repeats: the last comes 16 s after the first. */
const ALERTS_MS = 26_000;
const env = { ...process.env, MAESTRO_CLI_NO_ANALYTICS: '1', MAESTRO_CLI_ANALYSIS_NOTIFICATION_DISABLED: 'true' };

// The map's drawing is not in the accessibility tree, and `waitForAnimationToEnd` returns while basemap tiles are still downloading (a
// loading map does not change on screen). So before a `map-*` screenshot, flows/common/map-drawn.yaml asks here: each request looks at the
// screen for up to MAP_WAIT_HOLD_MS and answers whether the map region is drawn (the same test as the screenshot check below). The flow
// asks again until it is, for at most 12 answers (map-drawn.js); a map that never draws still fails that check.
const MAP_WAIT_HOLD_MS = 4000;
/** The flow attempt now running, for the map wait: its device and folder, and the waits it made (written to its maestro.out). */
let current = null;
const mapWait = createServer(async (_req, res) => {
  const t0 = Date.now();
  let detail = 0;
  // This request's attempt: a request still answering when Maestro exits must not write into the next attempt.
  const attempt = current;
  if (attempt) {
    // not map-*.png: the screenshot check below must never take this file for one of the flow's
    const file = join(attempt.dir, 'wait-shot.png');
    for (;;) {
      try {
        rmSync(file, { force: true }); // a failed screenshot must not leave the last one to be read again
        attempt.driver.screenshot(attempt.dev, file, { timeout: 10_000 }); // a hung adb must not freeze the runner
        detail = detailShare(decodePng(readFileSync(file)));
      } catch {
        detail = 0; // no screenshot this time: look again
      }
      if (detail >= MAP_DRAWN_MIN_DETAIL || Date.now() - t0 > MAP_WAIT_HOLD_MS) break;
      await new Promise(r => setTimeout(r, 1000));
    }
    rmSync(file, { force: true });
    attempt.notes.push(`[runner ${clock()}] map wait: detail ${detail.toFixed(2)} after ${((Date.now() - t0) / 1000).toFixed(1)} s\n`);
  }
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify({ drawn: detail >= MAP_DRAWN_MIN_DETAIL, detail }));
});
await new Promise(r => mapWait.listen(0, '127.0.0.1', r));
const MAP_WAIT = `http://127.0.0.1:${mapWait.address().port}/map-drawn`;
for (const platform of wanted) {
  const flows = selected;
  if (unavailable[platform]) {
    for (const f of flows) results.push({ flow: f.name, platform, status: 'not-run', reason: unavailable[platform] });
    continue;
  }
  const { os } = TARGETS[platform];
  const driver = drivers[os];
  let dev;
  try {
    dev = await driver.device(os === 'ios' ? o.sim || undefined : o.avd || undefined);
  } catch (e) {
    say(`${platform}: no device: ${e.message}`);
    for (const f of flows) results.push({ flow: f.name, platform, status: 'not-run', reason: `no device: ${e.message}` });
    continue;
  }
  say(`${platform}: ${dev.name}, ${dev.os} (${dev.id})`);
  for (const flow of flows) {
    const unsupported =
      flow.unsupported?.[platform] ?? (flow.platforms.includes(os) ? null : (flow.unsupported?.[os] ?? 'not on this platform'));
    if (unsupported) {
      results.push({ flow: flow.name, platform, status: 'unsupported', reason: unsupported });
      say(`${platform} ${flow.name}: unsupported (${unsupported})`);
      continue;
    }
    if (variantOf(flow) === 'replay' && !replay) {
      results.push({ flow: flow.name, platform, status: 'not-run', reason: replayUnavailable ?? 'no replay server' });
      continue;
    }
    const attempts = [];
    for (let attempt = 0; attempt <= retries; attempt++) {
      const r = await runFlow(platform, driver, dev, flow, attempt);
      attempts.push(r);
      if (r.ok) break;
    }
    // A failure with an open issue, failing the way the issue says, is reported as known: not hidden, not counted as a regression.
    const { status, reason } = verdict(attempts, flow.known?.[platform] ?? flow.known?.[os]);
    results.push({
      flow: flow.name,
      platform,
      device: dev.name,
      os: dev.os,
      status,
      reason,
      seconds: Math.round(attempts.reduce((s, a) => s + a.ms, 0) / 1000),
      artifacts: attempts.at(-1).dir.slice(runDir.length + 1),
    });
    say(`${platform} ${flow.name}: ${status}${reason ? ` (${reason})` : ''}`);
  }
  driver.cleanup();
}
await replay?.close();
mapWait.close();

const versions = {
  maestro: maestro ? sh(maestro, ['--version'], { env }).trim().split('\n').pop() : null,
  xcode: platforms.some(t => TARGETS[t].os === 'ios') ? sh('xcodebuild', ['-version']).split('\n')[0] : null,
  node: process.version,
};
const report = { commit, dirty, startedAt: basename(runDir), versions, results };
writeFileSync(join(runDir, 'results.json'), JSON.stringify(report, null, 2));
const text = summarize(report);
writeFileSync(join(runDir, 'summary.md'), text);
console.log(`\n${text}\nArtifacts: ${runDir}`);
process.exit(exitCode(results));

/** One attempt at a flow. Never throws: whatever goes wrong (a device command, a check) is a failed attempt with the reason. */
async function runFlow(platform, driver, dev, flow, attempt) {
  const dir = join(runDir, platform, attempt ? `${flow.name}-retry${attempt}` : flow.name);
  mkdirSync(dir, { recursive: true });
  const t0 = Date.now();
  let log;
  try {
    const r = await attemptFlow(platform, driver, dev, flow, dir, l => (log = l));
    if (!r.ok) {
      const crashes = (await driver.crashes?.(dev, t0, dir)) ?? [];
      if (crashes.length) r.reason = `${r.reason} (${crashes.join('; ')})`;
    }
    return { ...r, dir, ms: Date.now() - t0 };
  } catch (e) {
    try {
      driver.screenshot(dev, join(dir, 'failure.png'));
    } catch {
      /* the device itself may be gone */
    }
    return { ok: false, reason: `runner error: ${e.message.split('\n')[0]}`, dir, ms: Date.now() - t0 };
  } finally {
    // the next flow, or the retry, starts on the device's own display
    if (flow.phases?.some(p => p.display)) driver.resetDisplay(dev);
    await log?.stop();
  }
}

async function attemptFlow(platform, driver, dev, flow, dir, onLog) {
  driver.install(dev, appPath(platform, variantOf(flow)), { approximate: flow.permissions?.location === 'approximate' });
  if (flow.replay) {
    // A fresh tunnel after each install, then a clean log: connections the previous app left in the old tunnel must not reach the
    // server as this flow's requests (README, "The replay build").
    driver.reverse(dev, new URL(REPLAY_ORIGIN).port);
    replay.reset({ ...flow.replay, target: platform });
  }
  driver.permissions(dev, flow.permissions ?? {});
  if (flow.at) driver.location(dev, flow.at);
  onLog(driver.logs(dev, join(dir, 'app.log')));
  current = { driver, dev, dir, notes: [] };
  // A flow is one Maestro file, or phases: Maestro files with runner steps between them that need the OS rather than the UI (a
  // simulated ride along a route, which only the OS's own location playback does realistically enough for the native matcher; killing
  // the WebView's process; see README).
  let r = { status: 0, stdout: '' },
    out = '';
  // When the scenario last changed (or the app was started): a `waitFor` counts only requests from then on. An earlier request was
  // answered in the previous scenario, or sent before the app was started and may have been given up on.
  let since = Date.now();
  for (const [i, phase] of (flow.phases ?? [flow.file]).entries()) {
    if (typeof phase !== 'string') {
      if (phase.drive) {
        out += `[runner ${clock()}] drive ${phase.drive.length} points at ${phase.speed} m/s\n`;
        await driver.drive(dev, phase.drive, phase.speed, phase.measured);
      } else if (phase.waitMs) {
        out += `[runner ${clock()}] wait ${phase.waitMs} ms\n`;
        await new Promise(r => setTimeout(r, phase.waitMs));
      } else if (phase.resetWebView) {
        out += `[runner ${clock()}] kill the WebView content process\n`;
        await driver.resetWebView(dev);
      } else if (phase.kill) {
        out += `[runner ${clock()}] kill the app's process\n`;
        await driver.kill(dev);
      } else if (phase.stopApp) {
        out += `[runner ${clock()}] stop the app from the list of active apps\n`;
        await driver.stopApp(dev);
      } else if (phase.started) {
        out += `[runner ${clock()}] wait for the system to start the app\n`;
        await driver.started(dev, phase.started);
      } else if (phase.launch) {
        out += `[runner ${clock()}] launch the app\n`;
        since = Date.now();
        driver.launch(dev);
      } else if (phase.replay) {
        // First let requests the app made during the last Maestro phase arrive (README: Android holds them in the adb tunnel) and be
        // answered in the old scenario, so the new one only answers the app's next attempt, which a later `waitFor` waits for.
        await new Promise(res => setTimeout(res, TUNNEL_FLUSH_MS));
        out += `[runner ${clock()}] replay ${JSON.stringify(phase.replay)}\n`;
        since = Date.now();
        replay.set(phase.replay);
      } else if (phase.waitFor) {
        out += `[runner ${clock()}] wait for ${phase.waitFor.path} ${phase.waitFor.scenario ?? ''}\n`;
        try {
          await replay.waitFor({ ...phase.waitFor, since }, phase.timeout ?? 120_000);
        } catch (e) {
          r = { status: 1, reason: e.message };
          break;
        }
      } else if (phase.display) {
        out += `[runner ${clock()}] display ${JSON.stringify(phase.display)}\n`;
        driver.display(dev, phase.display);
      } else if (phase.screen) {
        // The screen as it settles: a turn or a new size takes a moment.
        const file = join(dir, `${phase.shot}.png`);
        let held;
        for (const end = Date.now() + PAGE_CHECK_MS; ;) {
          await new Promise(res => setTimeout(res, 2000));
          driver.screenshot(dev, file);
          const { width, height } = decodePng(readFileSync(file));
          held = width > height ? 'landscape' : 'portrait';
          if (held === phase.screen || Date.now() > end) break;
        }
        out += `[runner ${clock()}] screen: ${held}\n`;
        if (held !== phase.screen) {
          r = { status: 1, reason: `${phase.shot}: the screen is in ${held}, not ${phase.screen}` };
          break;
        }
      } else if (phase.page) {
        let reason;
        for (const end = Date.now() + PAGE_CHECK_MS; ;) {
          try {
            reason = await driver.evaluate(dev, phase.page);
          } catch (e) {
            reason = e.message;
          }
          if (!reason || Date.now() > end) break;
          await new Promise(res => setTimeout(res, 1000));
        }
        out += `[runner ${clock()}] page: ${reason || 'ok'}\n`;
        if (phase.shot) {
          await new Promise(res => setTimeout(res, 2000)); // the check lays the page out; the emulator shows that frame a moment later
          driver.screenshot(dev, join(dir, `${phase.shot}.png`));
        }
        if (reason) {
          r = { status: 1, reason };
          break;
        }
      } else if (phase.notifications) {
        // What the app has posted, where the OS can list it (Android). A post or a removal takes a moment.
        if (!driver.notifications) continue;
        let reason;
        for (const end = Date.now() + PAGE_CHECK_MS; ;) {
          reason = phase.notifications(driver.notifications(dev));
          if (!reason || Date.now() > end) break;
          await new Promise(res => setTimeout(res, 1000));
        }
        out += `[runner ${clock()}] notifications: ${reason ?? 'ok'}\n`;
        if (reason) {
          r = { status: 1, reason };
          break;
        }
      } else if (phase.alerts) {
        // How often the newest get-off alert sounded or vibrated, where the OS says (Android). Then its last banner, over the journey bar, goes.
        const count = () => driver.alerts?.(dev);
        const end = Date.now() + ALERTS_MS;
        while (Date.now() < end && (count() ?? 0) < phase.alerts) await new Promise(res => setTimeout(res, 1000));
        const n = count();
        const reason = n === undefined || n === phase.alerts ? undefined : `the alert sounded ${n} times, not ${phase.alerts}`;
        out += `[runner ${clock()}] alerts: ${reason ?? n ?? 'not counted here'}\n`;
        if (reason) {
          r = { status: 1, reason };
          break;
        }
        await new Promise(res => setTimeout(res, 8000));
      } else if (phase.check) {
        // A request the app made during the last Maestro phase may still be in the tunnel (README): let it arrive before reading the log.
        await new Promise(res => setTimeout(res, TUNNEL_FLUSH_MS));
        const reason = phase.check(replay.log);
        out += `[runner ${clock()}] check: ${reason ?? 'ok'}\n`;
        if (reason) {
          r = { status: 1, reason };
          break;
        }
      } else throw Error(`unknown runner step ${JSON.stringify(phase)}`);
      continue;
    }
    const tag = flow.phases ? `-${i}` : '';
    r = await run(
      maestro,
      [
        '--device',
        dev.id,
        'test',
        '--no-ansi',
        '--format',
        'junit',
        '--output',
        join(dir, `junit${tag}.xml`),
        '--debug-output',
        join(dir, `maestro${tag}`),
        '--flatten-debug-output',
        '--test-output-dir',
        dir,
        '-e',
        `PLATFORM=${TARGETS[platform].os}`,
        '-e',
        `RENDERER=${TARGETS[platform].renderer}`,
        '-e',
        `APP_VERSION=${APP_VERSION}`,
        '-e',
        `OTA_VERSION=${OTA_VERSION}`,
        '-e',
        `MAP_WAIT=${MAP_WAIT}`,
        join(project, 'native-e2e/flows', phase),
      ],
      { cwd: dir, env },
    );
    out += `${r.stdout ?? ''}${r.stderr ?? ''}${current.notes.splice(0).join('')}`;
    if (r.status !== 0) break;
  }
  writeFileSync(join(dir, 'maestro.out'), out);
  if (flow.replay) writeFileSync(join(dir, 'replay.json'), JSON.stringify(replay.log, null, 1));
  let ok = r.status === 0,
    reason = ok ? undefined : (r.reason ?? failedStep(r.stdout, dir) ?? `maestro exited ${r.status}`);
  // Every `map-*` screenshot a flow takes must show a drawn map: a blank, white or loading screen fails the flow (accessibility can't see it).
  // Checked before the flow's own `after`, whose comparisons of those screenshots mean nothing when one is blank.
  for (const file of listFiles(dir).filter(f => /\/map-[^/]*\.png$/.test(f))) {
    const shot = basename(file),
      share = detailShare(decodePng(readFileSync(file)));
    writeFileSync(`${file}.detail`, share.toFixed(3));
    if (share < MAP_DRAWN_MIN_DETAIL && ok) {
      ok = false;
      reason = `${shot}: map not drawn (detail ${share.toFixed(2)} < ${MAP_DRAWN_MIN_DETAIL})${tileFailures(join(dir, 'app.log'))}`;
    }
  }
  if (ok && flow.after) {
    const after = await flow.after(driver, dev, dir, replay);
    if (after && after.status !== 0) {
      ok = false;
      reason = after.reason ?? `after check exited ${after.status}`;
    }
  }
  if (!ok) driver.screenshot(dev, join(dir, 'failure.png'));
  return { ok, reason };
}

/**
 * A child process run to the end without blocking the event loop (the map wait above answers while Maestro runs, and logs keep
 * draining): its exit status and output, as spawnSync gives them.
 */
function run(cmd, args, opts) {
  return new Promise(resolve => {
    const child = spawn(cmd, args, { ...opts, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '',
      stderr = '';
    child.stdout.setEncoding('utf8').on('data', d => (stdout += d));
    child.stderr.setEncoding('utf8').on('data', d => (stderr += d));
    child.on('error', e => resolve({ status: null, stdout, stderr: `${stderr}${e.message}\n` }));
    child.on('close', status => resolve({ status, stdout, stderr }));
  });
}

/**
 * Why a map may not have drawn: the basemap requests the app logged as failed during the attempt (any time before this check, so a
 * failure the map later recovered from counts too), e.g. ` (basemap requests failed in this attempt: tiles.example.org: The request
 * timed out. ×3)`. On the CI simulator the tile host has timed out for a minute at a time, which is the network, not the app. Empty
 * when the log names none (or there is no log).
 */
function tileFailures(appLog) {
  let failed;
  try {
    failed = basemapFailures(readFileSync(appLog, 'utf8'));
  } catch {
    return '';
  }
  return failed.length ? ` (basemap requests failed in this attempt: ${failed.join('; ')})` : '';
}

/**
 * Maestro's one-line verdict, e.g. `[Failed] launch (19s) (Assertion is false: "Location is off" is visible)`. Some failures (a bad
 * command argument) leave the verdict without a reason; then the failed command's own message from the debug output.
 */
function failedStep(out = '', dir) {
  const line = out.split('\n').find(l => l.startsWith('[Failed]'));
  const reason = line?.match(/\(\d[^)]*\) \((.*)\)$/)?.[1];
  if (reason) return reason;
  for (const file of listFiles(dir).filter(f => /\/commands-[^/]*\.json$/.test(f))) {
    try {
      const failed = JSON.parse(readFileSync(file, 'utf8')).find(c => c.metadata?.status === 'FAILED' && c.metadata.error?.message);
      if (failed) return `${Object.keys(failed.command ?? {})[0] ?? 'step'}: ${failed.metadata.error.message}`;
    } catch {
      /* not Maestro's JSON */
    }
  }
  return line?.trim();
}
