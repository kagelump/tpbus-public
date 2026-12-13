import { describe, it, expect } from 'vitest';
import { renderSignalCardHtml, renderChooserHtml, axisName, cardSignature, MapCard } from '../src/ui/map-card';
import type { PickedLight } from '../src/backends/gl-js/signal-layer';
import type { LightDetail } from '../src/core/signals/detail';
import { appCss } from './css';

const det = (o: Partial<LightDetail> = {}): LightDetail => ({
  state: 'green',
  tier: 'high',
  axis: 0,
  nextChangeS: 12,
  source: 'official',
  planId: '4',
  cycleS: 200,
  edgeUncertaintyS: 5,
  agreement: 0.96,
  coverage: 0.61,
  crossings: 168,
  ...o,
});
const head = (o: Partial<PickedLight> = {}): PickedLight => ({
  id: 'x',
  kind: 'a',
  ax: 0,
  heading: 180,
  lon: 121.5,
  lat: 25,
  details: [det()],
  ...o,
});

describe('map card', () => {
  it('a head card has a title with the heading, the state, the countdown and a labelled 44px-class close button', () => {
    const h = renderSignalCardHtml(head(), 'en');
    expect(h).toContain('Signal heading south');
    expect(h).toContain('mc-green');
    expect(h).toContain('Green');
    expect(h).toContain('data-next-at');
    expect(h).toContain('class="mc-close"');
    expect(h).toContain('aria-label="Close"');
    expect(renderSignalCardHtml(head(), 'zh-Hant')).toContain('往南的號誌（預測）');
  });
  it('a junction pin of a verified intersection lists both movement groups', () => {
    const h = renderSignalCardHtml(head({ kind: 'j', heading: 90, details: [det(), det({ axis: 1, state: 'red' })] }), 'en');
    expect(h).toContain('East–west');
    expect(h).toContain('North–south');
    expect(h).toContain('mc-red');
    expect(h).toContain('Junction signals');
  });
  it('a site (published plan only) shows no colour chip, no countdown, and explains why', () => {
    const h = renderSignalCardHtml(
      head({
        kind: 'p',
        details: [det({ state: 'unknown', tier: 'plan', source: 'none', nextChangeS: null, agreement: undefined })],
        devices: ['S1'],
        name: '甲路 × 乙路',
      }),
      'en',
    );
    expect(h).not.toContain('mc-green');
    expect(h).not.toContain('mc-red');
    expect(h).not.toContain('mc-chip');
    expect(h).not.toContain('data-next-at');
    expect(h).toContain('bus GPS has not verified');
    expect(h).toContain('at 甲路 × 乙路');
    expect(h).toContain('published plan only');
  });
  it('a junction with one verified and one plan axis words each axis separately; a no-data pin does not claim a published plan', () => {
    const h = renderSignalCardHtml(
      head({ kind: 'j', heading: 90, details: [det({ tier: 'plan', state: 'unknown' }), det({ axis: 1, tier: 'mid', state: 'red' })] }),
      'en',
    );
    expect(h).toContain('Confidence · East–west');
    expect(h).toContain('None: published plan only');
    expect(h).toContain('Medium: verified');
    expect(h).toContain('mc-red');
    const n = renderSignalCardHtml(
      head({
        kind: 'p',
        details: [det({ tier: null, state: 'unknown', source: 'none' }), det({ tier: null, state: 'unknown', source: 'none' })],
      }),
      'en',
    );
    expect(n).toContain('Signal (no data)');
    expect(n).toContain('No published timing plan could be matched');
    expect(n).not.toContain('Taipei publishes');
    expect(n).not.toContain('mc-chip');
  });
  it('the countdown follows whichever axis is lit, even when axis A is plan-only or the lit axis is momentarily unknown', () => {
    const j = (a: Partial<LightDetail>, b: Partial<LightDetail>) =>
      renderSignalCardHtml(
        head({
          kind: 'j',
          heading: 90,
          details: [det({ tier: 'plan', state: 'unknown', nextChangeS: 7, ...a }), det({ axis: 1, nextChangeS: 7, ...b })],
        }),
        'en',
      );
    expect(j({}, { state: 'green' })).toContain('data-next-at'); // (plan, green)
    expect(j({}, { state: 'unknown' })).toContain('data-next-at'); // (plan, unknown-but-verified): re-evaluates when it can turn colour
    expect(j({ tier: 'high', state: 'red' }, { state: 'green' })).toContain('data-next-at'); // both verified
    expect(renderSignalCardHtml(head({ details: [det({ tier: 'plan', state: 'unknown', nextChangeS: 7 })] }), 'en')).not.toContain(
      'data-next-at',
    ); // nothing lit: nothing to count down
  });
  it('escapes names', () => {
    expect(
      renderSignalCardHtml(head({ kind: 'p', name: '<img onerror=1>', details: [det({ tier: 'plan', state: 'unknown' })] }), 'en'),
    ).not.toContain('<img');
    expect(renderChooserHtml([{ lid: 'a', pid: 'b', name: '<b>' }], 'en')).not.toContain('<b>x');
  });
  it('chooser: one button per option', () => {
    const h = renderChooserHtml(
      [
        { lid: 'a', pid: 'p', name: 'A' },
        { lid: 'b', pid: 'q', name: 'B', sub: '往東' },
      ],
      'zh-Hant',
    );
    expect(h.match(/class="mc-opt"/g)).toHaveLength(2);
    expect(h).toContain('選擇站牌');
  });
  it('axis names', () => {
    expect(axisName(0, 'en')).toBe('North–south');
    expect(axisName(91.7, 'zh-Hant')).toBe('東西向');
    expect(axisName(180, 'en')).toBe('North–south');
  });
  it('the close target is at least 44 px and no map popup rules remain', () => {
    const css = appCss();
    expect(css).toMatch(/#mapcard \.mc-close\{[^}]*width:44px;height:44px/);
    expect(css).not.toContain('.sigpop');
  });
  it('an unchanged refresh keeps the card DOM; a real change (state, trust) re-renders', () => {
    const sig = (o: Partial<LightDetail>, next = 9) =>
      cardSignature(renderSignalCardHtml(head({ details: [det({ nextChangeS: next, ...o })] }), 'en'));
    expect(sig({}, 9)).toBe(sig({}, 4));
    expect(sig({})).not.toBe(sig({ state: 'red' }));
    expect(sig({})).not.toBe(sig({ state: 'unknown' }));
    expect(sig({})).not.toBe(sig({ tier: 'mid' }));
    // MapCard against a minimal element stub: count innerHTML writes
    let writes = 0,
      html = '';
    const nx = { dataset: { nextAt: '0' } as Record<string, string>, textContent: '' };
    const el = {
      hidden: true,
      addEventListener() {},
      querySelector: () => nx,
      set innerHTML(v: string) {
        writes++;
        html = v;
      },
      get innerHTML() {
        return html;
      },
    };
    const card = new MapCard(el as never);
    card.showSignal(head(), 'en');
    card.showSignal(head({ details: [det({ nextChangeS: 3 })] }), 'en');
    expect(writes).toBe(1);
    card.showSignal(head({ details: [det({ state: 'red' })] }), 'en');
    expect(writes).toBe(2);
    card.close();
  });
});

describe('renderBikeCardHtml', () => {
  it('shows the name, YouBike 2.0 and the dock total as a capacity, with the caveat for screen readers', async () => {
    const { renderBikeCardHtml } = await import('../src/ui/bike-card');
    const s = {
      id: 'TPE1',
      lon: 121.5,
      lat: 25,
      name: '捷運科技大樓站',
      nameEn: 'MRT Technology Bldg. Sta.',
      docks: 28,
      address: '復興南路二段235號前',
      addressEn: 'No.235, Sec. 2, Fuxing S. Rd.',
    };
    const en = renderBikeCardHtml(s, 'en', '<svg/>');
    expect(en).toContain('MRT Technology Bldg. Sta.');
    expect(en).toContain('YouBike 2.0');
    expect(en).toMatch(/>28<\/b>/);
    expect(en).toContain('total docks');
    expect(en).toContain('aria-label="28 docks in total (no live bike count)"');
    expect(en).not.toContain('Fuxing S. Rd.'); // no address: the map shows where it is
    const zh = renderBikeCardHtml({ ...s, docks: 0 }, 'zh-Hant', '<svg/>');
    expect(zh).toContain('捷運科技大樓站');
    expect(zh).not.toContain('mc-docks');
  });
});
