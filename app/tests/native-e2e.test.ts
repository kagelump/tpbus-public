import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync, gunzipSync, gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { shouldUpdate, verifyManifest } from '../src/ota';
import {
  CAMERA_MOVED_MIN,
  CAMERA_SAME_MAX,
  changedShare,
  colourPixels,
  decodePng,
  detailShare,
  MAP_DRAWN_MIN_DETAIL,
  // @ts-expect-error plain .mjs helpers of the native gate (native-e2e/), no type declarations
} from '../native-e2e/lib/png.mjs';
import {
  cameraChecks,
  cameraFailure,
  DEFAULT_TARGETS,
  exitCode,
  dotFailure,
  FLOWS,
  noBundleDownload,
  summarize,
  TARGETS,
  variantOf,
  verdict,
  // @ts-expect-error plain .mjs helpers of the native gate (native-e2e/), no type declarations
} from '../native-e2e/flows.mjs';
// @ts-expect-error plain .mjs helpers of the native gate (native-e2e/), no type declarations
import * as replay from '../native-e2e/lib/replay.mjs';
// @ts-expect-error plain .mjs helpers of the native gate (native-e2e/), no type declarations
import { basemapFailures, crashLine } from '../native-e2e/lib/app-log.mjs';
// @ts-expect-error plain .mjs helpers of the native gate (native-e2e/), no type declarations
import { logSink } from '../native-e2e/lib/devices.mjs';

