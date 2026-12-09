import { describe, it, expect } from 'vitest';
// @ts-expect-error -- plain .mjs helper without type declarations
import { paintCounts, linesRan, modulePath, sections, toRanges, unitLines } from '../e2e/coverage-lib.mjs';
import { SourceMap } from 'node:module';

/** A one-to-one source map: generated line i, column c ↔ original line i, column c, for `lines` lines. */
function identityMap(lines: number) {
  // VLQ: each line's single segment is "AACA" (col 0, source 0, +1 original line, col 0); the first is "AAAA".
  const mappings = Array.from({ length: lines }, (_, i) => (i === 0 ? 'AAAA' : 'AACA')).join(';');
  return new SourceMap({ version: 3, sources: ['a.ts'], names: [], mappings, file: 'a.js' } as never);
}

describe('browser-flow coverage helpers', () => {
  it('paints nested V8 ranges over their outer function range', () => {
    const counts = paintCounts(10, [
      {
        ranges: [
          { startOffset: 0, endOffset: 10, count: 1 },
          { startOffset: 4, endOffset: 7, count: 0 },
        ],
      },
    ]);
    expect([...counts]).toEqual([1, 1, 1, 1, 0, 0, 0, 1, 1, 1]);
  });

  it('maps the lines that ran back through the source map, by each line’s first token', () => {
    const source = 'a();\nif (x) {\n  b();\n}\n';
    // The function ran; the block from `  b();` to the end of line 3 did not.
    const b = source.indexOf('  b();');
    const fns = [
      {
        ranges: [
          { startOffset: 0, endOffset: source.length, count: 1 },
          { startOffset: b, endOffset: b + 7, count: 0 },
        ],
      },
    ];
    const { seen, ran } = linesRan(source, fns, identityMap(4));
    expect([...seen].sort()).toEqual([1, 2, 3, 4]);
    expect([...ran].sort()).toEqual([1, 2, 4]);
  });

  it('keeps only the app’s TypeScript modules, without the dev server’s query', () => {
    expect(modulePath('http://127.0.0.1:5299/src/main.ts?t=123')).toBe('src/main.ts');
    expect(modulePath('http://127.0.0.1:5299/src/ui/a%20b.ts')).toBe('src/ui/a b.ts');
    expect(modulePath('http://127.0.0.1:5299/node_modules/.vite/deps/maplibre-gl.js')).toBeNull();
    expect(modulePath('not a url')).toBeNull();
  });

  it('splits the app root at its `// ---- name` markers, at the top level or one indent in', () => {
    const lines = ['import x;', '// ---- boot', 'boot();', '  // ---- stop view: the sheet', 'a();', 'b();'];
    expect(sections(lines)).toEqual([
      { start: 1, end: 1, name: 'imports and top-level state' },
      { start: 2, end: 3, name: 'boot' },
      { start: 4, end: 6, name: 'stop view' },
    ]);
  });

  it('turns lines into ranges, bridging small gaps when asked', () => {
    expect(toRanges([5, 1, 2, 3, 9])).toEqual([
      [1, 3],
      [5, 5],
      [9, 9],
    ]);
    expect(toRanges([1, 2, 5, 9], 2)).toEqual([
      [1, 5],
      [9, 9],
    ]);
  });

  it('reads statement lines from an istanbul file entry', () => {
    const fc = {
      s: { 0: 1, 1: 0, 2: 3 },
      statementMap: { 0: { start: { line: 1 } }, 1: { start: { line: 2 } }, 2: { start: { line: 2 } } },
    };
    const { all, ran } = unitLines(fc);
    expect([...all]).toEqual([1, 2]);
    expect([...ran]).toEqual([1, 2]);
  });
});
