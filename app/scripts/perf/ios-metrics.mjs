// CPU per scenario phase from an Instruments Activity Monitor recording (table `activity-monitor-process-live`, about one sample a
// second, with each process's cumulative CPU time) and the app's `[tpbus:perf]` phase markers (device wall clock). Pure functions; see
// scripts/perf-ios.mjs for the recording.
import { processOf } from './xctrace.mjs';

/** Per pid: its name, responsible process and cumulative CPU (ns) at each sample time (ns since the recording started). */
export function samplesByPid(table) {
  const out = new Map();
  for (const r of table.rows) {
    const p = processOf(r.process),
      t = r.start?.value,
      cpu = r['cpu-total']?.value;
    if (!p || !Number.isFinite(p.pid) || typeof t !== 'number' || typeof cpu !== 'number') continue;
    let e = out.get(p.pid);
    if (!e) out.set(p.pid, (e = { pid: p.pid, name: p.name, responsible: processOf(r['responsible-process']), points: [] }));
    e.points.push({ t, cpu });
  }
  for (const e of out.values()) e.points.sort((a, b) => a.t - b.t);
  return out;
}

const WEBKIT = {
  'com.apple.WebKit.WebContent': 'webcontent',
  'com.apple.WebKit.GPU': 'gpu',
  'com.apple.WebKit.Networking': 'networking',
};
/**
 * Which processes are the app's. iOS reports launchd as every WebKit process's responsible process, and other Capacitor apps are also
 * called "App", so the harness launches the app after the recording starts and this takes the processes that first appear after the
 * first sample: the app (`appName`) and WebKit processes. A simulator's processes are Mac processes: there the responsible process is
 * the simulator's `launchd_sim`, and the same names also belong to Mac apps (whose WebKit processes name their app), so processes must
 * share the app's responsible process. The render server (backboardd) is reported on its own: it composites every app's layers, so its
 * share of a map's cost moves when the map moves from WebGL to a native view. `webkit: false` for an app with no WebView (the native
 * bound app): on a phone every WebKit process shares launchd, so another app's would otherwise be counted.
 */
export function classify(byPid, { appName = 'App', webkit = true } = {}) {
  let first = Infinity;
  for (const e of byPid.values()) first = Math.min(first, e.points[0]?.t ?? Infinity);
  const groups = { app: [], webcontent: [], gpu: [], networking: [], backboardd: [] };
  const fresh = e => e.points[0].t > first;
  const apps = [...byPid.values()].filter(e => fresh(e) && e.name === appName);
  // the app's device launchd (`launchd` on a phone, a simulator's `launchd_sim`); null when the export has no responsible column
  const home = apps[0]?.responsible?.pid ?? null;
  const ours = e => home === null || e.responsible?.pid === home;
  for (const e of byPid.values()) {
    if (e.name === 'backboardd' && ours(e)) groups.backboardd.push(e.pid);
    else if (fresh(e) && e.name === appName && ours(e)) groups.app.push(e.pid);
    else if (webkit && fresh(e) && WEBKIT[e.name] && ours(e)) groups[WEBKIT[e.name]].push(e.pid);
  }
  return groups;
}

/** Cumulative CPU (ns) at `t`, linear between samples; before the first sample a process that appeared later had used none. */
export function cpuAt(points, t) {
  if (!points.length || t <= points[0].t) return points.length && t >= points[0].t ? points[0].cpu : 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1],
      b = points[i];
    if (t <= b.t) return a.cpu + ((b.cpu - a.cpu) * (t - a.t)) / (b.t - a.t);
  }
  return points[points.length - 1].cpu; // after the last sample (or the process died): no more known
}

/** The phases from the marker list: start/end pairs with their device times (ms) and fields. */
export function phasesFrom(markers) {
  const out = [];
  let open = null;
  for (const m of markers) {
    if (m.event === 'phase-start') open = m;
    else if (m.event === 'phase-end' && open && open.fields.phase === m.fields.phase && open.fields.pass === m.fields.pass) {
      out.push({
        scenario: String(m.fields.scenario),
        pass: Number(m.fields.pass),
        warmup: m.fields.warmup === 'true',
        phase: String(m.fields.phase),
        startMs: Number(open.fields.t),
        endMs: Number(m.fields.t),
        renders: Number(m.fields.renders ?? NaN),
        // the map-off build's WebGL calls in the phase (expected 0); absent in other builds
        ...(m.fields.gl !== undefined ? { gl: Number(m.fields.gl) } : {}),
      });
      open = null;
    }
  }
  return out;
}