/** An RGBA PNG from a pixel function, each row with the given filter type (the decoder must undo all five). */
function png(width: number, height: number, pixel: (x: number, y: number) => number[], filter = (y: number) => y % 5) {
  const rows: Buffer[] = [];
  let prev = Buffer.alloc(width * 4);
  for (let y = 0; y < height; y++) {
    const cur = Buffer.from(Array.from({ length: width }, (_, x) => pixel(x, y)).flat());
    const f = filter(y),
      out = Buffer.alloc(width * 4 + 1);
    out[0] = f;
    for (let i = 0; i < cur.length; i++) {
      const at = (buf: Buffer, j: number) => (j >= 0 ? (buf[j] ?? 0) : 0);
      const a = at(cur, i - 4),
        b = at(prev, i),
        c = at(prev, i - 4);
      const p = a + b - c,
        paeth = Math.abs(p - a) <= Math.abs(p - b) && Math.abs(p - a) <= Math.abs(p - c) ? a : Math.abs(p - b) <= Math.abs(p - c) ? b : c;
      const pred = [0, a, b, (a + b) >> 1, paeth][f] ?? 0;
      out[i + 1] = (at(cur, i) - pred) & 255;
    }
    rows.push(out);
    prev = cur;
  }
  const chunk = (type: string, body: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(body.length);
    return Buffer.concat([len, Buffer.from(type, 'latin1'), body, Buffer.alloc(4)]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(Buffer.concat(rows))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

describe('native gate screenshot check', () => {
  it('decodes every PNG row filter', () => {
    const pixel = (x: number, y: number) => [(x * 7 + y) & 255, (y * 13) & 255, (x * y) & 255, 255];
    const img = decodePng(png(9, 10, pixel));
    expect([img.width, img.height, img.channels]).toEqual([9, 10, 4]);
    for (let y = 0; y < 10; y++)
      for (let x = 0; x < 9; x++) expect([...img.data.subarray((y * 9 + x) * 4, (y * 9 + x) * 4 + 4)]).toEqual(pixel(x, y));
  });

  it('tells a drawn map from a blank, flat or loading screen', () => {
    const w = 200,
      h = 400;
    const share = (pixel: (x: number, y: number) => number[]) => detailShare(decodePng(png(w, h, pixel, () => 1)));
    const white = share(() => [255, 255, 255, 255]);
    const flat = share(() => [220, 232, 222, 255]);
    // a centred image on a flat background, like the loading screen
    const loading = share((x, y) =>
      Math.abs(x - 100) < 30 && Math.abs(y - 120) < 30 ? [(x * 9) & 255, 80, 60, 255] : [236, 244, 238, 255],
    );
    // streets every 20 px both ways, like map tiles
    const streets = share((x, y) => (x % 20 < 3 || y % 20 < 3 ? [120, 120, 120, 255] : [236, 244, 238, 255]));
    expect(white).toBe(0);
    expect(flat).toBe(0);
    expect(loading).toBeLessThan(MAP_DRAWN_MIN_DETAIL);
    expect(streets).toBeGreaterThan(MAP_DRAWN_MIN_DETAIL);
  });

  it('tells a camera that moved from the same camera again', () => {
    const w = 200,
      h = 400;
    // streets every 20 px both ways (offset by dx, dy), with a bus marker at (bx, by) or none
    const map = (dx: number, dy: number, bus?: [number, number]) =>
      decodePng(
        png(w, h, (x, y) =>
          bus && Math.abs(x - bus[0]) < 6 && Math.abs(y - bus[1]) < 6
            ? [20, 120, 60, 255]
            : (x + dx) % 20 < 3 || (y + dy) % 20 < 3
              ? [40, 40, 40, 255]
              : [236, 244, 238, 255],
        ),
      );
    const still = map(0, 0);
    expect(changedShare(still, map(0, 0))).toBe(0);
    // a bus marker that moved between the shots changes a tile or two, not the camera
    expect(changedShare(map(0, 0, [40, 80]), map(0, 0, [70, 100]))).toBeLessThanOrEqual(CAMERA_SAME_MAX);
    // the map shifted under a taller sheet, or panned
    expect(changedShare(still, map(0, 9))).toBeGreaterThanOrEqual(CAMERA_MOVED_MIN);
    expect(changedShare(still, map(7, 0))).toBeGreaterThanOrEqual(CAMERA_MOVED_MIN);
    expect(() => changedShare(still, decodePng(png(w, h + 1, () => [0, 0, 0, 255])))).toThrow('differ in size');
    // too small for one whole tile in the region: an error, never a vacuous "same"
    const tiny = decodePng(png(20, 40, () => [0, 0, 0, 255]));
    expect(() => changedShare(tiny, tiny)).toThrow('too small');
  });

  it('fails a camera check that did not hold, and one that is neither moved nor the same', () => {
    expect(cameraFailure(['a', 'b', 'moved'], 0.9)).toBeUndefined();
    expect(cameraFailure(['a', 'b', 'same'], 0.05)).toBeUndefined();
    expect(cameraFailure(['a', 'b', 'moved'], 0.1)).toMatch(/^a → b: the camera did not move/);
    expect(cameraFailure(['a', 'b', 'same'], 0.9)).toMatch(/^a → b: not the same camera/);
    const between = (CAMERA_SAME_MAX + CAMERA_MOVED_MIN) / 2;
    expect(cameraFailure(['a', 'b', 'moved'], between)).toBeTruthy();
    expect(cameraFailure(['a', 'b', 'same'], between)).toBeTruthy();
  });

  it("runs a flow's camera checks on its screenshots and writes every share", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'camera-')),
      shots = join(dir, 'screenshots');
    mkdirSync(shots);
    const streets = (dx: number) => png(60, 120, (x, y) => ((x + dx) % 20 < 3 || y % 20 < 3 ? [40, 40, 40, 255] : [236, 244, 238, 255]));
    writeFileSync(join(shots, 'map-a.png'), streets(0));
    writeFileSync(join(shots, 'map-b.png'), streets(7));
    writeFileSync(join(shots, 'map-c.png'), streets(0));
    const ok = cameraChecks([
      ['map-a', 'map-b', 'moved'],
      ['map-a', 'map-c', 'same'],
    ]);
    expect(await ok(null, null, dir)).toBeUndefined();
    expect(readFileSync(join(dir, 'camera-checks.txt'), 'utf8')).toBe(
      'map-a → map-b: moved, 1.000 changed\nmap-a → map-c: same, 0.000 changed\n',
    );
    const bad = await cameraChecks([['map-a', 'map-c', 'moved']])(null, null, dir);
    expect(bad).toEqual({ status: 1, reason: expect.stringMatching(/^map-a → map-c: the camera did not move/) });
    // A missing screenshot fails its check and keeps the shares found before it.
    const missing = await cameraChecks([
      ['map-a', 'map-b', 'moved'],
      ['map-a', 'map-gone', 'same'],
    ])(null, null, dir);
    expect(missing).toEqual({ status: 1, reason: expect.stringMatching(/^map-a → map-gone: .*ENOENT/) });
    expect(readFileSync(join(dir, 'camera-checks.txt'), 'utf8')).toMatch(
      /^map-a → map-b: moved, 1\.000 changed\nmap-a → map-gone: same, not compared/,
    );
  });

  it('tells a live dot from an old one by its colour', () => {
    const dot = (c: number[]) =>
      decodePng(png(400, 400, (x: number, y: number) => (Math.hypot(x - 200, y - 200) < 20 ? [...c, 255] : [230, 230, 225, 255])));
    const count = (p: ReturnType<typeof dot>) => ({ blue: colourPixels(p, [41, 128, 255]), grey: colourPixels(p, [138, 153, 168]) });
    const live = count(dot([41, 128, 255])),
      old = count(dot([138, 153, 168]));
    expect(live.blue).toBeGreaterThan(1200);
    expect(old).toEqual({ blue: 0, grey: live.blue });
    expect(dotFailure(live, old)).toBeUndefined();
    expect(dotFailure(live, live)).toContain('did not go away');
    expect(dotFailure(live, { blue: 0, grey: 0 })).toContain('no grey dot');
  });

  it('rejects images it cannot read rather than passing them', () => {
    expect(() => decodePng(Buffer.from('not a png'))).toThrow('not a PNG');
  });
});

