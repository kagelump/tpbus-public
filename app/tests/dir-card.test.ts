import { describe, expect, it } from 'vitest';
import { renderDirCardHtml, tickDirCard } from '../src/ui/dir-card';
import type { ApproachView, MoveView } from '../src/core/signals/heads';
import type { DirPick } from '../src/backends/gl-js/signal-layer';

const T = 1_000_000;
const pick = (mv: Partial<MoveView>): DirPick => {
  const v: ApproachView = {
    travel: 0,
    bearing: 0,
    tier: 'v',
    reason: 'model',
    moves: { S: { state: 'green', kind: 'a', edge: true, untilMs: T + 2_000, flipMs: T + 30_000, flipEdge: false, ...mv } },
    segs: {},
    arrowLamps: ['S'],
  };
  return {
    id: 'd:X',
    name: 'X',
    focus: 0,
    views: [v],
    junction: { reason: 'model', stages: [], current: -1, progress: 0 },
    atMs: T,
    route: null,
  };
};
const nextAt = (h: string) => /data-next-at="(\d+)"( data-edge="1")?/.exec(h);

describe('direction card countdown', () => {
  it('counts green to the end of green, not to the arrow becoming a circular green, as the ride badge does', () => {
    const m = nextAt(renderDirCardHtml(pick({}), 'en'))!;
    expect(Number(m[1])).toBe(T + 30_000);
    expect(m[2]).toBeUndefined(); // the edge is the kind change's, not the flip's
    expect(nextAt(renderDirCardHtml(pick({ flipEdge: true }), 'en'))![2]).toBeDefined();
  });
  it('counts amber to its own end', () => {
    expect(Number(nextAt(renderDirCardHtml(pick({ state: 'amber', kind: '' }), 'en'))![1])).toBe(T + 2_000);
  });
  it('ticks whole seconds rounded up, never 0', () => {
    const b = { dataset: { nextAt: String(T + 4_200) } as Record<string, string>, textContent: '' };
    const el = { querySelectorAll: (q: string) => (q === '[data-next-at]' ? [b] : []) } as unknown as HTMLElement;
    tickDirCard(el, 'en', T);
    expect(b.textContent).toBe('5 s');
    tickDirCard(el, 'en', T + 4_900);
    expect(b.textContent).toBe('1 s');
  });
});
