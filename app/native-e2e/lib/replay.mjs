// The native gate's replay server (#444): recorded bus-data feeds and OTA manifests for the replay test build, which reads its blob
// host and OTA host from here (src/config.ts NATIVE_E2E_REPLAY). The runner owns it in-process and switches scenarios between flow
// phases; every request is logged so a flow can check what the app asked for. Bound to loopback only.
import { createHash, createPrivateKey, generateKeyPairSync, sign } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { manifestPayload } from '../../src/ota-payload.mjs';

/**
 * Compiled into the replay build; `adb reverse` gives the emulator the same address. An IP, not `localhost`: Capacitor's Android
 * WebView treats requests to `localhost` (its own app host) as its own and proxies them, and iOS ATS exempts IP addresses.
 */
export const REPLAY_PORT = 47380;
export const REPLAY_ORIGIN = `http://127.0.0.1:${REPLAY_PORT}`;
/** The feeds a static-data refresh downloads (src/data/providers.ts loadStatic, src/data/ntpc.ts): `container/name`. */
export const STATIC_FEEDS = ['blobbus/GetStopLocation', 'blobbus/GetStop', 'blobbus/GetRoute', 'ntpcbus/GetRoute', 'ntpcbus/GetStop'];
const LIVE_BLOB = 'https://tcgbusfs.blob.core.windows.net';
/** The stop a "newer" dataset renames, so a flow can tell which dataset the app is on by searching for it. */
export const MARKED_STOP = { zh: '搭巴啦重播站', en: 'Dabala Replay Stop' };

/**
 * Dataset scenarios, for the static feeds: `newer` the recorded feeds with MARKED_STOP (accepted as a refresh of the bundled seed);
 * `corrupt` the same bytes cut in half (a bad gzip, sent whole); `interrupted` headers for the whole file, half the body, then the
 * connection drops; `down` HTTP 503. OTA scenarios, for the manifest: `none` 404; `incompatible` a newer bundle that needs a newer
 * native binary than any installed one; `newer` a newer bundle for this binary.
 */
export const DATASET_SCENARIOS = ['newer', 'corrupt', 'interrupted', 'down'];
export const OTA_SCENARIOS = ['none', 'incompatible', 'newer'];
/** A minNativeVersion no installed binary has. */
export const FUTURE_NATIVE = '999.0.0';

/** `x.y.z` → `x.y.(z+1)`: the OTA bundle's version, newer than the app it updates. */
export function bumpPatch(v) {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(v);
  if (!m) throw Error(`not a x.y.z version: ${v}`);
  return `${m[1]}.${m[2]}.${Number(m[3]) + 1}`;
}

/**
 * What the server answers for a path in the current scenarios: `{ kind: 'feed', feed }` for a static feed, `{ kind: 'manifest' }`,
 * `{ kind: 'bundle', version }`, or `{ kind: 'missing' }` (404: ETAs, bus GPS and anything else the app may ask the blob host for).
 * @param {string} path
 */
export function routeRequest(path) {
  const feed = /^\/((?:blobbus|ntpcbus)\/Get\w+)\.gz$/.exec(path)?.[1];
  if (feed && STATIC_FEEDS.includes(feed)) return { kind: 'feed', feed };
  if (/^\/ota\/(production|beta)\/manifest\.json$/.test(path)) return { kind: 'manifest' };
  const version = /^\/ota\/bundles\/(\d+\.\d+\.\d+)\.zip$/.exec(path)?.[1];
  if (version) return { kind: 'bundle', version };
  return { kind: 'missing' };
}

/**
 * The recorded Taipei GetStop and GetStopLocation feeds (parsed JSON) with the stop location nearest `at` ([lat, lon]) renamed to
 * MARKED_STOP, in every stop row at it and in the location table. Returns new objects and the location id; the inputs are unchanged.
 */