describe('native gate flows and report', () => {
  it('declares where each flow runs, and why not elsewhere', () => {
    const names = FLOWS.map((f: { name: string }) => f.name);
    expect(new Set(names).size).toBe(names.length);
    for (const f of FLOWS) {
      expect(f.file).toMatch(/\.yaml$/);
      for (const p of ['ios', 'android']) if (!f.platforms.includes(p)) expect(f.unsupported?.[p]).toBeTruthy();
    }
  });

  it('runs the shipped renderers by default and builds others only on request', () => {
    expect(DEFAULT_TARGETS).toEqual(['ios', 'android']);
    for (const t of DEFAULT_TARGETS) expect(TARGETS[t].build).toEqual({});
    expect(TARGETS['android-native']).toEqual({ os: 'android', renderer: 'native', build: { VITE_ANDROID_NATIVE_RENDERER: '1' } });
    for (const f of FLOWS)
      for (const key of [...Object.keys(f.known ?? {}), ...Object.keys(f.unsupported ?? {})]) expect(TARGETS).toHaveProperty([key]);
  });

  it('never reports a flow that did not run as passed', () => {
    const text = summarize({
      commit: 'abc1234',
      dirty: true,
      versions: { maestro: '2.5.1', xcode: 'Xcode 26.3' },
      results: [
        { flow: 'launch', platform: 'ios', device: 'sim', os: 'iOS 26.3', status: 'passed', seconds: 30 },
        { flow: 'launch', platform: 'android', status: 'not-run', reason: 'no Android SDK' },
        { flow: 'offline', platform: 'ios', status: 'unsupported', reason: 'no network toggle' },
        { flow: 'menus', platform: 'ios', device: 'sim', os: 'iOS 26.3', status: 'known', seconds: 80, reason: 'colours unchanged' },
        { flow: 'offline', platform: 'android', device: 'emu', os: 'Android 16', status: 'flaky', seconds: 40, reason: 'failed first: x' },
      ],
    });
    expect(text).toContain('abc1234 (uncommitted changes)');
    expect(text).toContain('| launch | pass (30 s) | not run |');
    expect(text).toContain('| offline | unsupported | FLAKY (40 s) |');
    expect(text).toContain('- android launch (not run): no Android SDK');
    expect(text).toContain('| menus | known issue (80 s) |');
    expect(text).toContain('- ios menus (known issue): colours unchanged');
  });
});

