// The store primitive (architecture: docs/architecture/app-shell.md#the-store-primitive): a value with one writer and visible
// subscribers. The owning module keeps the `Store` and hands out only `ReadStore`. Values are treated as immutable, so a change is a new
// value and subscribers may compare by identity.
//
// Semantics, which the tests pin down:
// - Notification is synchronous: outside a batch, `set` returns after every subscriber has run. Inside a batch, and while a batch is
//   being delivered, a `set` is held: a subscriber that sets another store during delivery returns before that store's subscribers run
//   (they run later in the same delivery, before `batch` returns).
// - A store does not notify from inside its own notification: a `set` made by one of its subscribers is queued and delivered after the
//   current round, so every subscriber sees the changes in order.
// - `batch(fn)` holds notifications until `fn` returns; each store that changed then notifies once (its final value against its value
//   before the batch), in the order the stores first changed. A store that ends where it started does not notify.
// - A subscriber that unsubscribes another during a round stops it being called; one that throws does not stop the others, and the
//   first error is rethrown once the round is over.
// No timers and no globals: it runs the same in Node, the browser and a worker.

export type Unsubscribe = () => void;
export interface ReadStore<T> {
  get(): T;
  /** Called after each change with the new and the previous value. */
  subscribe(fn: (value: T, prev: T) => void): Unsubscribe;
}
export interface Store<T> extends ReadStore<T> {
  set(value: T): void;
  update(fn: (value: T) => T): void;
}

let depth = 0;
const held = new Map<object, () => void>(); // insertion order: the order the stores first changed in the batch

/** Run `fn` with every store's notification held until it returns (nested batches flush at the outermost). */
export function batch<R>(fn: () => R): R {
  depth++;
  let result: R;
  try {
    result = fn();
  } catch (e) {
    // fn's own error wins over one a subscriber throws while the held changes are delivered.
    if (--depth === 0)
      try {
        flushHeld();
      } catch {
        /* reported below as fn's error */
      }
    throw e;
  }
  if (--depth === 0) flushHeld();
  return result;
}

function flushHeld() {
  // Flushing counts as a batch too, so a derived store fed by two changed sources recomputes and notifies once.
  depth++;
  let failure: { e: unknown } | null = null;
  try {
    while (held.size) {
      const round = [...held.values()];
      held.clear();
      for (const flush of round) {
        try {
          flush();
        } catch (e) {
          failure ??= { e };
        }
      }
    }
  } finally {
    depth--;
  }
  if (failure) throw failure.e;
}

export function store<T>(initial: T, equals: (a: T, b: T) => boolean = Object.is): Store<T> {
  let value = initial;
  const subs = new Set<(value: T, prev: T) => void>();
  const queue: [T, T][] = [];
  let notifying = false;
  let beforeBatch: { v: T } | null = null;
  const key = {};

  const deliver = (v: T, prev: T) => {
    queue.push([v, prev]);
    if (notifying) return;
    notifying = true;
    let failure: { e: unknown } | null = null;
    try {
      while (queue.length) {
        const [a, b] = queue.shift()!;
        for (const fn of [...subs]) {
          if (!subs.has(fn)) continue; // unsubscribed earlier in this round
          try {
            fn(a, b);
          } catch (e) {
            failure ??= { e };
          }
        }
      }
    } finally {
      notifying = false;
      queue.length = 0;
    }
    if (failure) throw failure.e;
  };

  const self: Store<T> = {
    get: () => value,
    subscribe(fn) {
      subs.add(fn);
      return () => void subs.delete(fn);
    },
    set(next) {
      if (equals(next, value)) return;
      const prev = value;
      value = next;
      if (depth > 0) {
        if (!beforeBatch) {
          beforeBatch = { v: prev };
          held.set(key, () => {
            const start = beforeBatch!.v;
            beforeBatch = null;
            if (!equals(value, start)) deliver(value, start);
          });
        }
        return;
      }
      deliver(value, prev);
    },
    update(fn) {
      self.set(fn(value));
    },
  };
  return self;
}

type Values<S extends readonly ReadStore<unknown>[]> = { [K in keyof S]: S[K] extends ReadStore<infer V> ? V : never };

/**
 * A read-only store computed from others, recomputed whenever a source changes (once per batch). It subscribes to its sources for as
 * long as they live, so make it beside them, not per screen.
 */
export function derived<S extends readonly ReadStore<unknown>[], R>(
  sources: S,
  fn: (...values: Values<S>) => R,
  equals?: (a: R, b: R) => boolean,
): ReadStore<R> {
  const compute = () => fn(...(sources.map(s => s.get()) as Values<S>));
  const out = store(compute(), equals);
  for (const s of sources) s.subscribe(() => out.set(compute()));
  return { get: out.get, subscribe: out.subscribe };
}

/** A read-only view of a store, for the owner to hand out. */
export const readOnly = <T>(s: ReadStore<T>): ReadStore<T> => ({ get: s.get, subscribe: s.subscribe });
