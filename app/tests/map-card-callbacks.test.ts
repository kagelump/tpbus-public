// @vitest-environment happy-dom
// The callbacks bootstrap.ts wires onto the map card, on a real DOM element: choosing a stop (onChoose, which
// also closes the card), ✕ (onClose), the card changing (onChange: its size moves where labels may go), and a signal card's countdown
// reaching zero (onExpire: the owner re-picks the light and re-renders, or closes the card).
import { beforeAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadSignalCard, MapCard } from '../src/ui/map-card';
import type { DirPick, PickedLight } from '../src/backends/gl-js/signal-layer';
import type { LightDetail } from '../src/core/signals/detail';

// The signal card's renderers are a chunk of their own (ui/signal-card): in, so a tap draws at once.
beforeAll(async () => void (await loadSignalCard()));

const det = (o: Partial<LightDetail> = {}): LightDetail => ({
  state: 'green',
  tier: 'high',
  axis: 0,
  nextChangeS: 3,
  source: 'official',
  planId: '4',
  cycleS: 200,
  edgeUncertaintyS: 5,
  agreement: 0.96,
  coverage: 0.61,
  crossings: 168,
  ...o,
});
const light = (o: Partial<PickedLight> = {}): PickedLight => ({
  id: 'x',
  kind: 'a',
  ax: 0,
  heading: 180,
  lon: 121.5,
  lat: 25,
  details: [det()],
  ...o,
});
const OPTIONS = [
  { lid: 'tpe:L1', pid: 'place:tpe:L1', name: 'Renai Elementary School', sub: 'Renai Rd.' },
  { lid: 'tpe:L2', pid: 'place:tpe:L2', name: 'Renai Junior High School' },
];

let el: HTMLElement, card: MapCard;
beforeEach(() => {
  vi.useFakeTimers();
  document.body.innerHTML = '<div id="mapcard" hidden></div>';
  el = document.getElementById('mapcard')!;
  card = new MapCard(el);
});
afterEach(() => vi.useRealTimers());

describe('map card callbacks', () => {
  it('choosing a stop closes the card, then reports the option', () => {
    const order: string[] = [];
    const chosen: string[] = [];
    card.onClose = () => order.push('close');
    card.onChoose = o => {
      order.push('choose');
      chosen.push(o.lid);
      expect(card.isOpen()).toBe(false); // already closed when the owner opens the stop
    };
    card.showChooser(OPTIONS, 'en');
    expect(card.isOpen()).toBe(true);
    expect(card.kind).toBe('chooser');
    expect(el.textContent).toContain('Choose a stop');
    (el.querySelectorAll('.mc-opt')[1] as HTMLElement).click();
    expect(chosen).toEqual(['tpe:L2']);
    expect(order).toEqual(['close', 'choose']);
    expect(el.hidden).toBe(true);
    expect(el.innerHTML).toBe('');
    expect(card.kind).toBeNull();
  });

  it('✕ closes without choosing, and closing twice reports once', () => {
    const onClose = vi.fn(),
      onChoose = vi.fn();
    card.onClose = onClose;
    card.onChoose = onChoose;
    card.showChooser(OPTIONS, 'zh-Hant');
    expect(el.textContent).toContain('選擇站牌');
    (el.querySelector('.mc-close') as HTMLElement).click();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onChoose).not.toHaveBeenCalled();
    card.close();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('onChange fires when the card appears and when it goes away', () => {
    const onChange = vi.fn();
    card.onChange = onChange;
    card.showChooser(OPTIONS, 'en');
    expect(onChange).toHaveBeenCalledTimes(1);
    card.close();
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it('a signal card counts down and, at zero, asks the owner to re-evaluate once', () => {
    const onExpire = vi.fn();
    card.onExpire = onExpire;
    card.showSignal(light({ details: [det({ nextChangeS: 3 })] }), 'en');
    expect(card.kind).toBe('signal');
    const next = () => el.querySelector('[data-next-at]')!.textContent;
    vi.advanceTimersByTime(1000);
    expect(next()).toMatch(/^[12] s$/);
    expect(onExpire).not.toHaveBeenCalled();
    vi.advanceTimersByTime(5000);
    expect(next()).toBe('0 s');
    expect(onExpire).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(5000);
    expect(onExpire).toHaveBeenCalledTimes(1); // the countdown stopped
  });

  it('the owner answers an expiry by re-showing the light (a new countdown) or by closing the card', () => {
    let calls = 0;
    card.onExpire = () => {
      calls++;
      if (calls === 1) card.showSignal(light({ details: [det({ nextChangeS: 4 })] }), 'en');
      else card.close();
    };
    card.showSignal(light(), 'en');
    vi.advanceTimersByTime(3500);
    expect(calls).toBe(1);
    expect(card.isOpen()).toBe(true);
    expect(el.querySelector('[data-next-at]')).not.toBeNull();
    vi.advanceTimersByTime(5000);
    expect(calls).toBe(2);
    expect(card.isOpen()).toBe(false);
  });

  it('closing a signal card stops its countdown', () => {
    const onExpire = vi.fn();
    card.onExpire = onExpire;
    card.showSignal(light(), 'en');
    card.close();
    vi.advanceTimersByTime(10000);
    expect(onExpire).not.toHaveBeenCalled();
  });
});

describe('map card, direction (TSDM) signal', () => {
  const dir = (atMs: number, flipMs: number): DirPick => ({
    id: 'd:X',
    name: 'X',
    focus: 0,
    views: [
      {
        travel: 0,
        bearing: 0,
        tier: 'v',
        reason: 'model',
        moves: { S: { state: 'green', kind: 'a', edge: false, untilMs: flipMs, flipMs, flipEdge: false } },
        segs: {},
        arrowLamps: ['S'],
      },
    ],
    junction: { reason: 'model', stages: [], current: -1, progress: 0 },
    atMs,
    route: null,
  });
  const pick = (d: DirPick) => light({ dir: d });
  const nextAt = () => el.querySelector<HTMLElement>('[data-next-at]')!;

  it('opens a direction card and ticks its countdown every second', () => {
    vi.setSystemTime(1_000_000);
    card.showSignal(pick(dir(1_000_000, 1_030_000)), 'en');
    expect(card.kind).toBe('signal');
    expect(el.textContent).toContain('Signal heading north');
    expect(nextAt().textContent).toBe('30 s');
    vi.advanceTimersByTime(5000);
    expect(nextAt().textContent).toBe('25 s');
  });

  it('a re-show with the same content keeps the DOM and only moves the countdown target', () => {
    vi.setSystemTime(1_000_000);
    const onChange = vi.fn();
    card.showSignal(pick(dir(1_000_000, 1_030_000)), 'en');
    card.onChange = onChange;
    const before = nextAt();
    card.showSignal(pick(dir(1_000_000, 1_040_000)), 'en'); // same text, a later flip
    expect(onChange).not.toHaveBeenCalled(); // not re-opened
    expect(nextAt()).toBe(before);
    expect(nextAt().dataset.nextAt).toBe('1040000');
    expect(nextAt().textContent).toBe('40 s');
  });

  it('a re-show whose content changed re-renders the card', () => {
    vi.setSystemTime(1_000_000);
    card.showSignal(pick(dir(1_000_000, 1_030_000)), 'en');
    const onChange = vi.fn();
    card.onChange = onChange;
    card.showSignal(pick(dir(1_000_000, 1_030_000)), 'zh-Hant');
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(el.textContent).toContain('號誌');
  });
});