describe('native gate app log', () => {
  it('names the basemap requests the app logged as failed, by host and error', () => {
    const line = (url: string, error: string) =>
      `2026-01-01 00:00:00.000 Df App[1:2] (Foundation) [tpbus] MapLibre error: Requesting: ${url} failed with error: Error Domain=NSURLErrorDomain Code=-1001 "${error}" UserInfo={x=1}`;
    const log = [
      line('https://tiles.example.org/planet', 'The request timed out.'),
      'unrelated line',
      line('https://tiles.example.org/fonts/Noto Sans Bold/0-255.pbf', 'The request timed out.'), // a space in the URL
      line('https://tiles.example.org/planet', 'A TLS error caused the secure connection to fail.'),
      '[tpbus] MapLibre error: [event]:Style [code]:-1 [message]:Failed to load source openmaptiles: The request timed out.',
    ].join('\n');
    expect(basemapFailures(log)).toEqual([
      'tiles.example.org: The request timed out. ×2',
      'tiles.example.org: A TLS error caused the secure connection to fail.',
    ]);
    expect(basemapFailures('no map errors here')).toEqual([]);
  });

  it("names the process that crashed and where, from the Mac's crash report", () => {
    const report = {
      procName: 'SpringBoard',
      threads: [{ frames: [{ imageIndex: 0 }] }, { triggered: true, frames: [{ imageIndex: 1 }, { imageIndex: 0 }] }],
      usedImages: [{ name: 'libdispatch.dylib' }, { name: 'XCTAutomationSupport' }],
    };
    expect(crashLine(`{"app_name":"SpringBoard"}\n${JSON.stringify(report, null, 2)}`)).toBe('SpringBoard crashed in XCTAutomationSupport');
    expect(crashLine(`{}\n${JSON.stringify({ procName: 'App' })}`)).toBe('App crashed');
    expect(crashLine('{"app_name":"App"}')).toBe('a crash report that could not be read');
  });

  /**
   * A log sink over `node -e` children (each spawn counted), stopped once `done` holds for the file's text (checked every 100 ms, at
   * most 20 s) or after `ms`; the file's text and the spawn count.
   */
  async function sink(script: string, opts: object | undefined, done: (text: string) => boolean, ms = 20_000) {
    const file = join(mkdtempSync(join(tmpdir(), 'native-e2e-log-')), 'app.log');
    const text = () => (existsSync(file) ? readFileSync(file, 'utf8') : '');
    let spawns = 0;
    const s = logSink(() => (spawns++, spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'pipe', 'pipe'] })), file, opts);
    for (const end = Date.now() + ms; Date.now() < end && !done(text());) await new Promise(r => setTimeout(r, 100));
    await s.stop();
    return { text: text(), spawns };
  }

  it('restarts a stream that goes quiet, and reads the new one', async () => {
    // Each stream writes one line, then nothing: restarted every quietMs, never given up (each new stream wrote).
    const r = await sink("console.log('line'); setTimeout(() => {}, 60000)", { quietMs: 1500 }, t => t.match(/^line$/gm)?.length === 3);
    expect(r.text).toMatch(/^line\n\[native-e2e [\d:.]+\] log stream quiet for 1.5 s: restarted \(1\)\nline\n/);
    expect(r.text).not.toMatch(/given up|\(2\)/);
  }, 30_000);

  it('restarts a stream that ends after a pause, and gives up after the restarts in a row without a line', async () => {
    const r = await sink('', { quietMs: 60_000, retryMs: 20, maxRestarts: 3 }, t => /given up/.test(t));
    expect(r.spawns).toBe(4); // the first, then 3 restarts
    expect(r.text.match(/log stream ended: restarted \(\d\)/g)).toEqual([1, 2, 3].map(n => `log stream ended: restarted (${n})`));
    expect(r.text).toMatch(/log stream ended: given up after 3 restarts without a line/);
  }, 30_000);

  it('leaves a stream that keeps writing alone, and never restarts without quietMs (the Android logcat)', async () => {
    const live = await sink("setInterval(() => console.log('tick'), 50)", { quietMs: 3000 }, () => false, 1500);
    expect(live.spawns).toBe(1);
    expect(live.text).toMatch(/tick/);
    expect(live.text).not.toMatch(/restarted/);
    const once = await sink("console.log('x')", undefined, () => false, 800);
    expect(once).toEqual({ text: 'x\n', spawns: 1 });
  });
  it('notes a stream that cannot be started instead of crashing', async () => {
    const file = join(mkdtempSync(join(tmpdir(), 'native-e2e-log-')), 'app.log');
    const s = logSink(
      () => {
        throw Error('no simctl');
      },
      file,
      { quietMs: 60_000, retryMs: 10, maxRestarts: 2 },
    );
    await new Promise(r => setTimeout(r, 300));
    await s.stop();
    const text = readFileSync(file, 'utf8');
    expect(text.match(/log capture failed: no simctl/g)).toHaveLength(3);
    expect(text).toMatch(/given up after 2 restarts/);
  });
});

