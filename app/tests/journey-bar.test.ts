import { describe, expect, it } from 'vitest';
import type { JourneyView } from '../src/core/journey';
import { bellIcon, journeyBarMarkup, journeyLineSvg } from '../src/ui/journey-bar';

const view = (extra: Partial<JourneyView> = {}): JourneyView => ({
  sessionId: 'ride-1',
  route: '299',
  destination: 'Zhongxiao <Elementary>',
  phase: 'progress',
  headline: '2 stops',
  big: true,
  eta: '~2 min',
  nextStop: 'Huashan',
  line: { passed: true, ahead: 2, hidden: 0, bus: 0.5 },
  label: 'Zhongxiao Elementary. 2 stops left. About 2 min. Next stop: Huashan.',
  active: true,
  ...extra,
});

describe('journeyBarMarkup', () => {
  it('shows the bell, the stop, the stops left large, the line, the minutes small and End while tracking; the next stop only spoken', () => {
    const html = journeyBarMarkup(view(), 'en');
    expect(html).toContain(
      `<span class="jb-top" aria-hidden="true"><span class="jb-bell">${bellIcon(true)}</span><span class="jb-dest">Zhongxiao &lt;Elementary&gt;</span>`,
    );
    expect(html).toContain('<span class="jb-head big">2 stops</span>');
    expect(html).toContain('<span class="jb-row jb-meta" aria-hidden="true"><span class="jb-eta">~2 min</span></span>');
    expect(html).not.toContain('jb-next');
    expect(html).not.toContain('jb-plate');
    expect(html).not.toContain('jb-route');
    expect(html).toContain('<span class="sr-only">Zhongxiao Elementary. 2 stops left. About 2 min. Next stop: Huashan.</span>');
    expect(html).toContain('data-journey="end"');
    expect(html).toContain('>End</button>');
    expect(html).not.toContain('data-journey="dismiss"');
    expect(journeyBarMarkup(view(), 'zh-Hant')).toContain('>結束</button>');
  });

  it('shows the matched bus plate before the minutes, and keeps the small row empty with neither so the bar keeps its height', () => {
    expect(journeyBarMarkup(view({ vehicle: 'EAL-2092' }), 'en')).toContain(
      '<span class="jb-row jb-meta" aria-hidden="true"><span class="jb-plate">EAL-2092</span><span class="jb-eta">~2 min</span></span>',
    );
    expect(journeyBarMarkup(view({ vehicle: '<b>', eta: undefined }), 'en')).toContain('<span class="jb-plate">&lt;b&gt;</span></span>');
    expect(journeyBarMarkup(view({ eta: undefined }), 'en')).toContain('<span class="jb-row jb-meta" aria-hidden="true"></span>');
  });

  it('offers dismiss instead of End for a final state, with the alert in words under the stop and the ring doubled', () => {
    const html = journeyBarMarkup(
      view({
        active: false,
        big: false,
        phase: 'alerted',
        headline: 'Get off next',
        nextStop: undefined,
        line: { passed: true, ahead: 1, hidden: 0, bus: 0, alert: true },
      }),
      'en',
    );
    expect(html).toContain('data-journey="dismiss"');
    expect(html).toContain('aria-label="Dismiss"');
    expect(html).not.toContain('data-journey="end"');
    expect(html).toContain('<span class="jb-row" aria-hidden="true"><span class="jb-head jb-state jb-alert">Get off next</span></span>');
    expect(html).toContain('jb-bell');
    expect(html).not.toContain('jb-route'); // the bus on the line carries it
    expect(html).toContain('jl-pulse');
  });

  it('puts a waiting state in words under the stop name, after the route number, with no line beside it', () => {
    const html = journeyBarMarkup(
      view({
        phase: 'finding',
        big: false,
        headline: 'Finding your position',
        nextStop: undefined,
        line: { passed: false, ahead: 1, hidden: 0 },
      }),
      'en',
    );
    expect(html).toContain(
      `<span class="jb-top" aria-hidden="true"><span class="jb-bell">${bellIcon(true)}</span><span class="jb-dest">Zhongxiao &lt;Elementary&gt;</span></span>`,
    );
    expect(html).toContain(
      '<span class="jb-row" aria-hidden="true"><span class="jb-route">299</span><span class="jb-head jb-state">Finding your position</span></span>',
    );
    expect(html).not.toContain('jb-meta');
    expect(html).not.toContain('class="jl"'); // no stop line
    expect(html).toContain('data-journey="end"');
  });
});

