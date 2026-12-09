// Browser-flow coverage report: maps the block coverage e2e/coverage-hook.mjs saved back to TypeScript lines through Vite's inline
// source maps, and, when `npm run coverage` has written coverage/coverage-final.json, unions it with the unit-test coverage.
//   node e2e/coverage-report.mjs [rawDir] [outDir]       (run.mjs --coverage calls it after the flows)
// Writes to outDir (default e2e/out/coverage/): dirs.tsv, files.tsv, main-sections.tsv and main-gaps.txt.
// A line counted here ran during a flow; whether the flow checked anything about it is another matter.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inlineSourceMap, linesRan, modulePath, sections, toRanges, unitLines } from './coverage-lib.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const rawDir = path.resolve(process.argv[2] ?? path.join(root, 'e2e/out/coverage/raw'));
const outDir = path.resolve(process.argv[3] ?? path.join(root, 'e2e/out/coverage'));
const unitPath = path.join(root, 'coverage/coverage-final.json');
/** The app root (main.ts's body until step 6.4): its named functions and sections are reported. */
const ROOT = 'src/app/bootstrap.ts';

const files = fs.existsSync(rawDir) ? fs.readdirSync(rawDir).filter(f => f.endsWith('.json')) : [];
if (!files.length) {
  console.error(`e2e coverage: no coverage files in ${rawDir}`);
  process.exit(1);
}
const ran = new Map(), // module → Set(lines run by a flow)
  seen = new Map(), // module → Set(lines with code in the served module)
  fns = new Map(); // `module:line name` → { flows }
const maps = new Map();
const flows = new Set();
for (const f of files) {
  const flow = f.replace(/-\d+-\d+\.json$/, '');
  flows.add(flow);
  for (const e of JSON.parse(fs.readFileSync(path.join(rawDir, f), 'utf8'))) {
    const mod = modulePath(e.url),
      source = e.source ?? e.text;
    if (!mod || !source) continue;
    let map = maps.get(source);
    if (map === undefined) maps.set(source, (map = inlineSourceMap(source)));
    if (!map) continue;
    const r = linesRan(source, e.functions, map);
    const R = ran.get(mod) ?? new Set(),
      S = seen.get(mod) ?? new Set();
    for (const l of r.ran) R.add(l);
    for (const l of r.seen) S.add(l);
    ran.set(mod, R);
    seen.set(mod, S);
    if (mod !== ROOT) continue;
    const starts = [0];
    for (let i = 0; i < source.length; i++) if (source.charCodeAt(i) === 10) starts.push(i + 1);
    for (const fn of e.functions) {
      if (!fn.functionName) continue;
      const o = fn.ranges[0].startOffset;
      let lo = 0,
        hi = starts.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (starts[mid] <= o) lo = mid;
        else hi = mid - 1;
      }
      const at = map.findEntry(lo, o - starts[lo]);
      if (at?.originalLine === undefined) continue;
      const key = `${at.originalLine + 1}\t${fn.functionName}`;
      const h = fns.get(key) ?? { flows: new Set() };
      if (fn.ranges[0].count > 0) h.flows.add(flow);
      fns.set(key, h);
    }
  }
}

// Denominators: the unit run's statement lines when there is one (every src file, loaded by a flow or not), else the lines the
// served modules had code on.
const unit = fs.existsSync(unitPath) ? JSON.parse(fs.readFileSync(unitPath, 'utf8')) : null;
const per = new Map(); // module → { all, unitRan }
if (unit) for (const [abs, c] of Object.entries(unit)) per.set(path.relative(root, abs), unitLines(c));
else for (const [mod, s] of seen) per.set(mod, { all: s, ran: new Set() });