/**
 * CPU per phase and group as average cores busy (CPU time / wall time; 1.0 = one core fully busy). `trimMs` is dropped at both ends of
 * each phase: the phone's and the Mac's clocks differ by a fraction of a second, and an action's first frames belong to its phase.
 */
export function phaseCpu(byPid, groups, phases, traceStartMs, { trimMs = 1000 } = {}) {
  const all = [...byPid.keys()];
  return phases.map(p => {
    const a = (p.startMs + trimMs - traceStartMs) * 1e6,
      b = (p.endMs - trimMs - traceStartMs) * 1e6,
      wallNs = b - a;
    const busy = pids => pids.reduce((s, pid) => s + (cpuAt(byPid.get(pid).points, b) - cpuAt(byPid.get(pid).points, a)), 0) / wallNs;
    const cores = Object.fromEntries(Object.entries(groups).map(([g, pids]) => [g, busy(pids)]));
    cores.appTotal = cores.app + cores.webcontent + cores.gpu + cores.networking;
    // A native map moves compositing between the app's processes and the render server: compare implementations on this.
    cores.withRender = cores.appTotal + cores.backboardd;
    cores.system = busy(all);
    return { ...p, wallMs: wallNs / 1e6, covered: a >= 0, cores };
  });
}

const median = xs => {
  const s = xs.filter(Number.isFinite).sort((x, y) => x - y);
  if (!s.length) return null;
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
/** Median over the measured (non-warm-up) passes, per scenario phase, in script order. */
export function summarize(measured) {
  const keys = [];
  const by = new Map();
  for (const r of measured) {
    if (r.warmup) continue;
    const k = `${r.scenario}/${r.phase}`;
    if (!by.has(k)) {
      by.set(k, []);
      keys.push(k);
    }
    by.get(k).push(r);
  }
  return keys.map(k => {
    const rs = by.get(k),
      groups = Object.keys(rs[0].cores);
    return {
      key: k,
      passes: rs.length,
      renders: median(rs.map(r => r.renders)),
      cores: Object.fromEntries(groups.map(g => [g, median(rs.map(r => r.cores[g]))])),
    };
  });
}

/** A fixed-width table of the summary (cores as % of one core). */
export function formatSummary(rows) {
  // `system` (every process) stays in results.json but not here: it swings with other processes, Instruments' own agents included.
  const cols = ['withRender', 'appTotal', 'app', 'webcontent', 'gpu', 'networking', 'backboardd'];
  const pct = v => (v === null || v === undefined ? '-' : (v * 100).toFixed(1));
  const head = ['phase'.padEnd(24), ...cols.map(c => c.padStart(10)), 'renders'.padStart(8)].join(' ');
  const lines = rows.map(r =>
    [r.key.padEnd(24), ...cols.map(c => pct(r.cores[c]).padStart(10)), String(r.renders ?? '-').padStart(8)].join(' '),
  );
  return [head, ...lines].join('\n');
}

/**
 * The app's processes in a simulator, from `ps -axo pid=,comm=` on the Mac taken while the app runs: the newest `App` (`appName`)
 * installed on that simulator (`/Devices/<udid>/`), the simulator runtime's WebKit processes started after it, and the runtime's backboardd.
 * Mac apps' WebKit processes have the same names but live outside the simulator runtime.
 */
export function simProcesses(ps, udid, appName = 'App') {
  const procs = ps
    .split('\n')
    .map(l => /^\s*(\d+)\s+(.+)$/.exec(l))
    .filter(Boolean)
    .map(m => ({ pid: Number(m[1]), path: m[2].trim() }));
  const base = p => p.path.slice(p.path.lastIndexOf('/') + 1);
  const app = procs
    .filter(p => p.path.includes(`/Devices/${udid}/`) && p.path.endsWith(`/${appName}.app/${appName}`))
    .sort((a, b) => b.pid - a.pid)[0];
  const groups = { app: app ? [app.pid] : [], webcontent: [], gpu: [], networking: [], backboardd: [] };
  for (const p of procs) {
    if (!p.path.includes('.simruntime/')) continue;
    if (base(p) === 'backboardd') groups.backboardd.push(p.pid);
    else if (app && WEBKIT[base(p)] && p.pid > app.pid) groups[WEBKIT[base(p)]].push(p.pid);
  }
  return groups;
}

/** Per phase, the perf build's main-thread JavaScript totals (`phase-js`) and heaviest callbacks (`phase-js-fn`), with the phase's length. */
export function jsByPhase(markers) {
  const wall = new Map(phasesFrom(markers).map(p => [`${p.scenario}/${p.pass}/${p.phase}`, p]));
  const out = new Map();
  for (const m of markers) {
    const f = m.fields,
      k = `${f.scenario}/${f.pass}/${f.phase}`;
    if (m.event === 'phase-js') {
      const p = wall.get(k);
      out.set(k, {
        scenario: String(f.scenario),
        pass: Number(f.pass),
        phase: String(f.phase),
        warmup: p?.warmup ?? false,
        wallMs: p ? p.endMs - p.startMs : NaN,
        jsMs: Number(f.jsMs),
        renders: Number(f.renders),
        renderMs: Number(f.renderMs),
        maxRenderMs: Number(f.maxRenderMs),
        callbacks: Number(f.callbacks),
        top: [],
      });
    } else if (m.event === 'phase-js-fn') out.get(k)?.top.push({ fn: String(f.fn), ms: Number(f.ms), n: Number(f.n), max: Number(f.max) });
  }
  return [...out.values()];
}

/** Measured phases: JS ms and map render ms per second of phase, renders per second, then the heaviest callbacks. */
export function formatJs(rows, n = 5) {
  const lines = [
    ['phase'.padEnd(26), 'js ms/s'.padStart(8), 'render ms/s'.padStart(12), 'renders/s'.padStart(10), 'max render'.padStart(11)].join(' '),
  ];
  for (const r of rows.filter(r => !r.warmup)) {
    const s = r.wallMs / 1000;
    lines.push(
      [
        `${r.scenario}/${r.phase} p${r.pass}`.padEnd(26),
        (r.jsMs / s).toFixed(1).padStart(8),
        (r.renderMs / s).toFixed(1).padStart(12),
        (r.renders / s).toFixed(1).padStart(10),
        `${r.maxRenderMs.toFixed(1)} ms`.padStart(11),
      ].join(' '),
    );
    for (const f of r.top.slice(0, n))
      lines.push(`    ${(f.ms / s).toFixed(1).padStart(6)} ms/s  ${f.n}x max ${f.max} ms  ${f.fn.slice(0, 90)}`);
  }
  return lines.join('\n');
}

/**
 * The bridge benchmark's steps (`bridge-stats` markers), the median over passes per step: messages sent and received, one-way latency
 * percentiles (ms) and bytes per message.
 */
export function bridgeSummary(stats) {
  const by = new Map();
  for (const s of stats) {
    const k = `${s.transport}-${s.payload}-${s.hz}`;
    if (!by.has(k)) by.set(k, []);
    by.get(k).push(s);
  }
  const med = xs => {
    const v = xs.filter(Number.isFinite).sort((a, b) => a - b);
    return v.length ? (v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2) : null;
  };
  return [...by.entries()].map(([key, rows]) => ({
    key,
    dir: String(rows[0].dir),
    sent: med(rows.map(r => Number(r.sent))),
    got: med(rows.map(r => Number(r.got))),
    p50: med(rows.map(r => Number(r.p50))),
    p95: med(rows.map(r => Number(r.p95))),
    bytes: med(rows.map(r => Number(r.bytes))),
  }));
}

/** The bridge summary as a table. */
export function formatBridge(stats) {
  const f = v => (v === null ? '-' : String(Math.round(v * 100) / 100));
  const cols = [
    ['step', 22, r => r.key],
    ['dir', 5, r => r.dir],
    ['sent', 6, r => f(r.sent)],
    ['got', 6, r => f(r.got)],
    ['p50 ms', 8, r => f(r.p50)],
    ['p95 ms', 8, r => f(r.p95)],
    ['bytes', 7, r => f(r.bytes)],
  ];
  const line = cells => cells.map((c, i) => (i < 2 ? c.padEnd(cols[i][1]) : c.padStart(cols[i][1]))).join(' ');
  return [line(cols.map(c => c[0])), ...bridgeSummary(stats).map(r => line(cols.map(c => c[2](r))))].join('\n');
}
