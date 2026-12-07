import { describe, expect, it } from 'vitest';
import { LoadMeter, busyLevel, fpsLevel, SAMPLE_MS } from '../src/core/loadmeter';

const frames = (m: LoadMeter, n: number) => {
  for (let i = 0; i < n; i++) m.frame();
};

describe('load meter', () => {
  it('reports once per full window, then starts again', () => {
    const m = new LoadMeter(0);
    frames(m, 60);
    m.work(120);
    expect(m.sample(SAMPLE_MS - 1)).toBeNull();
    expect(m.sample(SAMPLE_MS)).toEqual({ fps: 60, busy: 12 });
    expect(m.sample(2 * SAMPLE_MS)).toEqual({ fps: 0, busy: 0 });
  });
  it('does not count a blocked heartbeat and the drawing behind it twice', () => {
    const m = new LoadMeter(0);
    m.work(300);
    m.stall(450);
    expect(m.sample(SAMPLE_MS)?.busy).toBe(45);
  });
  it('caps busy at 100 and drops a window that spans a suspension', () => {
    const m = new LoadMeter(0);
    m.work(1500);
    expect(m.sample(SAMPLE_MS)?.busy).toBe(100);
    frames(m, 5);
    expect(m.sample(SAMPLE_MS + 60_000)).toBeNull();
    frames(m, 30);
    expect(m.sample(2 * SAMPLE_MS + 60_000)?.fps).toBe(30);
  });
  it('grades both numbers into three levels', () => {
    expect([60, 50, 49, 30, 29].map(fpsLevel)).toEqual(['ok', 'ok', 'warn', 'warn', 'high']);
    expect([0, 34, 35, 69, 70].map(busyLevel)).toEqual(['ok', 'ok', 'warn', 'warn', 'high']);
  });
});
