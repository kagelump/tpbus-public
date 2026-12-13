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

/**
 * Candidate rows for one query, capped so that a one-character query stays cheap without losing its best matches: every whole-key
 * match is kept (there are few), prefixes up to twice `max`, and substrings only while the total is under `max`. (All of Taiwan with
 * a 5000 budget: 大, 台, s and t have over 5000 prefix matches, and capping those at 5000 changed their top 5; twice is enough.) A
 * plain cap would stop in column order, so a one-letter query could fill it with names that merely contain the letter before
 * reaching one that starts with it. Once the prefixes are full, a row kept as a substring stays one even if a later key of it starts
 * with the query: the price of not looking up the row of every later prefix.
 */
export class Candidates {
  /** Whole-key and prefix matches. */
  private starts = new Map<number, KeyMatch>();
  private subs = new Map<number, KeyMatch>();
  private prefixes = 0;

  constructor(private readonly max: number) {}

  /** Only whole keys can still be kept: the rest of a scan need only look for those. */
  get full(): boolean {
    return !this.wants(Match.Prefix) && !this.wants(Match.Substring);
  }

  /** Whether a match this good could still be kept: checked before the costlier work of finding its row. */
  wants(match: Match): boolean {
    if (match === Match.Exact) return true;
    if (match === Match.Prefix) return this.prefixes < 2 * this.max;
    return this.starts.size + this.subs.size < this.max;
  }

  /** Keeps the better match per row: the better kind, then the lower key. */
  add(row: number, match: Match, key: number): void {
    const better = (prev: KeyMatch | undefined) => !prev || match < prev.match || (match === prev.match && key < prev.key);
    if (match === Match.Substring) {
      if (this.starts.has(row) || !better(this.subs.get(row))) return;
      this.subs.set(row, { match, key });
      return;
    }
    const prev = this.starts.get(row);
    if (!better(prev)) return;
    if (!prev && match === Match.Prefix) this.prefixes++;
    this.starts.set(row, { match, key });
    this.subs.delete(row);
  }

  /** The kept rows with their best match: substrings only in what the whole keys and prefixes leave of `max`. */
  result(): Map<number, KeyMatch> {
    const out = new Map(this.starts);
    let room = this.max - this.starts.size;
    for (const [row, m] of this.subs) {
      if (room-- <= 0) break;
      out.set(row, m);
    }
    return out;
  }
}

/** Hits of `q` in one column of keys into `c`; `skip` says which rows of this column to ignore. */
function scanText(
  col: TextColumn,
  q: string,
  sep: string | undefined,
  c: Candidates,
  rowOf: (r: number) => number,
  keyOf: (row: number, key: number) => number,
  skip: (r: number) => boolean,
): void {
  const text = col.text;
  const isEnd = (ch: string | undefined) => ch === '\n' || ch === undefined || (sep !== undefined && ch === sep);
  const record = (at: number, match: Match) => {
    const r = rowAt(col, at);
    if (skip(r)) return;
    let key = 0;
    if (sep !== undefined) for (let i = col.start[r]!; i < at; i++) if (text[i] === sep) key++;
    const row = rowOf(r);
    c.add(row, match, keyOf(row, key));
  };
  // a whole-key match may be anywhere, so every hit is visited; the kind of match is read from its neighbours first, and the row is
  // only looked up for a hit that is kept
  let at = text.indexOf(q);
  for (; at >= 0 && !c.full; at = text.indexOf(q, at + 1)) {
    const match = at === 0 || isEnd(text[at - 1]) ? (isEnd(text[at + q.length]) ? Match.Exact : Match.Prefix) : Match.Substring;
    if (c.wants(match)) record(at, match);
  }
  if (at < 0) return;
  // budget spent: only whole keys are left, and indexOf can find those itself (the query with the end of a key after it)
  for (const end of sep === undefined ? ['\n'] : ['\n', sep]) {
    const needle = q + end;
    for (let e = text.indexOf(needle, at); e >= 0; e = text.indexOf(needle, e + 1))
      if (e === 0 || isEnd(text[e - 1])) record(e, Match.Exact);
  }
}

/**
 * Adds every row whose key (or, with `sep`, one of its keys) holds `q` to `c`, with the kind of match and which key (mapped by
 * `keyOf`); `q` must be folded.
 */
export function scanInto(
  kc: KeyColumn,
  q: string,
  c: Candidates,
  sep?: string,
  keyOf: (row: number, key: number) => number = (_, key) => key,
): void {
  if (!q) return;
  scanText(
    kc.raw,
    q,
    sep,
    c,
    r => r,
    keyOf,
    r => exceptionOf(kc, r) >= 0,
  );
  scanText(
    kc.keys,
    q,
    sep,
    c,
    e => kc.rows[e]!,
    keyOf,
    () => false,
  );
}

/**
 * Rows whose key (or, with `sep`, one of its keys) holds `q`, with the best match and which key; `q` must be folded. Keeps every
 * whole-key match and about `max` others, prefixes first (Candidates).
 */
export function scanKeys(kc: KeyColumn, q: string, max: number, sep?: string): Map<number, KeyMatch> {
  const c = new Candidates(max);
  scanInto(kc, q, c, sep);
  return c.result();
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

/**
 * Rows whose whole key is `key` followed by text that `rest` accepts ('' for the key itself): one pass over the column for what would
 * take an exactRows per ending (民權東路 and 民權東路一段…十段).
 */
export function rowsStartingWith(kc: KeyColumn, key: string, rest: (tail: string) => boolean): number[] {
  const out: number[] = [];
  if (!key) return out;
  const find = (col: TextColumn, own: boolean) => {
    for (let at = col.text.indexOf(key); at >= 0; at = col.text.indexOf(key, at + 1)) {
      if (at > 0 && col.text.charCodeAt(at - 1) !== 10) continue;
      const r = rowAt(col, at);
      if (col.start[r] !== at) continue;
      const end = col.text.indexOf('\n', at);
      if (!rest(col.text.slice(at + key.length, end < 0 ? undefined : end))) continue;
      if (own && exceptionOf(kc, r) >= 0) continue;
      out.push(own ? r : kc.rows[r]!);
    }
  };
  find(kc.raw, true);
  find(kc.keys, false);
  return out.sort((a, b) => a - b);
}
