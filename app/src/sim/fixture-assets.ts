// FixtureAssets: Assets from a table or a reader (a test reads public/ from disk with node:fs and passes the reader in, so this module
// itself stays free of Node imports and can run in a dev build).
import type { Assets } from '../ports';

export class FixtureAssets implements Assets {
  /** Every path asked for, in order. */
  readonly requests: string[] = [];
  constructor(private source: Record<string, unknown> | ((path: string) => Promise<unknown> | unknown)) {}
  async json<T>(path: string, o: { signal?: AbortSignal } = {}): Promise<T | null> {
    this.requests.push(path);
    if (o.signal?.aborted) return null;
    try {
      const v = typeof this.source === 'function' ? await this.source(path) : Object.hasOwn(this.source, path) ? this.source[path] : null;
      return v === null || v === undefined ? null : (JSON.parse(JSON.stringify(v)) as T);
    } catch {
      return null;
    }
  }
}
