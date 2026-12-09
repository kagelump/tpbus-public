// Pure helpers for the browser-flow coverage report (e2e/coverage-report.mjs); tested in tests/e2e-coverage.test.ts.
import { SourceMap } from 'node:module';

/** Per-character execution counts of a script from V8 block coverage: outer ranges first, nested ranges overwrite them; -1 = no range. */
export function paintCounts(length, functions) {
  const counts = new Int32Array(length).fill(-1);
  const ranges = functions.flatMap(f => f.ranges);
  ranges.sort((a, b) => a.startOffset - b.startOffset || b.endOffset - a.endOffset);
  for (const r of ranges) counts.fill(r.count, r.startOffset, Math.min(r.endOffset, length));
  return counts;
}

/** The inline source map a Vite-served module ends with, or null. */
export function inlineSourceMap(source) {
  const m = source.match(/\/\/# sourceMappingURL=data:application\/json;(?:charset=utf-8;)?base64,([A-Za-z0-9+/=]+)\s*$/);
  return m ? new SourceMap(JSON.parse(Buffer.from(m[1], 'base64').toString('utf8'))) : null;
}

/**
 * Original (1-based) lines a coverage entry ran. Each generated line is attributed to the original line of its first token, which
 * is approximate for generated lines that mix statements. `seen` holds every original line that had code; `ran` the ones that ran.
 */
export function linesRan(source, functions, map) {
  const counts = paintCounts(source.length, functions);
  const seen = new Set(),
    ran = new Set();
  let off = 0;
  for (const [i, line] of source.split('\n').entries()) {
    const col = line.search(/\S/);
    if (col >= 0 && !line.startsWith('//# sourceMappingURL')) {
      const e = map.findEntry(i, col);
      if (e && e.originalLine !== undefined && e.originalSource) {
        seen.add(e.originalLine + 1);
        if (counts[off + col] > 0) ran.add(e.originalLine + 1);
      }
    }
    off += line.length + 1;
  }
  return { seen, ran };
}

/** Repo-relative module path of a Vite dev-server URL (`/src/main.ts?t=…` → `src/main.ts`), or null for anything else. */
export function modulePath(url) {
  try {
    const p = decodeURIComponent(new URL(url).pathname).replace(/^\//, '');
    return /^src\/.*\.ts$/.test(p) ? p : null;
  } catch {
    return null;
  }
}

/** The app root's sections (src/app/bootstrap.ts, main.ts's body until step 6.4) from its `// ---- name` markers, at the top level or
 *  one indent in (the units the refactor moves out one at a time). */
export function sections(lines) {
  const out = [{ start: 1, name: 'imports and top-level state' }];
  lines.forEach((l, i) => {
    const m = l.match(/^ {0,2}\/\/ ---- (.*)/);
    if (m) out.push({ start: i + 1, name: m[1].split(/[:(.]/)[0].trim().slice(0, 48) });
  });
  return out.map((s, i) => ({ ...s, end: (out[i + 1]?.start ?? lines.length + 1) - 1 }));
}

/** Sorted line numbers to [first, last] ranges, merging gaps of up to `slack` lines. */
export function toRanges(lines, slack = 0) {
  const out = [];
  for (const l of [...lines].sort((a, b) => a - b)) {
    const r = out.at(-1);
    if (r && l <= r[1] + 1 + slack) r[1] = l;
    else out.push([l, l]);
  }
  return out;
}

/** Statement start lines of one istanbul (vitest coverage-final.json) file entry: all, and the ones a unit test ran. */
export function unitLines(fileCoverage) {
  const all = new Set(),
    ran = new Set();
  for (const [id, n] of Object.entries(fileCoverage.s)) {
    const l = fileCoverage.statementMap[id].start.line;
    all.add(l);
    if (n) ran.add(l);
  }
  return { all, ran };
}
