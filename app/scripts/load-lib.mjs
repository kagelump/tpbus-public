// Pure helpers for the launch-load scripts (#18): probe-feeds.mjs, measure-session-load.mjs and load-model.mjs.
// No network, no DOM, no file system: everything here is unit-tested in tests/load-lib.test.ts and tests/load-model.test.ts.

/** Nearest-rank percentile (p in 0..100); null for an empty list. Same definition as observatory/obs/feed_health.py. */
export function percentile(values, p) {
  if (!values.length) return null;
  const xs = [...values].sort((a, b) => a - b);
  if (p <= 0) return xs[0];
  const k = Math.min(xs.length, Math.max(1, Math.ceil((xs.length * p) / 100)));
  return xs[k - 1];
}
export const stats = values => ({
  n: values.length,
  min: values.length ? Math.min(...values) : null,
  p50: percentile(values, 50),
  p95: percentile(values, 95),
  max: values.length ? Math.max(...values) : null,
});

/**
 * Intervals (s) between changes of `key` in time-ordered samples `{t: ms, [key]: value}`. The first change is not counted (we do not
 * know when the value before it appeared), and samples with a missing value are skipped.
 */
export function changeIntervals(samples, key) {
  const out = [];
  let prev, since;
  for (const s of samples) {
    const v = s[key];
    if (v == null) continue;
    if (prev === undefined) {
      prev = v;
      continue;
    }
    if (v !== prev) {
      if (since !== undefined) out.push((s.t - since) / 1000);
      since = s.t;
      prev = v;
    }
  }
  return out;
}
/** Steps (s) of a source clock (ms epoch values) between distinct consecutive values; the clock's own cadence. */
export function clockSteps(clocks) {
  const out = [];
  let prev = null;
  for (const c of clocks) {
    if (c == null) continue;
    if (prev !== null && c > prev) out.push((c - prev) / 1000);
    prev = c;
  }
  return out;
}

/** A blob feed's `EssentialInfo.UpdateTime` ("2026/11/30 09:13:55" or ISO-like, Asia/Taipei) as ms epoch, or null. */
export function taipeiClock(s) {
  const m = /^(\d{4})[/-](\d{2})[/-](\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(String(s ?? ''));
  if (!m) return null;
  const [, y, mo, d, h, mi, se] = m.map(Number);
  return Date.UTC(y, mo - 1, d, h - 8, mi, se);
}

/** Proxy stop rows vs the city's own blob stop rows: flag when the proxy has under `min` (default 80%) of them. */
export function rowRatio(proxyRows, blobRows, min = 0.8) {
  if (!proxyRows || !blobRows) return { ratio: null, flag: true };
  const ratio = proxyRows / blobRows;
  return { ratio, flag: ratio < min };
}

/** Slippy-map tile containing (lat, lon) at zoom z. */
export function tileXY(lat, lon, z) {
  const n = 2 ** z,
    r = (lat * Math.PI) / 180;
  return {
    x: Math.floor(((lon + 180) / 360) * n),
    y: Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n),
  };
}
/** The (2r+1)² block of tiles centred on (lat, lon). */
export function tileBlock(lat, lon, z, r = 1) {
  const { x, y } = tileXY(lat, lon, z),
    out = [];
  for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) out.push({ z, x: x + dx, y: y + dy });
  return out;
}
export const tileUrl = (template, { z, x, y }) => template.replace('{z}', z).replace('{x}', x).replace('{y}', y);

