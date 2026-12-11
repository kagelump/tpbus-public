// Search keys for a text column without a second copy of it. Most values are already their own key (fold(v) === v: Chinese names
// without 臺, punctuation or Latin letters), so a key column is the raw column itself plus the folded values of the rows that differ,
// and a scan looks in both. For all of Taiwan this keeps ~1/3 of POI keys and all but 340 of 236k street names out of memory.

import { joinColumn, rowAt, textAt, type TextColumn } from './text-column';

/** How a query sits in a key. */
export const enum Match {
  Exact = 0,
  Prefix = 1,
  Substring = 2,
}

export interface KeyColumn {
  /** The column searched where a row is its own key. */
  raw: TextColumn;
  /** Rows whose key differs from the raw value, ascending. */
  rows: Uint32Array;
  /** Their keys, in the same order. */
  keys: TextColumn;
}

/**
 * Builds keys for `raw`. With `sep`, a value is a `sep`-joined list and each element is folded on its own (so elements stay
 * addressable by position); `fold` must remove `sep` and '\n' from what it returns.
 */
export function buildKeyColumn(raw: TextColumn, fold: (s: string) => string, sep?: string): KeyColumn {
  const rows: number[] = [];
  const keys: string[] = [];
  const n = raw.start.length - 1;
  for (let i = 0; i < n; i++) {
    const v = textAt(raw, i);
    const k = sep ? v.split(sep).map(fold).join(sep) : fold(v);
    if (k !== v) {
      rows.push(i);
      keys.push(k);
    }
  }
  return { raw, rows: Uint32Array.from(rows), keys: joinColumn(keys) };
}

/** The position of `row` in `kc.rows`, or -1 when the row is its own key. */
function exceptionOf(kc: KeyColumn, row: number): number {
  let lo = 0;
  let hi = kc.rows.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const r = kc.rows[mid]!;
    if (r === row) return mid;
    if (r < row) lo = mid + 1;
    else hi = mid - 1;
  }
  return -1;
}

/** The key of one row. */
export function keyAt(kc: KeyColumn, row: number): string {
  const e = exceptionOf(kc, row);
  return e < 0 ? textAt(kc.raw, row) : textAt(kc.keys, e);
}

export interface KeyMatch {
  match: Match;
  /** Which element of the row's list (0 without a separator). */
  key: number;
}

/** Hits of `q` in one column of keys, best per row; `skip` says which rows of this column to ignore. */
function scanText(
  col: TextColumn,
  q: string,
  sep: string | undefined,
  max: number,
  rowOf: (r: number) => number,
  skip: (r: number) => boolean,
  out: Map<number, KeyMatch>,
): void {
  const text = col.text;
  const isEnd = (c: string | undefined) => c === '\n' || c === undefined || (sep !== undefined && c === sep);
  for (let at = text.indexOf(q); at >= 0 && out.size < max; at = text.indexOf(q, at + 1)) {
    const r = rowAt(col, at);
    if (skip(r)) continue;
    const rowStart = col.start[r]!;
    let keyStart = at;
    while (keyStart > rowStart && !(sep !== undefined && text[keyStart - 1] === sep)) keyStart--;
    let key = 0;
    if (sep !== undefined) for (let i = rowStart; i < keyStart; i++) if (text[i] === sep) key++;
    const match = keyStart === at ? (isEnd(text[at + q.length]) ? Match.Exact : Match.Prefix) : Match.Substring;
    const row = rowOf(r);
    const prev = out.get(row);
    if (!prev || match < prev.match || (match === prev.match && key < prev.key)) out.set(row, { match, key });
  }
}

/**
 * Every row whose key (or, with `sep`, one of its keys) holds `q`, with the best match and which key; `q` must be folded. Stops
 * after `max` rows.
 */
export function scanKeys(kc: KeyColumn, q: string, max: number, sep?: string): Map<number, KeyMatch> {
  const out = new Map<number, KeyMatch>();
  if (!q) return out;
  scanText(
    kc.raw,
    q,
    sep,
    max,
    r => r,
    r => exceptionOf(kc, r) >= 0,
    out,
  );
  scanText(
    kc.keys,
    q,
    sep,
    max,
    e => kc.rows[e]!,
    () => false,
    out,
  );
  return out;
}

/** Rows whose whole key is `key`, at most `max`. */
export function exactRows(kc: KeyColumn, key: string, max: number): number[] {
  const out: number[] = [];
  if (!key) return out;
  const find = (col: TextColumn, own: boolean) => {
    for (let at = col.text.indexOf(key + '\n'); at >= 0 && out.length < max; at = col.text.indexOf(key + '\n', at + 1)) {
      const r = rowAt(col, at);
      if (col.start[r] !== at) continue;
      if (own && exceptionOf(kc, r) >= 0) continue;
      out.push(own ? r : kc.rows[r]!);
    }
  };
  find(kc.raw, true);
  find(kc.keys, false);
  return out.sort((a, b) => a - b);
}
