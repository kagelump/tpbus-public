// A column of strings stored as one joined string plus offsets: far less memory than a string per row for hundreds of thousands of
// rows, and the whole column can be scanned with indexOf (rowAt maps a hit back to its row).

/** Strings joined with '\n' after each; value i is `text.slice(start[i], start[i + 1] - 1)`. */
export interface TextColumn {
  text: string;
  start: Uint32Array;
}

export function textAt(c: TextColumn, i: number): string {
  return c.text.slice(c.start[i]!, c.start[i + 1]! - 1);
}

/** The row whose value covers a position in `text` (e.g. an indexOf hit). */
export function rowAt(c: TextColumn, offset: number): number {
  let lo = 0;
  let hi = c.start.length - 2;
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1;
    if (c.start[mid]! <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

export function joinColumn(values: readonly string[]): TextColumn {
  const start = new Uint32Array(values.length + 1);
  for (let i = 0; i < values.length; i++) {
    const v = values[i]!;
    if (v.includes('\n')) throw new Error('places: a value holds a newline');
    start[i + 1] = start[i]! + v.length + 1;
  }
  return { text: values.length ? values.join('\n') + '\n' : '', start };
}