export function markDataset(stopFeed, locFeed, [lat, lon]) {
  const d = r => (Number(r.latitude) - lat) ** 2 + ((Number(r.longitude) - lon) * Math.cos((lat * Math.PI) / 180)) ** 2;
  let best = null;
  for (const r of stopFeed.BusInfo) if (r.stopLocationId != null && (!best || d(r) < d(best))) best = r;
  if (!best) throw Error('no stop rows to mark');
  const id = best.stopLocationId;
  const stop = {
    ...stopFeed,
    BusInfo: stopFeed.BusInfo.map(r => (r.stopLocationId === id ? { ...r, nameZh: MARKED_STOP.zh, nameEn: MARKED_STOP.en } : r)),
  };
  const loc = { ...locFeed, BusInfo: locFeed.BusInfo.map(r => (r.id === id ? { ...r, name: MARKED_STOP.zh } : r)) };
  return { stop, loc, locationId: id };
}

/** An OTA manifest signed as scripts/ota-publish.mjs signs one (src/ota-payload.mjs), with the run's own private key (PEM). */
export function signedManifest({ version, url, sha256, minNativeVersion }, privateKeyPem) {
  const m = { version, url, sha256, minNativeVersion };
  return { ...m, signature: sign(null, Buffer.from(manifestPayload(m)), createPrivateKey(privateKeyPem)).toString('hex') };
}

/**
 * The Capacitor config the replay build's native shell reads (the copy `cap copy` puts in each native project): the updater may
 * download over plain http, which it refuses by default (`httpsOnly`), since the replay server is http on loopback. Only the runner
 * writes this, into the test build; capacitor.config.json and store builds keep the default.
 */
export function replayCapacitorConfig(config) {
  const plugins = config.plugins ?? {};
  return { ...config, plugins: { ...plugins, CapacitorUpdater: { ...plugins.CapacitorUpdater, httpsOnly: false } } };
}

/** The run's OTA signing key, made once and kept beside the builds that compile its public half in (hex, raw 32 bytes). */
export function replayKey(file) {
  if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8'));
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const key = {
    publicHex: publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex'),
    privatePem: privateKey.export({ format: 'pem', type: 'pkcs8' }),
  };
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(key));
  return key;
}

/**
 * Log entries matching `match`: `path` a RegExp, and optionally the `scenario` it was served in, whether it was `complete` (the
 * whole body sent) and the earliest time it may have arrived (`since`, ms epoch).
 */
export function served(log, { path, scenario, complete, since }) {
  return log.filter(
    e =>
      path.test(e.path) &&
      (scenario === undefined || e.scenario === scenario) &&
      (complete === undefined || e.complete === complete) &&
      (since === undefined || e.at >= since),
  );
}
/**
 * How long after a Maestro phase ends requests the app made during it may still arrive: on Android they waited in the adb tunnel
 * (README, "The replay build"). The runner lets them arrive, and answers them in the old scenario, before it switches scenarios.
 */
export const TUNNEL_FLUSH_MS = 5000;

/**
 * The recorded feeds, downloaded once from the live blob host into `dir` and reused after (deterministic from then on; `--rerecord`
 * downloads them again). Returns `{ feed: Buffer }` of the gzip bytes as served (no Content-Encoding, as the live host).
 */
export async function recordedFeeds(dir, { rerecord = false } = {}) {
  const out = {};
  for (const feed of STATIC_FEEDS) {
    const file = join(dir, `${feed}.gz`);
    if (rerecord || !existsSync(file)) {
      const res = await fetch(`${LIVE_BLOB}/${feed}.gz`, { signal: AbortSignal.timeout(60_000) });
      if (!res.ok) throw Error(`recording ${feed}: HTTP ${res.status}`);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, Buffer.from(await res.arrayBuffer()));
      writeFileSync(join(dir, 'recorded-at.txt'), new Date().toISOString());
    }
    out[feed] = readFileSync(file);
  }
  return out;
}

/** The feed bytes for each dataset scenario: `newer` marked near `at`, `corrupt` cut in half. */
export function scenarioFeeds(recorded, at) {
  const json = f => JSON.parse(gunzipSync(recorded[f]).toString('utf8'));
  const { stop, loc } = markDataset(json('blobbus/GetStop'), json('blobbus/GetStopLocation'), at);
  const newer = {
    ...recorded,
    'blobbus/GetStop': gzipSync(JSON.stringify(stop)),
    'blobbus/GetStopLocation': gzipSync(JSON.stringify(loc)),
  };
  const corrupt = Object.fromEntries(Object.entries(newer).map(([k, b]) => [k, b.subarray(0, b.length >> 1)]));
  return { newer, corrupt };
}