describe('native gate verdicts', () => {
  const known = { issue: 'colour theme', match: /^map colours unchanged/ };
  const fail = (reason: string) => ({ ok: false, reason });
  const pass = { ok: true };

  it('passes, flags a retry as flaky, and fails on the last attempt', () => {
    expect(verdict([pass])).toEqual({ status: 'passed', reason: undefined });
    expect(verdict([fail('x'), pass])).toEqual({ status: 'flaky', reason: 'failed first: x' });
    expect(verdict([fail('x'), fail('y')])).toEqual({ status: 'failed', reason: 'y' });
    expect(verdict([]).status).toBe('failed');
  });

  it('reports a known issue only for the failure the issue describes', () => {
    expect(verdict([fail('map colours unchanged after choosing Grey (mean colour moved 0.0)')], known)).toEqual({
      status: 'known',
      reason: 'colour theme: map colours unchanged after choosing Grey (mean colour moved 0.0)',
    });
    // a crash or another broken step of a flow with a known issue is still a failure
    expect(verdict([fail('Element not found: Text matching regex: 中文')], known).status).toBe('failed');
    expect(verdict([fail('runner error: adb install failed')], known).status).toBe('failed');
  });

  it('says when a known issue stops failing', () => {
    expect(verdict([pass], known)).toEqual({ status: 'passed', reason: 'passes now: remove the known-issue mark (colour theme)' });
  });

  it('exits non-zero unless something ran and nothing failed', () => {
    const r = (status: string) => ({ flow: 'f', platform: 'ios', status });
    expect(exitCode([r('passed'), r('known'), r('unsupported'), r('flaky')])).toBe(0);
    expect(exitCode([r('passed'), r('failed')])).toBe(1);
    expect(exitCode([r('failed'), r('not-run')])).toBe(1);
    expect(exitCode([r('passed'), r('not-run')])).toBe(3);
    expect(exitCode([r('unsupported')])).toBe(3);
    expect(exitCode([])).toBe(3);
  });
});

