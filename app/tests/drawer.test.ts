import { describe, expect, it } from 'vitest';
import { drawerHeight, drawerProgress, drawerTarget, handleExtraPx } from '../src/core/drawer';

const sizes = { peek: 150, main: 480, full: 800 };
describe('three-state drawer', () => {
  it('maps each position to its height and back, including bounds', () => {
    expect([-1, 0, 1].map(p => drawerHeight(p, sizes))).toEqual([800, 480, 150]);
    for (const p of [-1, -0.7, -0.1, 0, 0.4, 1]) expect(drawerProgress(drawerHeight(p, sizes), sizes)).toBeCloseTo(p);
    expect(drawerProgress(1000, sizes)).toBe(-1);
    expect(drawerProgress(0, sizes)).toBe(1);
  });
  it('snaps to the nearest state or follows a flick', () => {
    expect([-0.8, -0.2, 0.2, 0.8].map(p => drawerTarget(p, 0))).toEqual([-1, 0, 0, 1]);
    expect(drawerTarget(-0.1, -600)).toBe(-1);
    expect(drawerTarget(-0.1, 600)).toBe(0);
    expect(drawerTarget(0.1, -600)).toBe(0);
    expect(drawerTarget(0.1, 600)).toBe(1);
  });
});

describe('handle extra height under the top safe area', () => {
  const safe = 44,
    vh = 780;
  it('is zero until the sheet top reaches the safe area, then grows with it up to the full inset', () => {
    expect(handleExtraPx(safe, vh, 480)).toBe(0); // main
    expect(handleExtraPx(safe, vh, vh - safe)).toBe(0); // top edge exactly at the safe area
    expect(handleExtraPx(safe, vh, vh - 30)).toBe(14); // 14px into it
    expect(handleExtraPx(safe, vh, vh)).toBe(safe); // full height
    expect(handleExtraPx(safe, vh, vh + 20)).toBe(safe); // never more than the inset
  });
  it('is continuous (no jump) across the old p=-0.8 class step and has no inset on devices without one', () => {
    const h = (p: number) => drawerHeight(p, { peek: 150, main: 468, full: vh });
    let prev = handleExtraPx(safe, vh, h(-0.7));
    for (let p = -0.7; p >= -1; p -= 0.01) {
      const e = handleExtraPx(safe, vh, h(p));
      expect(Math.abs(e - prev)).toBeLessThan(4);
      prev = e;
    }
    expect(handleExtraPx(0, vh, vh)).toBe(0);
  });
});
