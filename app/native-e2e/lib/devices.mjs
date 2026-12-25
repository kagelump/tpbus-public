// Device control for the native regression gate: build, find or boot a device, install clean, set permissions, capture logs. Maestro
// drives the UI; everything that needs the OS (install, permissions, logs, screenshots) goes through simctl or adb here.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import {
  copyFileSync,
  cpSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { crashLine } from './app-log.mjs';

export const APP_ID = 'org.hinoka.tpbus';
/** CocoaPods (run by Xcode build phases) fails without a UTF-8 locale. */
const ENV = { ...process.env, LANG: process.env.LANG || 'en_US.UTF-8', LC_ALL: process.env.LC_ALL || 'en_US.UTF-8' };
export const sh = (cmd, args, opts = {}) => execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 256 << 20, env: ENV, ...opts });
const quiet = (cmd, args, opts = {}) => spawnSync(cmd, args, { encoding: 'utf8', env: ENV, ...opts });
const waitFor = async (what, check, timeoutMs, everyMs = 2000) => {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (check()) return;
    await new Promise(r => setTimeout(r, everyMs));
  }
  throw Error(`timed out after ${timeoutMs / 1000} s waiting for ${what}`);
};

/** Metres along a path of [lat, lon] points (equirectangular: fine for a few km). */
export function pathLength(points) {
  let m = 0;
  for (let i = 1; i < points.length; i++) m += metres(points[i - 1], points[i]);
  return m;
}
const metres = ([lat1, lon1], [lat2, lon2]) =>
  Math.hypot((lon2 - lon1) * 111320 * Math.cos(((lat1 + lat2) / 2) * (Math.PI / 180)), (lat2 - lat1) * 111320);
/** The position every `stepS` seconds moving along `points` at `speed` m/s, ending on the last point. */
export function samplePath(points, speed, stepS = 1) {
  const out = [points[0]];
  let leg = 1,
    into = 0;
  const step = speed * stepS;
  while (leg < points.length) {
    const len = metres(points[leg - 1], points[leg]);
    if (into + step <= len) {
      into += step;
      const f = into / len,
        [a, b] = [points[leg - 1], points[leg]];
      out.push([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]);
    } else {
      into -= len;
      leg++;
    }
  }
  if (out.at(-1) !== points.at(-1)) out.push(points.at(-1));
  return out;
}
const pause = ms => new Promise(r => setTimeout(r, ms));

// ---------- iOS Simulator ----------

/** The gate's own simulator, so a run never disturbs one in use: found by name, else created on the newest iOS runtime. */
export const IOS_SIM_NAME = 'tpbus-e2e iPhone 16';
const IOS_DEVICE_TYPE = 'com.apple.CoreSimulator.SimDeviceType.iPhone-16';

export function iosAvailable() {
  if (process.platform !== 'darwin') return 'needs macOS';
  if (quiet('xcrun', ['simctl', 'help']).status !== 0) return 'no Xcode command-line tools (xcrun simctl)';
  return null;
}

