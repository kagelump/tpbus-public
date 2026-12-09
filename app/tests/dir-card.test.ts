// @vitest-environment happy-dom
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

describe('junction card', () => {
  const junction = (o: Partial<DirPick['junction']> = {}): DirPick => ({
    ...pick({}),
    focus: null,
    views: [pick({}).views[0]!, { ...pick({}).views[0]!, travel: 1, bearing: 90 }],
    junction: {
      reason: 'model',
      plan: '4',
      cycleS: 120,
      phase: 10,
      stages: [
        { inds: [{ bearing: 0, mask: 0b0011, kind: 'a' }], start: 0, green: 40, end: 50 },
        {
          inds: [
            { bearing: 90, mask: 0b0100, kind: 'c' },
            { bearing: 90, mask: 1, kind: 'fa' },
          ],
          start: 50,
          green: 90,
          end: 120,
        },
      ],
      current: 1,
      progress: 0.25,
      ...o,
    },
  });

  it('draws one stage diagram per stage, marks the current one, and shows the progress of that stage', () => {
    const h = renderDirCardHtml(junction(), 'en');
    expect(h).toContain('Junction signals (predicted)');
    expect(h.match(/<figure class="mc-stage/g)).toHaveLength(2);
    expect(h.match(/mc-cur/g)).toHaveLength(1);
    expect(h).toMatch(/<figure class="mc-stage mc-cur">.*<figcaption>2<\/figcaption>/);
    expect(h).toContain('data-cycle="120" data-s0="50" data-s1="120"');
    expect(h).toContain('marker id="mc-ah-1d9a63"');
    expect(h).toContain('stroke-dasharray="3 2"'); // circular green: turns yield
    expect(h).toContain('stroke-dasharray="1.5 1.5"'); // flashing
  });

  it('lists each approach with its movements, or says why there is no diagram', () => {
    const h = renderDirCardHtml(junction(), 'en');
    expect(h).toContain('Heading');
    expect(h).toContain('mc-dot mc-green');
    const none = junction();
    none.views[1]!.reason = 'approach-not-in-diagram';
    expect(renderDirCardHtml(none, 'en')).toContain('<small>This approach is not in the phase diagram.</small>');
  });

  it('a junction without a model shows only the reason', () => {
    const h = renderDirCardHtml(junction({ reason: 'no-plan' }), 'en');
    expect(h).not.toContain('mc-stage');
    expect(h).toContain('No timing plan is in force now.');
  });

  it('shows the plan in force and the next plan change in Taipei time', () => {
    const p = junction();
    p.junction.nextPlanAtMs = Date.UTC(2026, 0, 1, 1, 5); // 09:05 in Taipei (UTC+8)
    p.views[0]!.plan = '4';
    p.views[0]!.cycleS = 120;
    const h = renderDirCardHtml(p, 'en');
    expect(h).toContain('#4 · cycle 120 s');
    expect(h).toContain('Next plan change');
    expect(h).toContain('09:05');
    expect(renderDirCardHtml(p, 'zh-Hant')).toContain('下次換時制');
  });

  it('an approach card (focus set) has no next-plan row and shows its confidence', () => {
    const p = pick({});
    p.junction.nextPlanAtMs = Date.UTC(2026, 0, 1, 1, 5);
    const h = renderDirCardHtml(p, 'en');
    expect(h).not.toContain('Next plan change');
    expect(h).toContain('Confidence');
  });
});

describe('direction card ticking cycle parts', () => {
  const html = (inner: string) => {
    document.body.innerHTML = `<div id="c">${inner}</div>`;
    return document.getElementById('c')!;
  };
  it('moves the cycle marker to the phase of the cycle', () => {
    const el = html('<div class="mc-bar" data-cycle-start="0" data-cycle="100"><b class="mc-mark"></b></div>');
    tickDirCard(el, 'en', 25_000);
    expect((el.querySelector('.mc-mark') as HTMLElement).style.left).toBe('25.00%');
    tickDirCard(el, 'en', 125_000); // wraps
    expect((el.querySelector('.mc-mark') as HTMLElement).style.left).toBe('25.00%');
    tickDirCard(el, 'en', -25_000); // before the cycle start still lands in 0..100%
    expect((el.querySelector('.mc-mark') as HTMLElement).style.left).toBe('75.00%');
  });
  it('fills the current stage progress between its start and end, clamped', () => {
    const el = html('<div data-cycle-start="0" data-cycle="100" data-s0="20" data-s1="60"><i></i></div>');
    const w = (ms: number) => {
      tickDirCard(el, 'en', ms);
      return (el.querySelector('i') as HTMLElement).style.width;
    };
    expect(w(40_000)).toBe('50.0%');
    expect(w(10_000)).toBe('0.0%');
    expect(w(90_000)).toBe('100.0%');
  });
  it('writes ~ before a countdown that ends at an uncertain edge, in either language', () => {
    const el = html('<span data-next-at="5000" data-edge="1"></span>');
    tickDirCard(el, 'en', 0);
    expect(el.textContent).toBe('~5 s');
    tickDirCard(el, 'zh-Hant', 0);
    expect(el.textContent).toBe('~5 秒');
  });
});