/** Which part of the system a request URL belongs to, for the session load measurement. */
export function hostClass(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return 'other';
  }
  const h = u.hostname,
    p = u.pathname;
  if (u.protocol === 'tpbus-tile:') return 'ofm-tiles';
  if (h === 'tcgbusfs.blob.core.windows.net') {
    const city = p.startsWith('/ntpcbus/') ? 'ntpc' : p.startsWith('/blobbus/') ? 'tpe' : 'other';
    const kind = /GetEstimateTime/.test(p) ? 'eta' : /GetBusData/.test(p) ? 'gps' : /GetBusEvent/.test(p) ? 'a2' : 'static';
    return `${city}-blob-${kind}`;
  }
  if (h === 'tpbus.hinoka.org') {
    if (p.startsWith('/ntpc/')) return 'proxy';
    if (p.startsWith('/ota/')) return 'ota';
    return 'hinoka-other';
  }
  if (h === 'tiles.openfreemap.org') {
    if (p.startsWith('/sprites/')) return 'ofm-sprites';
    if (p.startsWith('/fonts/')) return 'ofm-glyphs';
    if (/\.pbf$/.test(p) || /\/\d+\/\d+\/\d+/.test(p)) return 'ofm-tiles';
    return 'ofm-index';
  }
  if (h === 'localhost' || h === '127.0.0.1') return 'app';
  return 'other';
}

/**
 * Sum request records `{phase, url, status, bytes}` into `{[phase]: {[class]: {requests, bytes, notModified, failed}}}` plus a
 * `total` phase. `bytes` is the wire size (CDP encodedDataLength: headers + compressed body).
 */