export const ios = {
  platform: 'ios',
  async device(name = IOS_SIM_NAME) {
    const { devices } = JSON.parse(sh('xcrun', ['simctl', 'list', 'devices', 'available', '--json']));
    const all = Object.entries(devices).flatMap(([runtime, list]) => list.map(d => ({ ...d, runtime })));
    let sim = all.find(d => d.name === name || d.udid === name);
    if (!sim && name !== IOS_SIM_NAME) throw Error(`no available simulator named or with udid ${name} (xcrun simctl list devices)`);
    if (!sim) {
      const { runtimes } = JSON.parse(sh('xcrun', ['simctl', 'list', 'runtimes', 'available', '--json']));
      const runtime = runtimes
        .filter(r => r.platform === 'iOS')
        .sort((a, b) => a.version.localeCompare(b.version, 'en', { numeric: true }))
        .pop();
      if (!runtime) throw Error('no iOS simulator runtime installed (Xcode > Settings > Components)');
      const udid = sh('xcrun', ['simctl', 'create', name, IOS_DEVICE_TYPE, runtime.identifier]).trim();
      sim = { udid, name, state: 'Shutdown', runtime: runtime.identifier };
    }
    if (sim.state !== 'Booted') quiet('xcrun', ['simctl', 'boot', sim.udid]);
    sh('xcrun', ['simctl', 'bootstatus', sim.udid, '-b'], { stdio: 'ignore' });
    const os = sim.runtime
      .replace(/^.*SimRuntime\./, '')
      .replace(/-/g, '.')
      .replace(/^iOS\./, 'iOS ');
    return { id: sim.udid, name: sim.name, os };
  },
  /** `TPBUS_E2E_IOS_CONFIG=Release` builds what the store ships (optimised Swift), for crashes a Debug build hides. */
  build({ derived }) {
    const config = process.env.TPBUS_E2E_IOS_CONFIG || 'Debug';
    sh(
      'xcodebuild',
      [
        '-workspace',
        'ios/App/App.xcworkspace',
        '-scheme',
        'App',
        '-configuration',
        config,
        '-sdk',
        'iphonesimulator',
        '-derivedDataPath',
        derived,
        '-quiet',
        'build',
      ],
      { stdio: ['ignore', 'inherit', 'inherit'] },
    );
    return join(derived, `Build/Products/${config}-iphonesimulator/App.app`);
  },
  /** Uninstalled first, so each flow starts from a clean store, no saved journey and permissions not yet asked. `approximate`: a copy
   *  of the app that asks for an approximate location (simctl cannot turn Precise Location off, and the Simulator's prompt may not offer it). */
  install(dev, app, { approximate = false } = {}) {
    quiet('xcrun', ['simctl', 'terminate', dev.id, APP_ID]);
    quiet('xcrun', ['simctl', 'uninstall', dev.id, APP_ID]);
    if (!approximate) return void sh('xcrun', ['simctl', 'install', dev.id, app]);
    const tmp = mkdtempSync(join(tmpdir(), 'tpbus-approximate-'));
    try {
      const copy = join(tmp, 'App.app');
      cpSync(app, copy, { recursive: true, verbatimSymlinks: true });
      sh('plutil', ['-replace', 'NSLocationDefaultAccuracyReduced', '-bool', 'YES', join(copy, 'Info.plist')]);
      sh('codesign', ['--force', '--sign', '-', '--preserve-metadata=entitlements', copy]); // the edit broke the seal
      sh('xcrun', ['simctl', 'install', dev.id, copy]);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  },
  /** `location`: granted (always, as the reminder asks) or denied. Otherwise the app's first request shows the OS prompt. */
  permissions(dev, { location }) {
    if (location === 'granted') sh('xcrun', ['simctl', 'privacy', dev.id, 'grant', 'location-always', APP_ID]);
    else if (location === 'denied') sh('xcrun', ['simctl', 'privacy', dev.id, 'revoke', 'location', APP_ID]);
  },
  location(dev, [lat, lon]) {
    quiet('xcrun', ['simctl', 'location', dev.id, 'clear']); // stops a route playback a failed flow may have left running
    sh('xcrun', ['simctl', 'location', dev.id, 'set', `${lat},${lon}`]);
  },
  /** The Simulator's own route playback: one fix a second with speed, course and accuracy, as Core Location reports a real ride. */
  async drive(dev, points, speed) {
    sh('xcrun', ['simctl', 'location', dev.id, 'start', `--speed=${speed}`, '--interval=1', ...points.map(([a, b]) => `${a},${b}`)]);
    await pause((pathLength(points) / speed + 3) * 1000);
  },
  /**
   * Kill the app's WebContent process, as iOS does under memory pressure: the native side (renderer, reminder, location) lives on and
   * the page must come back. The Simulator runs it as a host process under this device's launchd_sim.
   */
  async resetWebView(dev) {
    const ps = () =>
      sh('ps', ['-axo', 'pid=,ppid=,command='])
        .split('\n')
        .map(l => l.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/))
        .filter(Boolean);
    const launchd = ps().find(([, , , cmd]) => cmd.startsWith('launchd_sim') && cmd.includes(dev.id))?.[1];
    if (!launchd) throw Error(`no launchd_sim for ${dev.id}`);
    const webContent = () =>
      ps()
        .filter(([, , ppid, cmd]) => ppid === launchd && /WebContent/.test(cmd))
        .map(([, pid]) => pid);
    const before = webContent();
    if (before.length !== 1) throw Error(`expected the app's one WebContent process, found ${before.length}`);
    process.kill(Number(before[0]), 'SIGKILL');
    await waitFor('a new WebContent process', () => webContent().some(p => p !== before[0]), 30_000, 500);
  },
  /**
   * The app's unified log while the flow runs: its native lines (the WebView console goes to the app's stdout, not here). The stream is
   * restarted when it ends or goes quiet: on the CI simulator `log stream` once went silent about a second in, for every flow of a run
   * (#85), while the app writes several lines a second whenever it runs.
   */
  logs(dev, file) {
    const stream = () =>
      spawn(
        'xcrun',
        ['simctl', 'spawn', dev.id, 'log', 'stream', '--style', 'compact', '--level', 'debug', '--predicate', 'process == "App"'],
        { stdio: ['ignore', 'pipe', 'pipe'] },
      );
    return logSink(stream, file, { quietMs: IOS_LOG_QUIET_MS });
  },
  /** `timeout` (ms): give up (throw) on a screenshot that takes longer. */
  screenshot(dev, file, { timeout } = {}) {
    sh('xcrun', ['simctl', 'io', dev.id, 'screenshot', file], { stdio: 'ignore', timeout });
  },
  /**
   * What went down in this simulator since `since`, for a failed attempt: each crash report the Mac wrote for it, copied to `dir`, and
   * whether the app still runs. A report can come most of a minute after its crash, so this waits that long for the first one.
   */
  async crashes(dev, since, dir) {
    const reports = join(homedir(), 'Library/Logs/DiagnosticReports');
    const found = new Map();
    const look = () => {
      for (const f of existsSync(reports) ? readdirSync(reports) : []) {
        const file = join(reports, f);
        if (!f.endsWith('.ips') || found.has(f) || statSync(file).mtimeMs < since) continue;
        const text = readFileSync(file, 'utf8');
        if (!text.includes(dev.id)) continue; // another simulator's, or the Mac's own
        copyFileSync(file, join(dir, f));
        found.set(f, crashLine(text));
      }
      return found.size > 0;
    };
    await waitFor('a crash report', look, 60_000).catch(() => {});
    const list = quiet('xcrun', ['simctl', 'spawn', dev.id, 'launchctl', 'list'], { timeout: 10_000 }); // "pid status label", the pid a dash once it ended
    const running = list.status !== 0 || new RegExp(`^\\d+\\s.*UIKitApplication:${APP_ID}\\[`, 'm').test(list.stdout);
    return [...found.values(), ...(!running ? ['the app was not running'] : [])];
  },
  cleanup() {}, // the gate's own simulator stays booted for the next run
  reverse() {}, // the Simulator shares the Mac's loopback: 127.0.0.1 is the replay server
  /** Start the installed app, as a tap on its icon would (permissions were set by `permissions`). */
  launch(dev) {
    sh('xcrun', ['simctl', 'launch', dev.id, APP_ID]);
  },
};

