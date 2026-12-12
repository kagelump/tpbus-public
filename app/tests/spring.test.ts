import { describe, expect, it } from 'vitest';
import { EXIT_SPRING, SHEET_SPRING, SPRING_CAP_MS, settleEase, springRun } from '../src/core/spring';

describe('springRun', () => {
  it('settles from rest in about 380 ms (sheet) and 260 ms (exit), never passing the target', () => {
    const sheet = springRun(0, 300, 0, SHEET_SPRING);
    expect(sheet.ms).toBeGreaterThan(340);
    expect(sheet.ms).toBeLessThan(420);
    const exit = springRun(0, 300, 0, EXIT_SPRING);
    expect(exit.ms).toBeGreaterThan(230);
    expect(exit.ms).toBeLessThan(300);
    for (let t = 0; t <= sheet.ms; t += 8) expect(sheet.at(t).x).toBeLessThanOrEqual(300);
    expect(sheet.at(sheet.ms)).toEqual({ x: 300, done: true });
  });
  it('has the settle curve’s shape from rest, so a camera eased on settleEase over the same time arrives with it', () => {
    const run = springRun(0, 100, 0, SHEET_SPRING);
    for (const u of [0.1, 0.25, 0.5, 0.75]) expect(run.at(u * run.ms).x).toBeCloseTo(100 * settleEase(u), -0.5);
  });
  it('carries a fling over: toward the target it arrives sooner, and clamped it stops there instead of passing it', () => {
    const rest = springRun(0, 100, 0, SHEET_SPRING);
    const flung = springRun(0, 100, 3000, SHEET_SPRING);
    expect(flung.at(60).x).toBeGreaterThan(rest.at(60).x);
    let over = 0;
    for (let t = 0; t < flung.ms; t += 4) over = Math.max(over, flung.at(t).x - 100);
    expect(over).toBeGreaterThan(0); // unclamped, a hard fling may carry past a middle detent and back
    const clamped = springRun(0, 100, 3000, SHEET_SPRING, true);
    for (let t = 0; t <= clamped.ms; t += 4) expect(clamped.at(t).x).toBeLessThanOrEqual(100);
    expect(clamped.ms).toBeLessThan(flung.ms);
  });
  it('a fling away from the target turns back, and every run ends by the cap', () => {
    const run = springRun(0, 300, -4000, SHEET_SPRING);
    expect(run.at(30).x).toBeLessThan(0);
    expect(run.ms).toBeLessThanOrEqual(SPRING_CAP_MS);
    expect(springRun(5, 5, 0, SHEET_SPRING).ms).toBe(0);
  });
});
