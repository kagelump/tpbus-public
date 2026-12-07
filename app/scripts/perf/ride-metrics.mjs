// Metrics for the follow-a-bus benchmark (`npm run perf:ride`). Pure functions: per-second samples in, phase summaries out.

export const quantile = (values, q) => {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil(q * s.length) - 1))];
};
const r1 = v => (typeof v === 'number' && Number.isFinite(v) ? +v.toFixed(1) : null);
const sum = v => v.reduce((a, b) => a + b, 0);

/**
 * One phase from its per-second samples. Each sample covers `ms` of wall time and carries the main thread's busy time in it (`taskMs`,
 * with `scriptMs` and `layoutMs` the script and style/layout parts), the map's render count, and the rAF intervals that ended in it.
 * Busy ms per second is the headline: a vsync-capped frame time cannot show work that still fits in a frame, but it costs battery and
 * is what runs out first on a slower phone.
 */
export function summarizePhase(samples, budgetMs = 16.67) {
  const secs = sum(samples.map(s => s.ms)) / 1000;
  if (!secs) return null;
  const frames = samples.flatMap(s => s.frames);
  const per = k => r1(sum(samples.map(s => s[k] ?? 0)) / secs);
  return {
    seconds: r1(secs),
    busyMsPerS: per('taskMs'),
    scriptMsPerS: per('scriptMs'),
    layoutMsPerS: per('layoutMs'),
    rendersPerS: per('renders'),
    framesPerS: r1(frames.length / secs),
    frameP50Ms: r1(quantile(frames, 0.5)),
    frameP95Ms: r1(quantile(frames, 0.95)),
    frameMaxMs: r1(frames.length ? Math.max(...frames) : null),
    overBudgetPercent: frames.length ? r1((100 * frames.filter(f => f > budgetMs * 1.5).length) / frames.length) : null,
    longTasks: sum(samples.map(s => s.longTasks ?? 0)),
  };
}

/** Median of each numeric field over runs (one summary per run), so runs of different lengths weigh the same. */
export function medianOfRuns(summaries) {
  const ok = summaries.filter(Boolean);
  if (!ok.length) return null;
  const out = {};
  for (const k of Object.keys(ok[0])) {
    const v = ok.map(s => s[k]).filter(x => typeof x === 'number');
    out[k] = v.length ? r1(quantile(v, 0.5)) : null;
  }
  out.runs = ok.length;
  return out;
}

/**
 * Self time per function in a Chrome `.cpuprofile`, heaviest first: `{ name, where, ms, percent }`. `where` is the script's file name and
 * line, so a minified bundle still says which chunk the time went to. `(idle)` is left out of the percentages. `keepSecond(i)` keeps only
 * the samples in whole seconds i since the profile started (the harness's per-second samples), to split moving from standing.
 */
export function profileHotspots(profile, top = 25, keepSecond = null) {
  const byId = new Map(profile.nodes.map(n => [n.id, n]));
  const self = new Map();
  const { samples = [], timeDeltas = [] } = profile;
  let at = 0; // µs since the profile started
  for (let i = 0; i < samples.length; i++) {
    at += timeDeltas[i] ?? 0;
    if (keepSecond && !keepSecond(Math.floor(at / 1e6))) continue;
    const dt = (timeDeltas[i + 1] ?? 0) / 1000; // a sample's time is the gap to the next one
    self.set(samples[i], (self.get(samples[i]) ?? 0) + dt);
  }
  const agg = new Map();
  for (const [id, ms] of self) {
    const cf = byId.get(id)?.callFrame;
    if (!cf) continue;
    const name = cf.functionName || '(anonymous)',
      file = (cf.url || '').split('/').pop().split('?')[0],
      where = file ? `${file}:${cf.lineNumber + 1}:${cf.columnNumber + 1}` : '';
    const key = name + ' ' + where;
    const a = agg.get(key) ?? { name, where, file, ms: 0 };
    a.ms += ms;
    agg.set(key, a);
  }
  // inclusive: each node's self time plus its subtree's, counted once per function on a path (recursion is not double counted)
  const total = new Map();
  const walk = (id, onPath) => {
    const n = byId.get(id),
      cf = n.callFrame,
      key = (cf.functionName || '(anonymous)') + ' ' + (cf.url || '').split('/').pop().split('?')[0] + ':' + (cf.lineNumber + 1);
    let t = self.get(id) ?? 0;
    const fresh = !onPath.has(key);
    if (fresh) onPath.add(key);
    for (const c of n.children ?? []) t += walk(c, onPath);
    if (fresh) {
      onPath.delete(key);
      total.set(key, (total.get(key) ?? 0) + t);
    }
    return t;
  };
  const root = profile.nodes[0]?.id;
  if (root !== undefined) walk(root, new Set());
  const all = [...agg.values()],
    busy = sum(all.filter(a => a.name !== '(idle)').map(a => a.ms));
  const byFile = new Map();
  for (const a of all) if (a.name !== '(idle)') byFile.set(a.file || a.name, (byFile.get(a.file || a.name) ?? 0) + a.ms);
  return {
    busyMs: r1(busy),
    functions: all
      .filter(a => a.name !== '(idle)')
      .sort((a, b) => b.ms - a.ms)
      .slice(0, top)
      .map(a => ({ name: a.name, where: a.where, ms: r1(a.ms), percent: r1((100 * a.ms) / busy) })),
    inclusive: [...total]
      .filter(([k]) => !/^\((root|program|idle|garbage collector)\)/.test(k))
      .sort((a, b) => b[1] - a[1])
      .slice(0, top)
      .map(([k, ms]) => ({ name: k, ms: r1(ms), percent: r1((100 * ms) / busy) })),
    files: [...byFile]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10)
      .map(([file, ms]) => ({ file, ms: r1(ms), percent: r1((100 * ms) / busy) })),
  };
}
