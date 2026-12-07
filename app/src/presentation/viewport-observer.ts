// Observes visible UI chrome (sheets, top bar, FABs, menus, banners, dialogs) and produces
// explicit Viewport.inputExclusionRects + framingInsets for TPBusRenderer (Contract §§3, 6).
import type { Insets, Rect, Viewport } from '../renderer-api';

/**
 * Where the page itself takes touches: every visible top-level element of the page except the map, as the DOM would hit-test it over a
 * web map. A container that ignores touches (`pointer-events: none`, or hidden with a child made visible) is looked through to its
 * children. A fixed list of chrome missed whatever it did not name (the ⋯ menu and its button, the bus card, toasts) and sent their taps
 * to the map.
 */
const MAP_ID = 'map';
/** Chrome positioned outside its parent's box (dropdowns under the search bar), which the parent's rect does not cover. */
const OVERFLOWING = ['#results', '#maphint'];
const MAX_DEPTH = 4;

function rectOf(el: Element): Rect | null {
  const r = el.getBoundingClientRect();
  if (r.width < 1 || r.height < 1) return null;
  return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) };
}

function collect(el: Element, depth: number, out: Rect[]): void {
  const html = el as HTMLElement;
  if (html.id === MAP_ID || el.tagName === 'SCRIPT' || el.tagName === 'STYLE' || html.hidden) return;
  const style = getComputedStyle(html);
  // Opacity is not inherited in computed style: a faded-out container's children would read as opaque, so it is skipped whole.
  if (style.display === 'none' || Number(style.opacity) === 0) return;
  if (style.pointerEvents === 'none' || style.visibility === 'hidden') {
    if (depth < MAX_DEPTH) for (const child of el.children) collect(child, depth + 1, out);
    return;
  }
  const r = rectOf(el);
  if (r) out.push(r);
}

/**
 * Whether the page takes every touch: a modal dialog (its backdrop takes the taps), or an open menu, which closes on the first tap outside
 * it as an iOS menu does (over a web map that tap closed the menu and still reached the map; here it only closes the menu).
 */
function pageTakesAll(): boolean {
  for (const m of document.querySelectorAll('[role="menu"]')) if (!(m as HTMLElement).hidden) return true;
  for (const d of document.querySelectorAll('dialog[open]')) {
    try {
      if (d.matches(':modal')) return true;
    } catch {
      return true; // no :modal support: an open dialog counts as modal (the app opens its dialogs with showModal)
    }
  }
  return false;
}

export function measureViewport(framingInsets: Insets): Viewport {
  const w = Math.round(window.innerWidth),
    h = Math.round(window.innerHeight);
  const rects: Rect[] = [];
  if (pageTakesAll()) rects.push({ x: 0, y: 0, width: w, height: h });
  else {
    for (const el of document.body?.children ?? []) collect(el, 0, rects);
    for (const sel of OVERFLOWING) for (const el of document.querySelectorAll(sel)) collect(el, MAX_DEPTH, rects);
  }
  return { widthPt: w, heightPt: h, framingInsets, inputExclusionRects: rects };
}

export interface ViewportObserver {
  /** Send the viewport again for new framing insets: measured, or from the held measurement while the sheet moves. */
  refresh(): void;
  /**
   * The sheet starts moving and will be at most `maxSheetPx` tall on the way. Until `release`, the page is not measured (each frame of
   * the slide re-laid out the page and sent a viewport): one update goes out with the last measured rects plus the sheet's whole path,
   * so a tap anywhere the sheet passes goes to the page, never through to the map. The map holds still while the sheet moves.
   */
  holdForSheet(maxSheetPx: number): void;
  /** The sheet came to rest: measure again on the next frame. */
  release(): void;
  dispose(): void;
}

export function observeViewportRects(getInsets: () => Insets, onViewport: (vp: Viewport) => void): ViewportObserver {
  let raf = 0;
  let lastKey = '';
  let lastRects: readonly Rect[] = [];
  let held: Rect[] | null = null;
  const send = (vp: Viewport) => {
    const key = JSON.stringify(vp);
    if (key === lastKey) return;
    lastKey = key;
    onViewport(vp);
  };
  const heldViewport = (rects: Rect[]): Viewport => ({
    widthPt: Math.round(window.innerWidth),
    heightPt: Math.round(window.innerHeight),
    framingInsets: getInsets(),
    inputExclusionRects: rects,
  });
  const emit = () => {
    raf = 0;
    if (held) return;
    const vp = measureViewport(getInsets());
    lastRects = vp.inputExclusionRects;
    send(vp);
  };
  const schedule = () => {
    if (!held && !raf) raf = requestAnimationFrame(emit);
  };
  const mo = typeof MutationObserver === 'function' ? new MutationObserver(schedule) : null;
  mo?.observe(document.body, { attributes: true, childList: true, subtree: true, attributeFilter: ['class', 'style', 'hidden', 'open'] });
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(schedule) : null;
  ro?.observe(document.documentElement);
  window.addEventListener('resize', schedule);
  emit();
  return {
    refresh() {
      if (held) return send(heldViewport(held));
      if (raf) cancelAnimationFrame(raf);
      emit();
    },
    holdForSheet(maxSheetPx: number) {
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      // One read: where the sheet sits across the screen (a bottom sheet spans it; a side sheet does not).
      const sheet = document.getElementById('sheet');
      const r = sheet && !sheet.hidden ? sheet.getBoundingClientRect() : null;
      const h = Math.round(window.innerHeight);
      const top = Math.max(0, Math.min(r ? r.y : h, h - maxSheetPx));
      const path: Rect = {
        x: Math.round(r?.x ?? 0),
        y: Math.round(top),
        width: Math.round(r?.width || window.innerWidth),
        height: Math.round(h - top),
      };
      held = [...lastRects, path];
      send(heldViewport(held));
    },
    release() {
      if (!held) return;
      held = null;
      schedule();
    },
    dispose() {
      if (raf) cancelAnimationFrame(raf);
      mo?.disconnect();
      ro?.disconnect();
      window.removeEventListener('resize', schedule);
    },
  };
}
