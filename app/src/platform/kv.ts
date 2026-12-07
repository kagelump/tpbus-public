// Live KvStore: the app's existing IndexedDB key/value store (data/cache.ts) and localStorage. Both fail soft (private mode, quota):
// a read is absent and a write is dropped, as today.
import type { KvStore, SyncKv } from '../ports';
import { cacheDelete, cacheGet, cachePut } from '../data/cache';

const local = (): Storage | null => {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null; // a sandboxed frame can throw on the property itself
  }
};

export const liveSyncKv: SyncKv = {
  getItem(key) {
    try {
      return local()?.getItem(key) ?? null;
    } catch {
      return null;
    }
  },
  setItem(key, value) {
    try {
      local()?.setItem(key, value);
    } catch {
      /* quota or private mode */
    }
  },
  removeItem(key) {
    try {
      local()?.removeItem(key);
    } catch {
      /* private mode */
    }
  },
};

export const liveKv: KvStore = { get: cacheGet, put: cachePut, delete: cacheDelete, sync: liveSyncKv };