// ---------- Android emulator ----------

export function androidSdk() {
  const candidates = [
    process.env.ANDROID_HOME,
    process.env.ANDROID_SDK_ROOT,
    join(homedir(), 'Library/Android/sdk'),
    join(homedir(), 'Android/Sdk'),
  ];
  return candidates.find(p => p && existsSync(join(p, 'platform-tools'))) ?? null;
}
const adbPath = () => {
  const sdk = androidSdk();
  return sdk && existsSync(join(sdk, 'platform-tools/adb')) ? join(sdk, 'platform-tools/adb') : 'adb';
};
const adb = (serial, args, opts) => sh(adbPath(), serial ? ['-s', serial, ...args] : args, opts);

/** `buildOnly`: only the test app is to be built, so no emulator is needed. */
export function androidAvailable(jdk, { buildOnly = false } = {}) {
  const sdk = androidSdk();
  if (!sdk) return 'no Android SDK (set $ANDROID_HOME)';
  if (!jdk) return 'no JDK 21 (install Android Studio, or set $TPBUS_JAVA_HOME)';
  if (!buildOnly && !existsSync(join(sdk, 'emulator/emulator')) && !runningEmulator())
    return 'no Android emulator installed and none running';
  return null;
}

/** Running emulators (never physical devices) with their AVD names. */
function runningEmulators() {
  const r = quiet(adbPath(), ['devices']);
  if (r.status !== 0) return [];
  return [...r.stdout.matchAll(/^(emulator-\d+)\s+device$/gm)].map(([, serial]) => ({
    serial,
    avd: quiet(adbPath(), ['-s', serial, 'emu', 'avd', 'name']).stdout?.split('\n')[0].trim() ?? '',
  }));
}
const runningEmulator = () => runningEmulators()[0]?.serial ?? null;
/** The emulator this run booted itself, shut down by `cleanup()`; one the user started is left running. */
let booted = null;

