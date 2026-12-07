import { afterEach, describe, expect, it, vi } from 'vitest';
import { measureViewport, observeViewportRects } from '../src/presentation/viewport-observer';

interface FakeEl {
  id?: string;
  tagName?: string;
  hidden?: boolean;
  role?: string;
  open?: boolean;
  style?: Partial<{ display: string; opacity: string; pointerEvents: string; visibility: string }>;
  rect?: [number, number, number, number];
  children?: FakeEl[];
}

const origDocument = globalThis.document;
const origWindow = globalThis.window;
const origStyle = globalThis.getComputedStyle;

function page(body: FakeEl[]): void {
  const all: FakeEl[] = [];
  const walk = (es: FakeEl[]) => es.forEach(e => (all.push(e), walk(e.children ?? [])));
  walk(body);
  const node = (e: FakeEl): unknown => ({
    id: e.id ?? '',
    tagName: e.tagName ?? 'DIV',
    hidden: !!e.hidden,
    __style: { display: 'block', opacity: '1', pointerEvents: 'auto', visibility: 'visible', ...e.style },
    children: (e.children ?? []).map(node),
    getBoundingClientRect: () => {
      const [x, y, width, height] = e.rect ?? [0, 0, 0, 0];
      return { x, y, width, height };
    },
    matches: (sel: string) => sel === ':modal' && !!e.open,
  });
  (globalThis as unknown as { window: unknown }).window = {
    innerWidth: 390,
    innerHeight: 844,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  (globalThis as unknown as { getComputedStyle: unknown }).getComputedStyle = (n: { __style: unknown }) => n.__style;
  (globalThis as unknown as { document: unknown }).document = {
    body: { children: body.map(node) },
    getElementById: (id: string) => {
      const e = all.find(x => x.id === id);
      return e ? node(e) : null;
    },
    querySelectorAll: (sel: string) => {
      if (sel === '[role="menu"]') return all.filter(e => e.role === 'menu').map(node);
      if (sel === 'dialog[open]') return all.filter(e => e.tagName === 'DIALOG' && e.open).map(node);
      if (sel.startsWith('#')) return all.filter(e => e.id === sel.slice(1)).map(node);
      return [];
    },
  };
}

afterEach(() => {
  (globalThis as unknown as { document: unknown }).document = origDocument;
  (globalThis as unknown as { window: unknown }).window = origWindow;
  (globalThis as unknown as { getComputedStyle: unknown }).getComputedStyle = origStyle;
});

const insets = { top: 0, right: 0, bottom: 0, left: 0 };
const rects = () => measureViewport(insets).inputExclusionRects.map(r => [r.x, r.y, r.width, r.height]);

describe('measureViewport', () => {
  it('takes touches on every visible piece of page chrome, not only a named list, and leaves the map to the map', () => {
    page([
      { id: 'map', rect: [0, 0, 390, 844] },
      { id: 'top', rect: [8, 50, 374, 48] },
      { id: 'menubtn', rect: [330, 56, 40, 40] },
      { id: 'mapcard', rect: [20, 500, 350, 120] },
      { id: 'toast', hidden: true, rect: [100, 700, 190, 30] },
      { id: 'routecaption', style: { display: 'none' }, rect: [0, 0, 10, 10] },
      { id: 'fabs', style: { opacity: '0' }, rect: [330, 600, 48, 48] },
    ]);
    expect(rects()).toEqual([
      [8, 50, 374, 48],
      [330, 56, 40, 40],
      [20, 500, 350, 120],
    ]);
  });

  it('looks through a container that ignores touches to the children that take them', () => {
    page([
      {
        id: 'ride-banner',
        style: { pointerEvents: 'none' },
        rect: [0, 0, 390, 200],
        children: [
          { id: 'title', style: { pointerEvents: 'none' } },
          { id: 'act', rect: [300, 20, 60, 30] },
        ],
      },
    ]);
    expect(rects()).toEqual([[300, 20, 60, 30]]);
  });

  it('gives the page the whole screen while a menu or a modal dialog is open, so a tap outside closes it instead of reaching the map', () => {
    page([
      { id: 'menubtn', rect: [330, 56, 40, 40] },
      { id: 'menu', role: 'menu', rect: [100, 100, 280, 270] },
    ]);
    expect(rects()).toEqual([[0, 0, 390, 844]]);
    page([
      { id: 'menu', role: 'menu', hidden: true },
      { id: 'about', tagName: 'DIALOG', open: true, rect: [20, 100, 350, 500] },
    ]);
    expect(rects()).toEqual([[0, 0, 390, 844]]);
    page([{ id: 'menu', role: 'menu', hidden: true, rect: [100, 100, 280, 270] }]);
    expect(rects()).toEqual([]);
  });
});

describe('observeViewportRects while the sheet moves', () => {
  it("sends one viewport covering the sheet's whole path, does not measure until the sheet rests, then measures once", () => {
    let frames: (() => void)[] = [];
    vi.stubGlobal('requestAnimationFrame', (f: () => void) => (frames.push(f), frames.length));
    vi.stubGlobal('cancelAnimationFrame', () => (frames = []));
    const body: FakeEl[] = [
      { id: 'map', rect: [0, 0, 390, 844] },
      { id: 'top', rect: [8, 50, 374, 48] },
      { id: 'sheet', rect: [0, 694, 390, 150] },
    ];
    page(body);
    const sent: number[][][] = [];
    const insetsNow = { ...insets };
    const obs = observeViewportRects(
      () => insetsNow,
      vp => sent.push(vp.inputExclusionRects.map(r => [r.x, r.y, r.width, r.height])),
    );
    expect(sent).toEqual([
      [
        [8, 50, 374, 48],
        [0, 694, 390, 150],
      ],
    ]);
    // The sheet rises to 480 px: the page takes the whole path at once.
    obs.holdForSheet(480);
    expect(sent.at(-1)).toEqual([
      [8, 50, 374, 48],
      [0, 694, 390, 150],
      [0, 364, 390, 480],
    ]);
    // Frames of the slide (style writes) and an inset change measure nothing; the inset change reuses the held rects.
    body[2]!.rect = [0, 500, 390, 344];
    insetsNow.bottom = 480;
    obs.refresh();
    expect(frames).toHaveLength(0);
    expect(sent).toHaveLength(3);
    expect(sent.at(-1)).toEqual(sent[1]);
    // At rest: one measurement on the next frame, with the sheet where it stopped.
    body[2]!.rect = [0, 364, 390, 480];
    obs.release();
    expect(frames).toHaveLength(1);
    frames.shift()!();
    expect(sent.at(-1)).toEqual([
      [8, 50, 374, 48],
      [0, 364, 390, 480],
    ]);
    obs.dispose();
    vi.unstubAllGlobals();
  });
});
