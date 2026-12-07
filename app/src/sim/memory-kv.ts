// MemoryKv: a KvStore in memory. Stored values are copies, as IndexedDB's structured clone makes them.
import type { KvStore, SyncKv } from '../ports';

export class MemorySyncKv implements SyncKv {
  readonly data = new Map<string, string>();
  getItem(key: string) {
    return this.data.has(key) ? this.data.get(key)! : null;
  }
  setItem(key: string, value: string) {
    this.data.set(key, String(value));
  }
  removeItem(key: string) {
    this.data.delete(key);
  }
}

export class MemoryKv implements KvStore {
  readonly data = new Map<string, unknown>();
  readonly sync = new MemorySyncKv();
  async get<T>(key: string): Promise<T | undefined> {
    return this.data.has(key) ? (structuredClone(this.data.get(key)) as T) : undefined;
  }
  async put(key: string, value: unknown): Promise<void> {
    this.data.set(key, structuredClone(value));
  }
  async delete(key: string): Promise<void> {
    this.data.delete(key);
  }
}