describe('native gate replay', () => {
  it('bumps the OTA bundle one patch version past the app', () => {
    expect(replay.bumpPatch('1.1.4')).toBe('1.1.5');
    expect(replay.bumpPatch('2.0.9')).toBe('2.0.10');
    expect(() => replay.bumpPatch('1.2')).toThrow();
  });

  it('serves the static feeds, the manifest and bundles, and nothing else', () => {
    expect(replay.routeRequest('/blobbus/GetStop.gz')).toEqual({ kind: 'feed', feed: 'blobbus/GetStop' });
    expect(replay.routeRequest('/ntpcbus/GetRoute.gz')).toEqual({ kind: 'feed', feed: 'ntpcbus/GetRoute' });
    expect(replay.routeRequest('/ota/production/manifest.json')).toEqual({ kind: 'manifest' });
    expect(replay.routeRequest('/ota/bundles/1.1.5.zip')).toEqual({ kind: 'bundle', version: '1.1.5' });
    // ETAs and bus GPS are not recorded: the app must say they are unavailable, never take them from elsewhere
    for (const p of ['/blobbus/GetEstimateTime.gz', '/blobbus/GetBusData.gz', '/ota/bundles/x.zip', '/'])
      expect(replay.routeRequest(p)).toEqual({ kind: 'missing' });
  });

  const stops = {
    BusInfo: [
      { stopLocationId: 1, nameZh: '遠', nameEn: 'Far', latitude: '25.10', longitude: '121.60' },
      { stopLocationId: 2, nameZh: '近', nameEn: 'Near', latitude: '25.0336', longitude: '121.5488' },
      { stopLocationId: 2, nameZh: '近', nameEn: 'Near', latitude: '25.0336', longitude: '121.5488', routeId: 9 },
    ],
  };
  const locs = {
    BusInfo: [
      { id: 1, name: '遠' },
      { id: 2, name: '近' },
    ],
  };

  it('marks the stop location nearest the simulated position, in every row, without touching the recording', () => {
    const { stop, loc, locationId } = replay.markDataset(stops, locs, [25.0335, 121.5487]);
    expect(locationId).toBe(2);
    expect(stop.BusInfo.filter((r: { nameEn: string }) => r.nameEn === replay.MARKED_STOP.en)).toHaveLength(2);
    expect(stop.BusInfo[0].nameEn).toBe('Far');
    expect(loc.BusInfo[1].name).toBe(replay.MARKED_STOP.zh);
    expect(stops.BusInfo[1]!.nameEn).toBe('Near');
  });

  it('builds a newer dataset that reads back, and a corrupt one that does not', () => {
    const recorded = Object.fromEntries(replay.STATIC_FEEDS.map((f: string) => [f, gzipSync(JSON.stringify({ BusInfo: [] }))]));
    recorded['blobbus/GetStop'] = gzipSync(JSON.stringify(stops));
    recorded['blobbus/GetStopLocation'] = gzipSync(JSON.stringify(locs));
    const { newer, corrupt } = replay.scenarioFeeds(recorded, [25.0335, 121.5487]);
    expect(JSON.parse(gunzipSync(newer['blobbus/GetStop']).toString()).BusInfo[1].nameEn).toBe(replay.MARKED_STOP.en);
    expect(newer['ntpcbus/GetStop']).toBe(recorded['ntpcbus/GetStop']);
    for (const f of replay.STATIC_FEEDS) expect(() => gunzipSync(corrupt[f])).toThrow();
  });

  it('signs manifests the app accepts, and only an incompatible one is refused for its native version', async () => {
    const key = replay.replayKey(join(mkdtempSync(join(tmpdir(), 'replay-key-')), 'key.json'));
    expect(key.publicHex).toMatch(/^[0-9a-f]{64}$/);
    const base = { version: '1.1.5', url: `${replay.REPLAY_ORIGIN}/ota/bundles/1.1.5.zip`, sha256: 'ab'.repeat(32) };
    const ok = replay.signedManifest({ ...base, minNativeVersion: '1.1.4' }, key.privatePem);
    expect(await verifyManifest(ok, key.publicHex)).toBe(true);
    expect(await verifyManifest({ ...ok, minNativeVersion: replay.FUTURE_NATIVE }, key.publicHex)).toBe(false); // signature covers it
    const ctx = { webVersion: '1.1.4', nativeVersion: '1.1.4', roll: 0 };
    expect(shouldUpdate(ok, ctx)).toBe(true);
    const incompatible = replay.signedManifest({ ...base, minNativeVersion: replay.FUTURE_NATIVE }, key.privatePem);
    expect(await verifyManifest(incompatible, key.publicHex)).toBe(true);
    expect(shouldUpdate(incompatible, ctx)).toBe(false);
  });

  it("lets only the replay build's updater download over plain http, keeping the rest of the config", () => {
    const config = { appId: 'org.hinoka.tpbus', plugins: { CapacitorUpdater: { autoUpdate: false, appReadyTimeout: 30000 } } };
    expect(replay.replayCapacitorConfig(config)).toEqual({
      appId: 'org.hinoka.tpbus',
      plugins: { CapacitorUpdater: { autoUpdate: false, appReadyTimeout: 30000, httpsOnly: false } },
    });
    expect(config.plugins.CapacitorUpdater).not.toHaveProperty('httpsOnly');
  });

  it('keeps one key per build folder, so --skip-build still matches the key compiled in', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'replay-key-')), 'key.json');
    const a = replay.replayKey(file);
    expect(existsSync(file)).toBe(true);
    expect(replay.replayKey(file)).toEqual(a);
  });

  it('checks what the app asked for', () => {
    const log = [
      { path: '/blobbus/GetStop.gz', scenario: 'corrupt', complete: true },
      { path: '/ota/production/manifest.json', scenario: 'incompatible', complete: true },
    ];
    expect(replay.served(log, { path: /GetStop/, scenario: 'corrupt' })).toHaveLength(1);
    expect(replay.served(log, { path: /GetStop/, scenario: 'newer' })).toHaveLength(0);
    expect(replay.served(log, { path: /GetStop/, complete: false })).toHaveLength(0);
    // a request held in the adb tunnel and flushed before a wait started is not the attempt the wait is for
    const timed = [{ path: '/blobbus/GetStop.gz', scenario: 'newer', complete: true, at: 1000 }];
    expect(replay.served(timed, { path: /GetStop/, since: 1000 })).toHaveLength(1);
    expect(replay.served(timed, { path: /GetStop/, since: 1000 + replay.TUNNEL_FLUSH_MS })).toHaveLength(0);
    expect(noBundleDownload(log)).toBeUndefined();
    expect(noBundleDownload([...log, { path: '/ota/bundles/1.1.5.zip' }])).toMatch(/downloaded an OTA bundle/);
  });

  it('runs the replay flows on the replay build only, from phases that exist', () => {
    const replayFlows = FLOWS.filter((f: { replay?: object }) => f.replay);
    expect(replayFlows.map((f: { name: string }) => f.name)).toEqual([
      'regional-stops',
      'dataset-refresh',
      'dataset-recover',
      'dataset-interrupted',
      'ota-rejected',
      'ota-applied',
    ]);
    for (const f of FLOWS) {
      expect(variantOf(f)).toBe(f.replay ? 'replay' : 'fixture');
      for (const p of [f.file, ...(f.phases ?? [])]) if (typeof p === 'string') expect(existsSync(join('native-e2e/flows', p))).toBe(true);
      for (const r of [f.replay, ...(f.phases ?? []).map((p: { replay?: object }) => p.replay)])
        for (const [k, v] of Object.entries(r ?? {}))
          expect(k === 'dataset' ? replay.DATASET_SCENARIOS : replay.OTA_SCENARIOS).toContain(v);
      for (const p of f.phases ?? [])
        if (p.waitFor?.scenario) expect([...replay.DATASET_SCENARIOS, ...replay.OTA_SCENARIOS]).toContain(p.waitFor.scenario);
    }
  });
});

