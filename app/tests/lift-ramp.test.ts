import { describe, expect, it } from 'vitest';
import { LIFT_RAMP_RECHECK_MS, LIFT_RAMP_RETRY_MS, LiftRampBook } from '../src/services/lift-ramp';
import type { City } from '../src/ports';

const settle = () => new Promise(r => setTimeout(r, 0));
function setup(answers: Partial<Record<City, (ReadonlySet<string> | null | Error)[]>>) {
  let now = 0,
    changes = 0;
  const asked: City[] = [];
  const book = new LiftRampBook({
    cities: ['tpe', 'ntpc'],
    load: async city => {
      const a = answers[city]?.[asked.filter(c => c === city).length] ?? null;
      asked.push(city);
      if (a instanceof Error) throw a;
      return a;
    },
    clock: { now: () => now },
    onChange: () => void changes++,
  });
  return { book, asked, advance: (ms: number) => void (now += ms), changes: () => changes };
}

describe('LiftRampBook', () => {
  it('loads a city on the first ask about one of its buses, joins by plate within that city, and says when it arrives', async () => {
    const s = setup({ tpe: [new Set(['118-U7'])], ntpc: [new Set(['EAA-176'])] });
    expect(s.book.has('tpe:118-U7')).toBe(false); // loading
    await settle();
    expect(s.changes()).toBe(1);
    expect(s.book.has('tpe:118-U7')).toBe(true);
    expect(s.book.has('tpe:EAA-176')).toBe(false); // another city's plate
    expect(s.asked).toEqual(['tpe']);
    s.book.has('ntpc:EAA-176');
    await settle();
    expect(s.book.has('ntpc:EAA-176')).toBe(true);
    expect(s.asked).toEqual(['tpe', 'ntpc']);
  });

  it('asks a city with no list again after the retry period, and one with a list after the recheck period', async () => {
    const s = setup({ tpe: [null, new Set(['A']), new Error('offline')] });
    s.book.has('tpe:A');
    await settle();
    expect(s.changes()).toBe(0); // nothing came
    s.advance(LIFT_RAMP_RETRY_MS - 1);
    s.book.has('tpe:A');
    expect(s.asked.length).toBe(1);
    s.advance(1);
    s.book.has('tpe:A');
    await settle();
    expect(s.book.has('tpe:A')).toBe(true);
    s.advance(LIFT_RAMP_RECHECK_MS - 1);
    s.book.has('tpe:A');
    expect(s.asked.length).toBe(2);
    s.advance(1);
    expect(s.book.has('tpe:A')).toBe(true); // the old list answers while the refresh runs
    await settle();
    expect(s.asked.length).toBe(3);
    expect(s.book.has('tpe:A')).toBe(true); // the failed refresh kept the list
    expect(s.changes()).toBe(1); // only the first list redrew
  });

  it('redraws after a refresh only when the list changed', async () => {
    const s = setup({ tpe: [new Set(['A']), new Set(['A']), new Set(['A', 'B'])] });
    s.book.has('tpe:A');
    await settle();
    s.advance(LIFT_RAMP_RECHECK_MS);
    s.book.has('tpe:A');
    await settle();
    expect(s.changes()).toBe(1);
    s.advance(LIFT_RAMP_RECHECK_MS);
    s.book.has('tpe:A');
    await settle();
    expect(s.changes()).toBe(2);
    expect(s.book.has('tpe:B')).toBe(true);
  });

  it('never asks while a load is in flight, and ignores a source it has no registry for', async () => {
    const s = setup({ tpe: [new Set(['A'])] });
    s.book.has('tpe:A');
    s.advance(LIFT_RAMP_RETRY_MS);
    s.book.has('tpe:A');
    expect(s.asked).toEqual(['tpe']);
    expect(s.book.has('kl:A' as never)).toBe(false);
    expect(s.asked).toEqual(['tpe']);
  });
});
