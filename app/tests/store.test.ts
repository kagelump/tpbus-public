import { describe, it, expect } from 'vitest';
import { store, derived, batch, readOnly } from '../src/core/store';

describe('store', () => {
  it('notifies synchronously with the new and previous value, and skips an equal value', () => {
    const s = store(1);
    const seen: [number, number][] = [];
    s.subscribe((v, p) => seen.push([v, p]));
    s.set(2);
    expect(seen).toEqual([[2, 1]]);
    s.set(2);
    s.update(v => v + 1);
    expect(seen).toEqual([
      [2, 1],
      [3, 2],
    ]);
    expect(s.get()).toBe(3);
  });

  it('takes a custom equality', () => {
    const s = store({ n: 1 }, (a, b) => a.n === b.n);
    let calls = 0;
    s.subscribe(() => calls++);
    s.set({ n: 1 });
    expect(calls).toBe(0);
    s.set({ n: 2 });
    expect(calls).toBe(1);
  });

  it('queues a change made inside its own notification: every subscriber sees the changes in order', () => {
    const s = store(0);
    const a: number[] = [],
      b: number[] = [];
    s.subscribe(v => {
      a.push(v);
      if (v === 1) s.set(2);
    });
    s.subscribe(v => b.push(v));
    s.set(1);
    expect(a).toEqual([1, 2]);
    expect(b).toEqual([1, 2]); // not [2, 1]: the second subscriber hears 1 before 2
    expect(s.get()).toBe(2);
  });

  it('stops calling a subscriber unsubscribed earlier in the same round', () => {
    const s = store(0);
    const calls: string[] = [];
    let offB = () => {};
    s.subscribe(() => {
      calls.push('a');
      offB();
    });
    offB = s.subscribe(() => calls.push('b'));
    s.set(1);
    expect(calls).toEqual(['a']);
  });

  it('runs every subscriber when one throws, then rethrows the first error', () => {
    const s = store(0);
    const calls: string[] = [];
    s.subscribe(() => {
      throw new Error('first');
    });
    s.subscribe(() => calls.push('second'));
    expect(() => s.set(1)).toThrow('first');
    expect(calls).toEqual(['second']);
    expect(() => s.set(2)).toThrow('first'); // the store still delivers afterwards
    expect(calls).toEqual(['second', 'second']);
    expect(s.get()).toBe(2);
  });

  it('readOnly hides set', () => {
    const s = store(1);
    const r = readOnly(s);
    expect(Object.keys(r).sort()).toEqual(['get', 'subscribe']);
    s.set(5);
    expect(r.get()).toBe(5);
  });
});

describe('batch', () => {
  it('notifies each changed store once, after fn, in the order they first changed, from the value before the batch', () => {
    const a = store('a0'),
      b = store('b0');
    const log: string[] = [];
    a.subscribe((v, p) => log.push(`a ${p}->${v}`));
    b.subscribe((v, p) => log.push(`b ${p}->${v}`));
    const r = batch(() => {
      b.set('b1');
      a.set('a1');
      b.set('b2');
      expect(log).toEqual([]);
      return 42;
    });
    expect(r).toBe(42);
    expect(log).toEqual(['b b0->b2', 'a a0->a1']);
  });

  it('skips a store that ends the batch where it started, and flushes nested batches at the outermost', () => {
    const a = store(0),
      b = store(0);
    const log: string[] = [];
    a.subscribe(v => log.push(`a${v}`));
    b.subscribe(v => log.push(`b${v}`));
    batch(() => {
      a.set(1);
      batch(() => b.set(1));
      expect(log).toEqual([]);
      a.set(0);
    });
    expect(log).toEqual(['b1']);
  });

  it('flushes even when fn throws', () => {
    const a = store(0);
    const log: number[] = [];
    a.subscribe(v => log.push(v));
    expect(() =>
      batch(() => {
        a.set(1);
        throw new Error('boom');
      }),
    ).toThrow('boom');
    expect(log).toEqual([1]);
  });
});

describe('derived', () => {
  it('recomputes when a source changes, and once for several sources changed in one batch', () => {
    const a = store(1),
      b = store(10);
    let computes = 0;
    const sum = derived([a, b] as const, (x, y) => {
      computes++;
      return x + y;
    });
    expect(sum.get()).toBe(11);
    const seen: number[] = [];
    sum.subscribe(v => seen.push(v));
    a.set(2);
    expect(seen).toEqual([12]);
    batch(() => {
      a.set(3);
      b.set(20);
    });
    expect(seen).toEqual([12, 23]);
    expect(sum.get()).toBe(23);
    expect(computes).toBeGreaterThanOrEqual(3);
  });

  it('does not notify when the computed value is equal', () => {
    const a = store(1);
    const parity = derived([a] as const, x => x % 2);
    const seen: number[] = [];
    parity.subscribe(v => seen.push(v));
    a.set(3);
    expect(seen).toEqual([]);
    a.set(4);
    expect(seen).toEqual([0]);
  });
});

describe('store edge cases', () => {
  it('a subscriber added during a round hears the later values, not the current one', () => {
    const s = store(0);
    const late: number[] = [];
    s.subscribe(v => {
      if (v === 1) {
        s.subscribe(x => late.push(x));
        s.set(2);
      }
    });
    s.set(1);
    expect(late).toEqual([2]);
  });

  it('a batch inside a subscriber holds its changes until it returns', () => {
    const a = store(0),
      b = store(0),
      c = store(0);
    const log: string[] = [];
    b.subscribe(v => log.push(`b${v}`));
    c.subscribe(v => log.push(`c${v}`));
    a.subscribe(() => {
      batch(() => {
        b.set(1);
        c.set(1);
        expect(log).toEqual([]);
      });
      log.push('after');
    });
    a.set(1);
    expect(log).toEqual(['b1', 'c1', 'after']);
  });

  it('during a batch delivery, a store set by a subscriber notifies later in the same delivery, before batch returns', () => {
    const a = store(0),
      b = store(0);
    const log: string[] = [];
    a.subscribe(v => {
      b.set(v * 10);
      log.push(`a${v} done`);
    });
    b.subscribe(v => log.push(`b${v}`));
    batch(() => a.set(1));
    expect(log).toEqual(['a1 done', 'b10']);
  });

  it("rethrows fn's own error over one a subscriber throws while the batch is delivered", () => {
    const a = store(0);
    a.subscribe(() => {
      throw new Error('sub');
    });
    expect(() =>
      batch(() => {
        a.set(1);
        throw new Error('fn');
      }),
    ).toThrow('fn');
    expect(() => batch(() => a.set(2))).toThrow('sub');
  });
});