describe('native gate replay server', () => {
  const gz = (o: object) => gzipSync(JSON.stringify(o));
  const feeds = {
    newer: Object.fromEntries(replay.STATIC_FEEDS.map((f: string) => [f, gz({ BusInfo: [{ f, v: 'newer' }] })])),
    corrupt: Object.fromEntries(replay.STATIC_FEEDS.map((f: string) => [f, Buffer.from('cut')])),
  };
  const bundles = { ios: { version: '1.1.5', zip: Buffer.from('zip bytes') } };

  it('answers each scenario on loopback and logs what it served', async () => {
    const key = replay.replayKey(join(mkdtempSync(join(tmpdir(), 'replay-key-')), 'key.json'));
    const srv = await replay.startReplay({ feeds, bundles, nativeVersion: '1.1.4', privateKeyPem: key.privatePem, port: 0 });
    const url = (p: string) => `http://127.0.0.1:${srv.port}${p}`;
    try {
      srv.reset({ dataset: 'newer', ota: 'incompatible', target: 'ios' });
      const feed = await fetch(url('/blobbus/GetStop.gz'));
      expect(feed.status).toBe(200);
      expect(JSON.parse(gunzipSync(Buffer.from(await feed.arrayBuffer())).toString()).BusInfo[0].v).toBe('newer');
      const m = await (await fetch(url('/ota/production/manifest.json'))).json();
      expect(m.minNativeVersion).toBe(replay.FUTURE_NATIVE);
      expect(await verifyManifest(m, key.publicHex)).toBe(true);
      expect((await fetch(url('/ota/bundles/1.1.5.zip'))).status).toBe(200);
      expect((await fetch(url('/blobbus/GetEstimateTime.gz'))).status).toBe(404);

      srv.set({ dataset: 'down', ota: 'none' });
      expect((await fetch(url('/blobbus/GetStop.gz'))).status).toBe(503);
      expect((await fetch(url('/ota/production/manifest.json'))).status).toBe(404);

      // interrupted: half the promised body, then the connection drops, so the app's read fails
      srv.set({ dataset: 'interrupted' });
      const cut = await fetch(url('/blobbus/GetStop.gz'));
      await expect(cut.arrayBuffer()).rejects.toThrow();

      expect(srv.log.map((e: { path: string; scenario?: string; status: number }) => `${e.path} ${e.scenario} ${e.status}`)).toEqual([
        '/blobbus/GetStop.gz newer 200',
        '/ota/production/manifest.json incompatible 200',
        '/ota/bundles/1.1.5.zip incompatible 200',
        '/blobbus/GetEstimateTime.gz undefined 404',
        '/blobbus/GetStop.gz down 503',
        '/ota/production/manifest.json none 404',
        '/blobbus/GetStop.gz interrupted 200',
      ]);
      expect(srv.log.at(-1).complete).toBe(false);

      expect(() => srv.set({ dataset: 'stale' })).toThrow(/no dataset scenario/);
      expect(() => srv.set({ ota: 'later' })).toThrow(/no OTA scenario/);
      await expect(srv.waitFor({ path: /GetRoute/ }, 300)).rejects.toThrow(/no .*GetRoute.* within 0.3 s \(served: /);
      srv.reset({});
      expect(srv.log).toHaveLength(0);
      expect(srv.state).toEqual({ dataset: 'down', ota: 'none', target: '' });
    } finally {
      await srv.close();
    }
  });
});

describe('native gate replay seam in the app config', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });
  const load = async (env: Record<string, string>) => {
    for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
    vi.resetModules();
    return import('../src/config');
  };
  const replayEnv = { VITE_NATIVE_E2E_REPLAY: 'http://127.0.0.1:47380/', VITE_NATIVE_E2E_OTA_KEY: 'ab'.repeat(32) };

  it('keeps the production hosts and key unless the build is a native-e2e test build', async () => {
    const prod = await load({ VITE_NATIVE_E2E: '' });
    const c = await load({ VITE_NATIVE_E2E: '', ...replayEnv });
    for (const k of ['TAIPEI_BLOB', 'NTPC_BLOB', 'OTA_BASE', 'OTA_PUBLIC_KEY'] as const) expect(c[k]).toBe(prod[k]);
    expect(c.NATIVE_E2E_REPLAY).toBe('');
    expect(c.TAIPEI_BLOB).toBe('https://tcgbusfs.blob.core.windows.net/blobbus');
    expect(c.OTA_BASE).toBe('https://tpbus.hinoka.org/ota');
  });

  it('points the replay build at the replay server and its own key', async () => {
    const c = await load({ VITE_NATIVE_E2E: '1', ...replayEnv });
    expect(c.TAIPEI_BLOB).toBe('http://127.0.0.1:47380/blobbus');
    expect(c.NTPC_BLOB).toBe('http://127.0.0.1:47380/ntpcbus');
    expect(c.OTA_BASE).toBe('http://127.0.0.1:47380/ota');
    expect(c.OTA_PUBLIC_KEY).toBe('ab'.repeat(32));
  });
});