const pct = (a, b) => (b ? ((100 * a) / b).toFixed(1) : '-').padStart(5);
const rows = [];
for (const [mod, { all, ran: u }] of per) {
  if (!all.size) continue;
  const e = ran.get(mod) ?? new Set();
  let nu = 0,
    ne = 0,
    nb = 0;
  for (const l of all) {
    nu += +u.has(l);
    ne += +e.has(l);
    nb += +(u.has(l) || e.has(l));
  }
  rows.push({ mod, n: all.size, nu, ne, nb, loaded: ran.has(mod) });
}
rows.sort((a, b) => b.n - b.nb - (a.n - a.nb));
fs.mkdirSync(outDir, { recursive: true });
const head = unit ? 'lines\tunit%\te2e%\teither%' : 'lines\te2e%';
const cells = r => (unit ? [r.n, pct(r.nu, r.n), pct(r.ne, r.n), pct(r.nb, r.n)] : [r.n, pct(r.ne, r.n)]);
fs.writeFileSync(
  path.join(outDir, 'files.tsv'),
  [`file\t${head}\tuncovered\tloaded`, ...rows.map(r => [r.mod, ...cells(r), r.n - r.nb, r.loaded ? 'y' : 'n'].join('\t'))].join('\n') +
    '\n',
);
const dirs = new Map();
for (const r of rows) {
  const d = r.mod.split('/').length > 2 ? r.mod.split('/').slice(0, 2).join('/') + '/' : r.mod;
  const D = dirs.get(d) ?? { mod: d, n: 0, nu: 0, ne: 0, nb: 0 };
  for (const k of ['n', 'nu', 'ne', 'nb']) D[k] += r[k];
  dirs.set(d, D);
}
const total = { mod: 'TOTAL', n: 0, nu: 0, ne: 0, nb: 0 };
for (const D of dirs.values()) for (const k of ['n', 'nu', 'ne', 'nb']) total[k] += D[k];
const dirLines = [`area\t${head}`, ...[...dirs.values(), total].map(D => [D.mod, ...cells(D)].join('\t'))];
fs.writeFileSync(path.join(outDir, 'dirs.tsv'), dirLines.join('\n') + '\n');

// The app root (src/app/bootstrap.ts, main.ts's body until step 6.4) by section, with the named functions no flow ran and the longest
// unrun line ranges.
const mainSrc = fs.readFileSync(path.join(root, ROOT), 'utf8').split('\n');
const main = per.get(ROOT),
  mainRan = ran.get(ROOT) ?? new Set();
const fnList = [...fns].map(([k, v]) => ({ line: +k.split('\t')[0], name: k.split('\t')[1], flows: v.flows }));
const secLines = ['section\tlines\texec\te2e%\tfns run\tflows'],
  gaps = [];
for (const s of sections(mainSrc)) {
  let n = 0,
    h = 0;
  const unrun = [];
  for (let l = s.start; l <= s.end; l++)
    if (main?.all.has(l)) {
      n++;
      if (mainRan.has(l) || main.ran.has(l)) h++;
      else unrun.push(l);
    }
  const sf = fnList.filter(f => f.line >= s.start && f.line <= s.end);
  const fl = new Set(sf.flatMap(f => [...f.flows]));
  secLines.push(
    [
      `${s.start}-${s.end} ${s.name}`,
      s.end - s.start + 1,
      n,
      pct(h, n),
      `${sf.filter(f => f.flows.size).length}/${sf.length}`,
      fl.size,
    ].join('\t'),
  );
  const big = toRanges(unrun, 3)
    .filter(([a, b]) => b - a >= 4)
    .sort((x, y) => y[1] - y[0] - (x[1] - x[0]))
    .slice(0, 8)
    .map(([a, b]) => `  lines ${a}-${b}: ${mainSrc[a - 1].trim().slice(0, 90)}`);
  const never = sf.filter(f => !f.flows.size).map(f => `  never run: ${f.name} (${f.line})`);
  if (big.length || never.length) gaps.push(`## ${s.name} (${s.start}-${s.end})`, ...never, ...big, '');
}
fs.writeFileSync(path.join(outDir, 'main-sections.tsv'), secLines.join('\n') + '\n');
fs.writeFileSync(path.join(outDir, 'main-gaps.txt'), gaps.join('\n'));

const table = ls =>
  ls
    .map(l =>
      l
        .split('\t')
        .map((c, i) => (i ? c.padStart(7) : c.padEnd(52)))
        .join(' '),
    )
    .join('\n');
console.log(
  `\ne2e coverage: ${files.length} page recordings from ${flows.size} flows${unit ? ', unioned with coverage/coverage-final.json' : ' (run `npm run coverage` first to add unit-test coverage)'}`,
);
console.log(table(dirLines));
console.log(`\n${ROOT} by section\n${table(secLines)}`);
console.log(`\nFull tables: ${path.relative(process.cwd(), outDir)}/ (files.tsv, main-sections.tsv, main-gaps.txt)`);
console.log('Not visible: the data worker (data/worker.ts and the code it runs) and the native renderer paths (the flows run GL JS).');