describe('the line on when the alert comes', () => {
  it('sits last in the bar, and is spoken with it', () => {
    const html = journeyBarMarkup(view(), 'en', 'We’ll alert you <soon>');
    expect(html).toContain('<span class="jb-how" aria-hidden="true">We’ll alert you &lt;soon&gt;</span></button>');
    expect(html).toContain('Next stop: Huashan. We’ll alert you &lt;soon&gt;</span>');
    expect(journeyBarMarkup(view(), 'en')).not.toContain('jb-how');
    expect(journeyBarMarkup(view({ eta: undefined }), 'en', 'Soon')).not.toContain('jb-meta'); // no empty row above it
  });
});

describe('journeyLineSvg', () => {
  it('fits a long route name in the bus badge: wider for Chinese, then smaller letters', () => {
    const badge = (route: string) => {
      const svg = journeyLineSvg({ passed: true, ahead: 2, hidden: 0, bus: 0.5 }, route);
      const size = Number(/font-size:([\d.]+)px/.exec(svg)?.[1] ?? 12);
      const name = />([^<]*)<\/text>/.exec(svg)![1]!;
      const text = [...name].reduce((w, c) => w + (c > '\u2e7f' ? 1 : /\d/.test(c) ? 0.62 : 0.53) * size, 0);
      return { name, width: Number(/<rect [^>]*width="([\d.]+)"/.exec(svg)![1]), text, size };
    };
    const long = '羅斯福路幹線經捷運新店站延駛安坑輕軌十四張站';
    for (const route of ['299', '羅斯福路幹線', '忠孝新幹線', 'Roosevelt Rd. Metro Bus', long]) {
      const b = badge(route);
      expect(b.text, route).toBeLessThan(b.width);
      expect(b.width).toBeLessThanOrEqual(170);
      expect(b.size).toBeGreaterThanOrEqual(9);
    }
    for (const route of ['299', '羅斯福路幹線', 'Roosevelt Rd. Metro Bus']) expect(badge(route)).toMatchObject({ name: route, size: 12 });
    expect(badge(long).name).toMatch(/^羅斯福路幹線.*…$/);
  });

  it('draws the passed stop, the bus with the route number between it and the next stop, and the get-off ring', () => {
    const svg = journeyLineSvg({ passed: true, ahead: 2, hidden: 0, bus: 0.5 }, '299');
    expect(svg).toContain('aria-hidden="true"');
    expect(svg).toContain('<text');
    expect(svg).toContain('>299</text>');
    expect(svg.match(/class="jl-dest"/g)).toHaveLength(1);
    expect(svg).not.toContain('jl-pulse');
    expect(svg).not.toContain('stroke-dasharray');
  });

  it('dots the stretch of stops left out on a long ride', () => {
    expect(journeyLineSvg({ passed: true, ahead: 3, hidden: 6, bus: 0 }, '299')).toContain('stroke-dasharray');
  });

  it('pulses the get-off ring after the alert, draws no bus when none is known, and nothing without a line', () => {
    expect(journeyLineSvg({ passed: true, ahead: 1, hidden: 0, bus: 0, alert: true }, '299')).toContain('jl-pulse');
    const waiting = journeyLineSvg({ passed: false, ahead: 1, hidden: 0 }, '299');
    expect(waiting).not.toContain('jl-bus');
    expect(waiting).toContain('jl-dest');
    expect(journeyLineSvg({ passed: false, ahead: 0, hidden: 0 }, '299')).toBe('');
  });

  it('escapes the route name', () => {
    expect(journeyLineSvg({ passed: false, ahead: 1, hidden: 0, bus: 0 }, '<b>')).toContain('&lt;b&gt;');
  });
});

describe('bellIcon', () => {
  it('is an outline when off and filled when on', () => {
    expect(bellIcon(false)).toContain('fill="none"');
    expect(bellIcon(true)).toContain('fill="currentColor" stroke');
  });
});
