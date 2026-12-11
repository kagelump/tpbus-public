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
  const b = new ColumnBuilder();
  for (const v of values) b.push(v);
  return b.finish();
}

/**
 * Builds a TextColumn one value at a time without holding a string per row: values are joined into chunks as they come, so building
 * a column of hundreds of thousands of rows needs little more than the column itself.
 */
export class ColumnBuilder {
  private parts: string[] = [];
  private chunks: string[] = [];
  private start = new Uint32Array(1024);
  private rows = 0;
  private length = 0;

  push(v: string): void {
    if (v.includes('\n')) throw new Error('places: a value holds a newline');
    this.parts.push(v);
    this.length += v.length + 1;
    if (++this.rows + 1 > this.start.length) {
      const grown = new Uint32Array(this.start.length * 2);
      grown.set(this.start);
      this.start = grown;
    }
    this.start[this.rows] = this.length;
    if (this.parts.length >= 4096) this.flush();
  }

  private flush(): void {
    if (this.parts.length) this.chunks.push(this.parts.join('\n') + '\n');
    this.parts = [];
  }

  finish(): TextColumn {
    this.flush();
    const text = this.chunks.join('');
    this.chunks = [];
    return { text, start: this.start.slice(0, this.rows + 1) };
  }
}