export const android = {
  platform: 'android',
  /**
   * The running emulator of AVD `avd` (any running emulator when `avd` is not given), else that AVD (or the first one) booted headless
   * and shut down again by `cleanup()`. Physical devices are never picked: this gate uninstalls the app and toggles airplane mode.
   */
  async device(avd) {
    let serial = runningEmulators().find(e => !avd || e.avd === avd)?.serial;
    if (!serial) {
      const emulator = join(androidSdk(), 'emulator/emulator');
      const avds = sh(emulator, ['-list-avds']).split('\n').filter(Boolean);
      const name = avd ?? avds[0];
      if (!name || !avds.includes(name)) throw Error(`no AVD ${avd ? `named ${avd}` : 'found'} (Android Studio > Device Manager)`);
      const before = new Set(runningEmulators().map(e => e.serial));
      spawn(emulator, ['-avd', name, '-no-window', '-no-audio', '-no-boot-anim', '-no-snapshot-save'], {
        stdio: 'ignore',
        detached: true,
      }).unref();
      await waitFor('the emulator to appear', () => !!(serial = runningEmulators().find(e => !before.has(e.serial))?.serial), 120_000);
      booted = serial;
    }
    await waitFor(
      'Android to finish booting',
      () => quiet(adbPath(), ['-s', serial, 'shell', 'getprop', 'sys.boot_completed']).stdout?.trim() === '1',
      240_000,
    );
    const release = adb(serial, ['shell', 'getprop', 'ro.build.version.release']).trim(),
      model = adb(serial, ['shell', 'getprop', 'ro.product.model']).trim(),
      name = adb(serial, ['emu', 'avd', 'name']).split('\n')[0].trim();
    return { id: serial, name: `${name} (${model})`, os: `Android ${release}` };
  },
  /** Builds the Debug APK and copies it to `apk`, so a later Gradle or Android Studio build (on live data) cannot replace the test build. */
  build({ jdk, apk }) {
    sh('./gradlew', ['assembleDebug', '--console=plain', '--quiet'], {
      cwd: 'android',
      env: { ...ENV, JAVA_HOME: jdk },
      stdio: ['ignore', 'inherit', 'inherit'],
    });
    mkdirSync(dirname(apk), { recursive: true });
    copyFileSync('android/app/build/outputs/apk/debug/app-debug.apk', apk);
    return apk;
  },
  cleanup() {
    if (booted) quiet(adbPath(), ['-s', booted, 'emu', 'kill']);
    booted = null;
  },
  /**
   * The emulator's 127.0.0.1:`port` reaches the Mac's (the replay server), as the Simulator's does. The tunnel goes through adb and
   * holds new connections at times (while a Maestro session is connected, or when set before the app was reinstalled), so it is set
   * again for each flow and flows make their network requests between Maestro phases (README, "The replay build").
   */
  reverse(dev, port) {
    quiet(adbPath(), ['-s', dev.id, 'reverse', '--remove', `tcp:${port}`]); // drops what the old tunnel still holds
    adb(dev.id, ['reverse', `tcp:${port}`, `tcp:${port}`]);
  },
  /** Start the installed app, as a tap on its icon would (permissions were set by `permissions`). */
  launch(dev) {
    adb(dev.id, ['shell', 'am', 'start', '-n', `${APP_ID}/.MainActivity`]);
  },
  install(dev, apk) {
    dismissForeignAnr(dev);
    quiet(adbPath(), ['-s', dev.id, 'uninstall', APP_ID]);
    adb(dev.id, ['install', apk]);
  },
  /** Runtime permissions as the app would hold them after the user answered: location (`granted`, `approximate` for coarse only, or
   *  `denied`) and notifications. */
  permissions(dev, { location, notifications = 'granted' }) {
    const set = (perm, state) => quiet(adbPath(), ['-s', dev.id, 'shell', 'pm', state === 'granted' ? 'grant' : 'revoke', APP_ID, perm]);
    if (location) {
      set('android.permission.ACCESS_FINE_LOCATION', location);
      set('android.permission.ACCESS_COARSE_LOCATION', location === 'approximate' ? 'granted' : location);
    }
    if (notifications) set('android.permission.POST_NOTIFICATIONS', notifications);
  },
  /** `speed`: what the GPS says of it, in m/s; it says 0 otherwise. */
  location(dev, [lat, lon], speed) {
    const measured = speed === undefined ? [] : ['20', '10', (speed * 1.94384).toFixed(1)]; // altitude, satellites, knots
    adb(dev.id, ['emu', 'geo', 'fix', String(lon), String(lat), ...measured]); // longitude first
  },
  /** One emulator GPS fix a second along the path (the emulator has no route playback of its own). `measured`: with the speed. */
  async drive(dev, points, speed, measured = false) {
    for (const p of samplePath(points, speed)) {
      const t = Date.now();
      this.location(dev, p, measured ? speed : undefined);
      await pause(Math.max(0, 1000 - (Date.now() - t)));
    }
  },
  /**
   * Crash the app's WebView renderer, as Android does under memory pressure, through the Debug build's DevTools socket (the Play
   * emulator image has no root to kill it). The app must survive it (onRenderProcessGone) and its page come back.
   */
  async resetWebView(dev) {
    const pid = () => quiet(adbPath(), ['-s', dev.id, 'shell', 'pidof', APP_ID]).stdout?.trim();
    const app = pid();
    if (!app) throw Error('the app is not running');
    // The app's own DevTools socket names its page: a new page id after the crash proves this app's renderer was replaced (a renderer
    // pid could belong to another WebView app on the device).
    const port = adb(dev.id, ['forward', 'tcp:0', `localabstract:webview_devtools_remote_${app}`]).trim();
    const pageId = async () => {
      try {
        return (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(p => p.type === 'page')?.id;
      } catch {
        return undefined; // the socket is gone with the app, or not back yet
      }
    };
    try {
      const pages = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
      const page = pages.find(p => p.type === 'page');
      if (!page) throw Error('no WebView page to crash');
      await new Promise((resolve, reject) => {
        let sent = false;
        // A socket still open after the send proves nothing either way (a handled crash may keep it); the page check below decides.
        const timer = setTimeout(() => (sent ? resolve() : reject(Error('could not reach the WebView over DevTools'))), 10_000);
        const ws = new WebSocket(page.webSocketDebuggerUrl);
        ws.onopen = () => (ws.send(JSON.stringify({ id: 1, method: 'Page.crash' })), (sent = true));
        // Once Page.crash is sent the socket dies with the renderer (an error, a close, or both); the checks below prove it.
        const settle = () => (clearTimeout(timer), sent ? resolve() : reject(Error('could not reach the WebView over DevTools')));
        ws.onclose = settle;
        ws.onerror = settle;
      });
      // The crash must be real: the app died with it, or the app lives on with a new page in a new renderer.
      const end = Date.now() + 20_000;
      for (;;) {
        await pause(1000);
        if (pid() !== app) break;
        const id = await pageId();
        if (id && id !== page.id) break;
        if (Date.now() > end) throw Error('the WebView page was not replaced after Page.crash');
      }
    } finally {
      quiet(adbPath(), ['-s', dev.id, 'forward', '--remove', `tcp:${port}`]);
    }
    await pause(3000); // the app dies just after its renderer when nothing handles the crash
    if (pid() !== app) throw Error('the app process died when its WebView renderer crashed');
  },
  /**
   * The rider's display settings, as Settings (or a turn, or a fold) sets them while the app runs: `fontScale`, `density` (Display size,
   * dpi), `size` ("1600x2560"), `rotation` (0-3, held there) and `gestures` (Back by a swipe from a side, not a button). Only what is named changes; `resetDisplay` puts all of it back.
   */
  display(dev, { fontScale, density, size, rotation, gestures }) {
    const shell = (...args) => adb(dev.id, ['shell', ...args]);
    if (fontScale !== undefined) shell('settings', 'put', 'system', 'font_scale', String(fontScale));
    if (size !== undefined) shell('wm', 'size', size);
    if (density !== undefined) shell('wm', 'density', String(density));
    if (rotation !== undefined) {
      shell('settings', 'put', 'system', 'accelerometer_rotation', '0');
      shell('settings', 'put', 'system', 'user_rotation', String(rotation));
    }
    if (gestures !== undefined)
      shell(
        'cmd',
        'overlay',
        'enable-exclusive',
        '--category',
        `com.android.internal.systemui.navbar.${gestures ? 'gestural' : 'threebutton'}`,
      );
  },
  resetDisplay(dev) {
    this.display(dev, { fontScale: 1, density: 'reset', size: 'reset', rotation: 0 });
  },
  /** What `expression` gives in the app's page (a Debug build's WebView answers DevTools). Throws when the page cannot be reached. */
  async evaluate(dev, expression) {
    const app = quiet(adbPath(), ['-s', dev.id, 'shell', 'pidof', APP_ID]).stdout?.trim();
    if (!app) throw Error('the app is not running');
    const port = adb(dev.id, ['forward', 'tcp:0', `localabstract:webview_devtools_remote_${app}`]).trim();
    try {
      const page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(p => p.type === 'page');
      if (!page) throw Error('no WebView page');
      const ws = new WebSocket(page.webSocketDebuggerUrl);
      try {
        return await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(Error('the page did not answer')), 10_000);
          const settle = (done, value) => (clearTimeout(timer), done(value));
          ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }));
          ws.onerror = () => settle(reject, Error('could not reach the page over DevTools'));
          ws.onmessage = ({ data }) => {
            const { id, result, error } = JSON.parse(data);
            if (id !== 1) return;
            if (error) return settle(reject, Error(`DevTools: ${error.message}`));
            const thrown = result?.exceptionDetails;
            if (thrown) settle(reject, Error(thrown.exception?.description ?? thrown.text));
            else settle(resolve, result?.result?.value);
          };
        });
      } finally {
        ws.close();
      }
    } finally {
      quiet(adbPath(), ['-s', dev.id, 'forward', '--remove', `tcp:${port}`]);
    }
  },
  /** End the app's process as Android does when it needs the memory: no code of the app runs. The Debug build may do it to itself (run-as). */
  async kill(dev) {
    const pid = () => quiet(adbPath(), ['-s', dev.id, 'shell', 'pidof', APP_ID]).stdout?.trim();
    const app = pid();
    if (!app) throw Error('the app is not running');
    adb(dev.id, ['shell', 'input', 'keyevent', 'KEYCODE_HOME']);
    await pause(3000);
    adb(dev.id, ['shell', 'run-as', APP_ID, 'kill', '-9', app]);
    await waitFor("the app's process to end", () => pid() !== app, 10_000, 200);
  },
  /** Stop beside the app in the system's list of active apps (Android 13 and later). */
  async stopApp(dev) {
    adb(dev.id, ['shell', 'input', 'keyevent', 'KEYCODE_HOME']);
    await pause(3000);
    adb(dev.id, ['shell', 'cmd', 'activity', 'stop-app', APP_ID]);
    await waitFor(
      "the app's process to end",
      () => !quiet(adbPath(), ['-s', dev.id, 'shell', 'pidof', APP_ID]).stdout?.trim(),
      10_000,
      200,
    );
  },
  /** The system starts the app's process by itself, as an alarm of the app's does. */
  async started(dev, timeout) {
    await waitFor(
      'the system to start the app',
      () => !!quiet(adbPath(), ['-s', dev.id, 'shell', 'pidof', APP_ID]).stdout?.trim(),
      timeout,
      1000,
    );
  },
  /** The app's posted notifications (title and text), for flows that check what the OS was asked to show. */
  notifications(dev) {
    return adb(dev.id, ['shell', 'dumpsys', 'notification', '--noredact'])
      .split('\n')
      .filter(l => l.includes(APP_ID) || /android\.(title|text)=/.test(l))
      .join('\n');
  },
  /** How often the app's newest get-off alert sounded or vibrated, by the system's event log: "notification_alert: [key,buzz,beep,...]". */
  alerts(dev) {
    const seen = [
      ...adb(dev.id, ['logcat', '-b', 'events', '-d', '-s', 'notification_alert']).matchAll(
        /notification_alert\s*(?:\(\s*\d+\))?:\s*\[(\d+\|org\.hinoka\.tpbus\|1422\|[^,]+),(\d),(\d)/g,
      ),
    ].filter(([, , buzz, beep]) => buzz === '1' || beep === '1');
    return seen.filter(([, key]) => key === seen.at(-1)[1]).length;
  },
  logs(dev, file) {
    adb(dev.id, ['logcat', '-c']);
    return logSink(() => spawn(adbPath(), ['-s', dev.id, 'logcat', '-v', 'time'], { stdio: ['ignore', 'pipe', 'pipe'] }), file);
  },
  /** `timeout` (ms): give up (write nothing) on a screenshot that takes longer. */
  screenshot(dev, file, { timeout } = {}) {
    const r = spawnSync(adbPath(), ['-s', dev.id, 'exec-out', 'screencap', '-p'], { maxBuffer: 64 << 20, timeout });
    if (r.status === 0) writeFileSync(file, r.stdout);
  },
};

