// Where CPU went, per scenario phase and process group, from an Instruments Time Profiler recording (table `time-profile`: one row per
// sample, ~1 ms of one thread running, with its call stack, leaf first). Pure functions; scripts/perf-ios.mjs records and exports.
import { eachRow, processOf } from './xctrace.mjs';

/** A frame's label: its symbol, or library+address when unsymbolicated. And its library. */
function frameOf(cell) {
  const name = cell?.attrs?.name ?? cell?.fmt ?? '?',
    lib = cell?.children?.find(c => c?.tag === 'binary')?.attrs?.name ?? '?';
  return { sym: /^0x[0-9a-f]+$/i.test(name) ? `${lib}+${name}` : name, lib };
}

const bump = (m, k, v) => m.set(k, (m.get(k) ?? 0) + v);

/**
 * Accumulate samples into `phases` (each { startMs, endMs } on the device clock, already trimmed) for the processes in `groups`
 * (group -> pids). Per phase and group: total sampled CPU (ns), self time by leaf symbol and by library, and inclusive time by symbol
 * (each symbol counted once per sample, so recursion does not double count).
 */
export function profileByPhase(xml, { groups, phases, traceStartMs }) {
  const groupOf = new Map();
  for (const [g, pids] of Object.entries(groups)) for (const pid of pids) groupOf.set(pid, g);
  const acc = phases.map(() => new Map());
  const cell = (pi, g) => {
    let c = acc[pi].get(g);
    if (!c) acc[pi].set(g, (c = { ns: 0, samples: 0, self: new Map(), lib: new Map(), incl: new Map() }));
    return c;
  };
  const starts = phases.map(p => (p.startMs - traceStartMs) * 1e6),
    ends = phases.map(p => (p.endMs - traceStartMs) * 1e6);
  eachRow(xml, row => {
    const t = row.time?.value;
    if (typeof t !== 'number') return;
    const pi = starts.findIndex((s, i) => t >= s && t < ends[i]);
    if (pi < 0) return;
    const proc = processOf(row.process) ?? processOf(row.thread?.children?.find(c => c?.tag === 'process'));
    const g = proc && groupOf.get(proc.pid);
    if (!g) return;
    const w = row.weight?.value ?? 1e6,
      frames = (row.stack?.children ?? []).filter(Boolean).map(frameOf),
      c = cell(pi, g);
    c.ns += w;
    c.samples++;
    if (frames.length) {
      bump(c.self, frames[0].sym, w);
      bump(c.lib, frames[0].lib, w);
    }
    for (const sym of new Set(frames.map(f => f.sym))) bump(c.incl, sym, w);
  });
  const top = (m, n, wallNs) =>
    [...m]
      .sort((a, b) => b[1] - a[1])
      .slice(0, n)
      .map(([k, ns]) => ({ k, pct: (100 * ns) / wallNs }));
  return phases.map((p, i) => {
    const wallNs = ends[i] - starts[i];
    return {
      ...p,
      groups: Object.fromEntries(
        [...acc[i]].map(([g, c]) => [
          g,
          {
            pct: (100 * c.ns) / wallNs,
            samples: c.samples,
            libs: top(c.lib, 12, wallNs),
            self: top(c.self, 25, wallNs),
            inclusive: top(c.incl, 40, wallNs),
          },
        ]),
      ),
    };
  });
}

/** A readable report: per phase and group, CPU as % of one core, then the top libraries and leaf symbols. */
export function formatProfile(rows, { groupsShown = ['webcontent', 'gpu', 'app', 'backboardd'], n = 8 } = {}) {
  const out = [];
  const f = v => v.toFixed(1).padStart(5);
  for (const r of rows) {
    out.push(`\n== ${r.scenario}/${r.phase} (pass ${r.pass}) ==`);
    for (const g of groupsShown) {
      const c = r.groups[g];
      if (!c) continue;
      out.push(`  ${g}: ${c.pct.toFixed(1)}% of a core`);
      out.push(
        `    libraries: ${c.libs
          .slice(0, 6)
          .map(x => `${x.k} ${x.pct.toFixed(1)}`)
          .join(', ')}`,
      );
      for (const x of c.self.slice(0, n)) out.push(`    ${f(x.pct)}  ${x.k.slice(0, 110)}`);
    }
  }
  return out.join('\n');
}