/**
 * Start the server on loopback. `feeds` from scenarioFeeds; `bundle`
 * `{ version, zip }` per target (the OTA bundle a manifest points at: the target the flow runs on); `nativeVersion` the installed
 * binary's version. `reset({ dataset, ota, target })` clears the log and sets the scenarios for a flow; `set` switches them between phases.
 */
export async function startReplay({ feeds, bundles, nativeVersion, privateKeyPem, port = REPLAY_PORT }) {
  const state = { dataset: 'down', ota: 'none', target: '' };
  const log = [];
  const handler = (req, res) => {
    const path = new URL(req.url, REPLAY_ORIGIN).pathname;
    const route = routeRequest(path);
    const entry = { at: Date.now(), method: req.method, path, scenario: undefined, status: 404, complete: false };
    log.push(entry);
    const send = (status, body, type = 'application/octet-stream') => {
      entry.status = status;
      res.writeHead(status, { 'Content-Type': type, 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' });
      res.end(body, () => (entry.complete = true));
    };
    if (route.kind === 'feed') {
      entry.scenario = state.dataset;
      if (state.dataset === 'down') return send(503, 'replay: down');
      if (state.dataset === 'interrupted') {
        const body = feeds.newer[route.feed];
        entry.status = 200;
        res.writeHead(200, { 'Content-Length': body.length, 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' });
        res.write(body.subarray(0, body.length >> 1), () => res.destroy());
        return;
      }
      return send(200, feeds[state.dataset][route.feed]);
    }
    const bundle = bundles[state.target];
    if (route.kind === 'manifest') {
      entry.scenario = state.ota;
      if (state.ota === 'none' || !bundle) return send(404, 'replay: no manifest');
      const m = signedManifest(
        {
          version: bundle.version,
          url: `${REPLAY_ORIGIN}/ota/bundles/${bundle.version}.zip`,
          sha256: createHash('sha256').update(bundle.zip).digest('hex'),
          minNativeVersion: state.ota === 'incompatible' ? FUTURE_NATIVE : nativeVersion,
        },
        privateKeyPem,
      );
      return send(200, JSON.stringify(m), 'application/json');
    }
    if (route.kind === 'bundle' && bundle?.version === route.version) {
      entry.scenario = state.ota;
      return send(200, bundle.zip, 'application/zip');
    }
    send(404, 'replay: not recorded');
  };
  const server = await new Promise((resolve, reject) => {
    const s = createServer(handler);
    s.once('error', reject);
    s.listen(port, '127.0.0.1', () => resolve(s));
  });
  return {
    /** The port listened on (the app's build only knows REPLAY_PORT; a test passes 0 for a free one). */
    port: server.address().port,
    log,
    state,
    reset(next) {
      log.length = 0;
      Object.assign(state, { dataset: 'down', ota: 'none', target: '' });
      this.set(next);
    },
    set(next) {
      for (const [k, v] of Object.entries(next)) {
        if (k === 'dataset' && !DATASET_SCENARIOS.includes(v)) throw Error(`no dataset scenario ${v}`);
        if (k === 'ota' && !OTA_SCENARIOS.includes(v)) throw Error(`no OTA scenario ${v}`);
        state[k] = v;
      }
    },
    /** Resolves once a request matching `match` (see `served`) is in the log; rejects after `timeout` ms with what was served. */
    async waitFor(match, timeout) {
      const end = Date.now() + timeout;
      while (Date.now() < end) {
        if (served(log, match).length) return;
        await new Promise(r => setTimeout(r, 250));
      }
      const seen = [...new Set(log.map(e => `${e.path} ${e.scenario ?? ''} ${e.status}`))].slice(-8).join(', ') || 'nothing';
      throw Error(`replay: no ${match.path} ${match.scenario ?? ''} within ${timeout / 1000} s (served: ${seen})`);
    },
    close: () =>
      new Promise(r => {
        server.close(r);
        server.closeAllConnections();
      }),
  };
}