/**
 * A slow emulator (SwiftShader on a CI runner's few cores) can leave another app, usually the launcher, not responding; Android then
 * puts its "isn't responding" dialog over everything, and every flow after it fails on a screen it cannot see past. Stopping that app
 * takes its dialog down (the launcher comes back when Home is next needed). The app under test is never stopped here: its own ANR or
 * crash dialog is a finding, and uninstalling it before each flow clears it anyway.
 */
function dismissForeignAnr(dev) {
  const windows = () => quiet(adbPath(), ['-s', dev.id, 'shell', 'dumpsys', 'window', 'windows']).stdout ?? '';
  const stuck = () => [
    ...new Set([...windows().matchAll(/Application (?:Not Responding|Error): ([\w.]+)/g)].map(m => m[1]).filter(p => p !== APP_ID)),
  ];
  const before = stuck();
  for (const pkg of before) {
    console.log(`[native-e2e] ${pkg} is not responding on ${dev.id}: stopping it to clear its dialog`);
    quiet(adbPath(), ['-s', dev.id, 'shell', 'am', 'force-stop', pkg]);
  }
  if (before.length && stuck().length) console.log(`[native-e2e] a system dialog is still up on ${dev.id}: ${stuck().join(', ')}`);
}

/** No line from the iOS log stream for this long: it is taken for dead and restarted (an app that is not running writes nothing, so a
 * restart also happens before launch and between phases; it costs one note in the log). */