export function aggregateRequests(records) {
  const out = {};
  const add = (phase, cls, r) => {
    const a = ((out[phase] ??= {})[cls] ??= { requests: 0, bytes: 0, notModified: 0, failed: 0 });
    a.requests++;
    a.bytes += r.bytes || 0;
    if (r.status === 304) a.notModified++;
    if (r.failed || (r.status ?? 0) >= 400) a.failed++;
  };
  for (const r of records) {
    const cls = hostClass(r.url);
    add(r.phase, cls, r);
    add('total', cls, r);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Load model. The client's cadence constants are passed in (load-assumptions.json mirrors them; tests assert they equal the app's).

/** Deterministic uniform [0,1) generator (mulberry32), so the model gives the same numbers every run. */
export function rng(seed = 1) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Mean ETA poll interval (s) of `data/poller.ts nextDelay` against a source whose clock steps every `sourcePeriodS` and becomes visible
 * `lagS` later. Like the poller (`FeedCadence`) it learns a period only from clock steps that span an unchanged poll and are no longer
 * than MAX_SOURCE_PERIOD_MS, needs two such steps among the last 8 (the period is the smallest), polls every POLL_PERIOD_MS but never
 * before the next expected clock plus PUBLISH_MARGIN_MS, and retries an unchanged clock after UNCHANGED_RETRY_MS (STALLED_RETRY_MS once
 * it is older than both MAX_SOURCE_PERIOD_MS and its period plus margin and one retry).
 * Simulated over `polls` polls with jitter; returns {intervalS, pollsPerHour, unchangedShare}.
 */
export function etaPollInterval({ sourcePeriodS, lagS, c }, polls = 4000, seed = 7) {
  const rand = rng(seed),
    P = sourcePeriodS * 1000,
    L = lagS * 1000;
  const clockAt = t => Math.floor((t - L) / P) * P;
  let t = 1_000_000 + rand() * P,
    prev = null,
    unchanged = 0,
    still = false;
  const steps = [],
    t0 = t;
  const period = () => {
    const slow = steps.filter(x => x !== null);
    return slow.length >= 2 ? Math.min(...slow) : null;
  };
  for (let i = 0; i < polls; i++) {
    const clk = clockAt(t),
      j = rand();
    let delay;
    if (prev !== null && clk === prev) {
      still = true;
      const stalledAfter = Math.max(c.MAX_SOURCE_PERIOD_MS, (period() ?? 0) + c.PUBLISH_MARGIN_MS + c.UNCHANGED_RETRY_MS);
      delay = (t - clk < stalledAfter ? c.UNCHANGED_RETRY_MS : c.STALLED_RETRY_MS) + j * 5_000;
      unchanged++;
    } else {
      if (prev !== null) {
        steps.push(still && clk - prev <= c.MAX_SOURCE_PERIOD_MS ? clk - prev : null);
        if (steps.length > 8) steps.shift();
      }
      still = false;
      const p = period(),
        untilPublish = p === null ? 0 : Math.min(p + c.PUBLISH_MARGIN_MS, clk + p + c.PUBLISH_MARGIN_MS - t);
      delay = Math.max(c.POLL_PERIOD_MS, untilPublish) + j * 5_000;
    }
    prev = clk;
    t += delay;
  }
  const intervalS = (t - t0) / polls / 1000;
  return { intervalS, pollsPerHour: 3600 / intervalS, unchangedShare: unchanged / polls };
}

/** Share of fixed-period polls that find the blob unchanged since the previous poll (a 304 when revalidating). */
export const notModifiedShare = (pollS, sourcePeriodS) => (sourcePeriodS > pollS ? 1 - pollS / sourcePeriodS : 0);

const MB = 1024 * 1024;

/**
 * Seconds between GPS polls (core/feed-cadence `GpsCadence`): the buses' report period, kept within [GPS_MIN_POLL_MS, GPS_MAX_POLL_MS];
 * BUS_POLL_MS (the period before a snapshot shows one) when the report period is unknown. The feed's clock always moves within a poll
 * (it steps every 5 s), so the unchanged and stalled retries never fire in normal operation.
 */
export function gpsPollInterval(reportPeriodS, c) {
  const ms = reportPeriodS ? reportPeriodS * 1000 : c.BUS_POLL_MS;
  return Math.min(c.GPS_MAX_POLL_MS, Math.max(c.GPS_MIN_POLL_MS, ms)) / 1000;
}

/**
 * Per-client cost of one foreground hour in each view, from feed sizes (`sizes`, gz bytes per poll) and cadence.
 *   sizes: { tpeEta, ntpcEta, tpeGps, ntpcGps, tpeA2 } (bytes on the wire per changed fetch, compressed)
 *   a: assumptions (see load-assumptions.json), c: client constants
 * `routeA2` is the extra cost of an hour of stop-event polling (route view, a bus near the selected stop; Taipei).
 */
export function perClientHour(sizes, a, c) {
  const eta = etaPollInterval({ sourcePeriodS: a.feeds.etaSourcePeriodS, lagS: a.feeds.serverLagS, c });
  const busS = gpsPollInterval(a.feeds.gpsReportPeriodS, c),
    busPerH = 3600 / busS,
    busNm = notModifiedShare(busS, a.feeds.gpsSourcePeriodS),
    a2PerH = 3600_000 / c.A2_POLL_MS,
    a2Nm = notModifiedShare(c.A2_POLL_MS / 1000, a.feeds.gpsSourcePeriodS),
    oh = a.http.overheadBytes,
    nm = a.http.notModifiedBytes;
  const etaBytes = (gz, polls) => polls * (gz + oh);
  const gpsBytes = gz => busPerH * ((1 - busNm) * (gz + oh) + busNm * nm);
  const views = {
    stopTpe: { requests: eta.pollsPerHour, bytes: etaBytes(sizes.tpeEta, eta.pollsPerHour), wakes: eta.pollsPerHour },
    stopBoth: {
      requests: 2 * eta.pollsPerHour,
      bytes: etaBytes(sizes.tpeEta, eta.pollsPerHour) + etaBytes(sizes.ntpcEta, eta.pollsPerHour),
      wakes: eta.pollsPerHour, // both feeds are fetched in the same tick
    },
    busesTpe: { requests: busPerH, bytes: gpsBytes(sizes.tpeGps), wakes: busPerH },
    busesBoth: { requests: 2 * busPerH, bytes: gpsBytes(sizes.tpeGps) + gpsBytes(sizes.ntpcGps), wakes: busPerH },
    routeA2: { requests: a2PerH, bytes: a2PerH * ((1 - a2Nm) * (sizes.tpeA2 + oh) + a2Nm * nm), wakes: a2PerH }, // its own 15 s timer, not the GPS poll's
  };
  for (const v of Object.values(views)) v.mbPerHour = v.bytes / MB;
  return { eta, busNotModifiedShare: busNm, views };
}

/**
 * Per daily active user per day, and the aggregate for each DAU scenario.
 *   sizes: per-poll gz bytes { tpeEta, ntpcEta, tpeGps, ntpcGps, tpeA2, ntpcA2 }, static bytes per refresh { tpeStatic, ntpcBlobStatic, proxyStatic },
 *          and per session { tilesColdBytes, tilesWarmBytes, tileRequestsCold, tileRequestsWarm }
 * Each session's first ETA (and bus) fetch happens on opening, then the steady cadence: a 3-minute session costs 1 + 180 s / interval polls.
 * Stop events (A2) are polled for `a2Share` of the bus-on time, from the route's city only: New Taipei's share is taken as `twoCityShare`.
 */
export function loadModel(sizes, a, c) {
  const hour = perClientHour(sizes, a, c),
    u = a.usage,
    oh = a.http.overheadBytes,
    nm = a.http.notModifiedBytes;
  const sessionS = u.foregroundMinutesPerSession * 60,
    fgHours = (u.sessionsPerDay * sessionS) / 3600;
  const etaPolls = u.sessionsPerDay * (1 + sessionS / hour.eta.intervalS),
    busPolls = u.sessionsPerDay * (1 + sessionS / gpsPollInterval(a.feeds.gpsReportPeriodS, c)),
    busNm = hour.busNotModifiedShare;
  const gpsCost = gz => (1 - busNm) * (gz + oh) + busNm * nm;
  const a2Nm = notModifiedShare(c.A2_POLL_MS / 1000, a.feeds.gpsSourcePeriodS),
    a2Polls = u.sessionsPerDay * (sessionS / (c.A2_POLL_MS / 1000)) * u.busesOnShare * u.a2Share,
    a2Cost = gz => (1 - a2Nm) * (gz + oh) + a2Nm * nm;
  const twoCity = u.twoCityShare,
    buses = u.busesOnShare;
  // Static: the index refreshes when it is older than TTL_MS, so a daily user downloads it at most once a day.
  const staticRefreshes = Math.min(u.staticRefreshesPerDay, (24 * 3600_000) / c.TTL_MS);
  const otaChecks = Math.min(u.sessionsPerDay, (24 * 3600_000) / c.CHECK_EVERY_MS) * u.otaShare;
  const tileBytes = u.sessionsPerDay * (u.warmTileShare * sizes.tilesWarmBytes + (1 - u.warmTileShare) * sizes.tilesColdBytes),
    tileReq = u.sessionsPerDay * (u.warmTileShare * sizes.tileRequestsWarm + (1 - u.warmTileShare) * sizes.tileRequestsCold);
  const perDau = {
    foregroundHours: fgHours,
    etaPolls,
    busPolls: busPolls * buses,
    a2Polls,
    tpeBlob: {
      requests: etaPolls + buses * busPolls + (1 - twoCity) * a2Polls + staticRefreshes * 3,
      bytes:
        etaPolls * (sizes.tpeEta + oh) +
        buses * busPolls * gpsCost(sizes.tpeGps) +
        (1 - twoCity) * a2Polls * a2Cost(sizes.tpeA2) +
        staticRefreshes * sizes.tpeStatic,
    },
    ntpcBlob: {
      requests: twoCity * (etaPolls + buses * busPolls + a2Polls) + staticRefreshes,
      bytes:
        twoCity * (etaPolls * (sizes.ntpcEta + oh) + buses * busPolls * gpsCost(sizes.ntpcGps) + a2Polls * a2Cost(sizes.ntpcA2)) +
        staticRefreshes * sizes.ntpcBlobStatic,
    },
    worker: {
      requests: staticRefreshes * 2 + otaChecks + u.otherWorkerRequestsPerDau,
      bytes: staticRefreshes * sizes.proxyStatic,
    },
    tiles: { requests: tileReq, bytes: tileBytes },
  };
  perDau.total = {
    requests: perDau.tpeBlob.requests + perDau.ntpcBlob.requests + perDau.worker.requests + perDau.tiles.requests,
    bytes: perDau.tpeBlob.bytes + perDau.ntpcBlob.bytes + perDau.worker.bytes + perDau.tiles.bytes,
  };
  perDau.total.mb = perDau.total.bytes / MB;
  const quota = a.cloudflare.freeRequestsPerDay;
  const quotaDau = Math.floor(quota / perDau.worker.requests);
  const blobReq = perDau.tpeBlob.requests + perDau.ntpcBlob.requests;
  const scenarios = a.dauScenarios.map(dau => ({
    dau,
    tpeBlobRequestsPerDay: dau * perDau.tpeBlob.requests,
    tpeBlobGbPerDay: (dau * perDau.tpeBlob.bytes) / 1024 ** 3,
    ntpcBlobRequestsPerDay: dau * perDau.ntpcBlob.requests,
    ntpcBlobGbPerDay: (dau * perDau.ntpcBlob.bytes) / 1024 ** 3,
    peakBlobRequestsPerS: (dau * blobReq * u.peakHourShare) / 3600,
    workerRequestsPerDay: dau * perDau.worker.requests,
    workerQuotaShare: (dau * perDau.worker.requests) / quota,
    tileRequestsPerDay: dau * perDau.tiles.requests,
    tileGbPerDay: (dau * perDau.tiles.bytes) / 1024 ** 3,
    peakTileRequestsPerS: (dau * perDau.tiles.requests * u.peakHourShare) / 3600,
  }));
  return { hour, perDau, quotaDau, scenarios };
}

/** Feed sizes for the model from the script outputs, falling back to `fallback` (load-assumptions.json `sizes`) field by field. */
export function sizesFrom({ health, probe, session }, fallback) {
  const s = { ...fallback };
  const feed = (p, f) => health?.feeds?.find(x => x.provider === p && x.feed === f);
  const p50 = (p, f) => feed(p, f)?.gz_bytes?.p50 ?? null;
  const set = (k, v) => {
    if (v != null && Number.isFinite(v)) s[k] = v;
  };
  if (health) {
    set('tpeEta', p50('tp', 'eta'));
    set('ntpcEta', p50('ntpc', 'eta'));
    set('tpeGps', p50('tp', 'gps'));
    set('ntpcGps', p50('ntpc', 'gps'));
    set('tpeA2', p50('tp', 'a2'));
    set('ntpcA2', p50('ntpc', 'a2'));
    const st = ['stop', 'stoploc', 'route'].map(f => p50('tp', f));
    if (st.every(v => v != null))
      set(
        'tpeStatic',
        st.reduce((x, y) => x + y, 0),
      );
    set('ntpcBlobStatic', p50('ntpc', 'route'));
  }
  if (probe) {
    const d = k => probe.dynamic?.find(x => x.key === k);
    set('tpeEta', d('tpe/eta')?.gzBytes?.p50);
    set('ntpcEta', d('ntpc/eta')?.gzBytes?.p50);
    set('tpeGps', d('tpe/gps')?.gzBytes?.p50);
    set('ntpcGps', d('ntpc/gps')?.gzBytes?.p50);
  }
  const run = l => session?.runs?.find(r => r.label === l)?.byPhase?.total;
  const cold = run('cold'),
    warm = run('warm');
  if (cold) {
    set('tilesColdBytes', cold['ofm-tiles']?.bytes);
    set('tileRequestsCold', cold['ofm-tiles']?.requests);
    if (cold.proxy?.requests) set('proxyStatic', cold.proxy.bytes);
  }
  if (warm) {
    set('tilesWarmBytes', warm['ofm-tiles']?.bytes ?? 0);
    set('tileRequestsWarm', warm['ofm-tiles']?.requests ?? 0);
  }
  return s;
}

/** Source cadence from a probe run (median clock step and server lag), else the assumptions'. */
export function feedsFrom(probe, feeds) {
  const d = k => probe?.dynamic?.find(x => x.key === k);
  return {
    ...feeds,
    etaSourcePeriodS: d('tpe/eta')?.clockStepS?.p50 ?? feeds.etaSourcePeriodS,
    gpsSourcePeriodS: d('tpe/gps')?.clockStepS?.p50 ?? feeds.gpsSourcePeriodS,
    serverLagS: d('tpe/eta')?.serverLagS?.p50 ?? feeds.serverLagS,
  };
}