const IOS_LOG_QUIET_MS = 30_000;

/**
 * Streams a child's output to a file; `stop()` ends the child and resolves once the file is closed (or after 5 s, whatever the child
 * does). A log that fails is noted in the file, never a reason for the run to crash. `start` spawns the child. With `quietMs`, a child
 * that ends, or writes nothing for that long, is replaced by a new one (one that ended, after `retryMs`), each restart noted in the
 * file; after `maxRestarts` restarts in a row with no line from any of them, the log is given up.
 */
export function logSink(start, file, { quietMs, retryMs = 1000, maxRestarts = 10 } = {}) {
  const out = createWriteStream(file);
  out.on('error', () => {});
  let child = null,
    lastLine = Date.now(),
    fruitless = 0, // restarts since a stream last wrote a line
    stopped = false,
    gaveUp = false,
    pending = null;
  const note = msg => out.write(`[native-e2e ${new Date().toISOString().slice(11, 23)}] ${msg}\n`);
  const launch = () => {
    lastLine = Date.now();
    let c;
    try {
      c = child = start();
    } catch (e) {
      child = null;
      note(`log capture failed: ${e.message}`);
      if (quietMs) restart('could not start', retryMs);
      return;
    }
    c.stdout.on('data', () => ((lastLine = Date.now()), (fruitless = 0)));
    c.stdout.pipe(out, { end: false });
    c.stderr.pipe(out, { end: false });
    c.on('error', e => note(`log capture failed: ${e.message}`));
    c.exited = new Promise(r => c.on('close', r));
    if (quietMs) c.on('close', () => c === child && restart('ended', retryMs));
  };
  const restart = (why, delayMs = 0) => {
    if (stopped || pending || gaveUp) return;
    if (fruitless >= maxRestarts) {
      gaveUp = true;
      clearInterval(watch);
      note(`log stream ${why}: given up after ${maxRestarts} restarts without a line`);
      return;
    }
    fruitless++;
    const old = child;
    child = null;
    note(`log stream ${why}: restarted (${fruitless})`);
    if (old) {
      old.stdout.unpipe(out);
      old.stderr.unpipe(out);
      // SIGTERM first: simctl passes it on to the simulator's `log`, which a SIGKILL would leave running there.
      old.kill('SIGTERM');
      setTimeout(() => old.exitCode === null && old.signalCode === null && old.kill('SIGKILL'), 5000).unref();
    }
    pending = setTimeout(() => {
      pending = null;
      if (!stopped) launch();
    }, delayMs);
  };
  const watch = quietMs
    ? setInterval(() => child && Date.now() - lastLine > quietMs && restart(`quiet for ${quietMs / 1000} s`), Math.min(1000, quietMs / 2))
    : null;
  launch();
  return {
    async stop() {
      stopped = true;
      clearInterval(watch);
      clearTimeout(pending);
      if (child) {
        child.kill('SIGTERM');
        await Promise.race([child.exited, pause(5000)]);
        if (child.exitCode === null) child.kill('SIGKILL');
      }
      await new Promise(r => out.end(r));
    },
  };
}

export function maestroBin() {
  const home = join(homedir(), '.maestro/bin/maestro');
  if (existsSync(home)) return home;
  return quiet('maestro', ['--version']).status === 0 ? 'maestro' : null;
}

export function listFiles(dir) {
  return existsSync(dir) ? readdirSync(dir, { recursive: true }).map(f => join(dir, String(f))) : [];
}
