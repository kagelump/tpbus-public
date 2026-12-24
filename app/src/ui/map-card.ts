import { cancelLeave, isLeaving, playLeave } from './motion';
import { ICON_CLOSE } from './icons';
// The bottom card of the map view: the tapped traffic light's detail, and (for overlapping stops) a stop chooser. One DOM element, same visual language as the stop sheet, with a 44 px close target.
import { tr, type Lang } from '../core/i18n';
import type { PickedLight } from '../backends/gl-js/signal-layer';

export const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** The tapped light's renderers (ui/signal-card), a chunk of their own: only a debug build shows the card (contract §7). */
type SignalCard = typeof import('./signal-card');
let signalCard: SignalCard | null = null;
let signalCardLoading: Promise<SignalCard> | null = null;
export const loadSignalCard = (): Promise<SignalCard> =>
  (signalCardLoading ??= import('./signal-card').then(
    c => (signalCard = c),
    e => {
      signalCardLoading = null; // the next tap asks again
      throw e;
    },
  ));

export interface ChooserOption {
  lid: string;
  pid: string;
  name: string;
  sub?: string;
  colour?: string;
}
export function renderChooserHtml(opts: ChooserOption[], lang: Lang): string {
  return (
    `<div class="mc-head"><div class="mc-title" id="mc-title">${esc(tr(lang, '選擇站牌', 'Choose a stop'))}</div><button class="mc-close" type="button" aria-label="${esc(tr(lang, '關閉', 'Close'))}">${ICON_CLOSE}</button></div>` +
    opts
      .map(
        (o, i) =>
          `<button class="mc-opt" type="button" data-i="${i}"><i style="background:${esc(o.colour ?? '#146d50')}"></i><span><b>${esc(o.name)}</b>${o.sub ? `<small>${esc(o.sub)}</small>` : ''}</span></button>`,
      )
      .join('')
  );
}

/** Owner of `#mapcard`: show/close, Escape, a 1 s countdown while a signal card is open. */
export class MapCard {
  onClose: (() => void) | null = null;
  /** the card appeared, changed or went away (its size changes where labels may go) */ onChange: (() => void) | null = null;
  kind: 'signal' | 'chooser' | 'metro' | null = null;
  /** An MRT station's card went away (closed, or another card replaced it): its ring and exits go too. */
  onMetroClose: (() => void) | null = null;
  /** A click in an MRT station's card on something other than ✕ (features/metro handles its buttons). */
  onMetroClick: ((target: HTMLElement) => void) | null = null;
  /** the countdown reached 0: the shown state may no longer hold, so the owner re-evaluates and re-renders (or the card shows Unknown) */ onExpire:
    (() => void) | null = null;
  private tick: ReturnType<typeof setInterval> | undefined;
  private opts: ChooserOption[] = [];
  onChoose: ((o: ChooserOption) => void) | null = null;
  constructor(private el: HTMLElement) {
    el.addEventListener('click', e => {
      const t = e.target as HTMLElement;
      if (t.closest('.mc-close')) {
        this.close();
        return;
      }
      if (this.kind === 'metro') {
        this.onMetroClick?.(t);
        return;
      }
      const b = t.closest<HTMLElement>('.mc-opt');
      if (b) {
        const o = this.opts[Number(b.dataset.i)];
        this.close();
        if (o) this.onChoose?.(o);
      }
    });
  }
  isOpen() {
    return !this.el.hidden && !isLeaving(this.el);
  }
  private open(html: string, kind: 'signal' | 'chooser' | 'metro') {
    cancelLeave(this.el);
    this.dropWaiting();
    // Another card replaces a signal's: that light is no longer the open one (its ring and refresh end, as when its card closes).
    if (this.kind === 'signal' && kind !== 'signal') this.onClose?.();
    if (this.kind === 'metro' && kind !== 'metro') this.onMetroClose?.();
    this.el.innerHTML = html;
    this.el.hidden = false;
    this.kind = kind;
    clearInterval(this.tick);
    this.onChange?.();
  }
  private sigKey = '';
  /** The tap whose card waits for its renderers. */
  private waiting: PickedLight | null = null;
  /** A tapped light's card is on its way. */
  get loading() {
    return this.waiting !== null;
  }
  /** The light whose card never opened is let go of, as when its card closes. */
  private dropWaiting() {
    if (!this.waiting) return;
    this.waiting = null;
    this.onClose?.();
  }
  showSignal(p: PickedLight, lang: Lang) {
    const c = signalCard;
    this.waiting = c ? null : p;
    if (!c) {
      // Unless another card opened, this one closed or another light was tapped meanwhile.
      loadSignalCard().then(
        () => this.waiting === p && this.showSignal(p, lang),
        e => {
          console.warn('[tpbus] signal card:', String(e));
          if (this.waiting === p) this.dropWaiting();
        },
      );
      return;
    }
    if (p.dir) {
      // TSDM: re-rendered only when what it says changes; the ticker moves countdowns, markers and progress
      const html = c.renderDirCardHtml(p.dir, lang),
        key = 'd' + c.dirCardSignature(html);
      if (this.isOpen() && this.kind === 'signal' && key === this.sigKey) {
        const fresh = document.createElement('div');
        fresh.innerHTML = html;
        for (const a of ['nextAt', 'cycleStart'] as const) {
          const cur = this.el.querySelectorAll<HTMLElement>(`[data-${a === 'nextAt' ? 'next-at' : 'cycle-start'}]`),
            nw = fresh.querySelectorAll<HTMLElement>(`[data-${a === 'nextAt' ? 'next-at' : 'cycle-start'}]`);
          cur.forEach((e, i) => {
            const v = nw[i]?.dataset[a];
            if (v) e.dataset[a] = v;
          });
        }
      } else {
        this.sigKey = key;
        this.open(html, 'signal');
      }
      clearInterval(this.tick);
      const tick = () => c.tickDirCard(this.el, lang);
      tick();
      this.tick = setInterval(tick, 1000);
      return;
    }
    const html = c.renderSignalCardHtml(p, lang),
      key = c.cardSignature(html),
      same = this.isOpen() && this.kind === 'signal' && key === this.sigKey;
    if (same) {
      const cur = this.el.querySelector<HTMLElement>('[data-next-at]'),
        fresh = /data-next-at="(\d+)"/.exec(html);
      if (cur && fresh) {
        cur.dataset.nextAt = fresh[1]!;
        this.startTick(cur, lang);
      }
      return;
    } // unchanged: keep the DOM (and focus), just refresh the countdown target
    this.sigKey = key;
    this.open(html, 'signal');
    const b = this.el.querySelector<HTMLElement>('[data-next-at]');
    if (b) this.startTick(b, lang);
  }
  private startTick(b: HTMLElement, lang: Lang) {
    clearInterval(this.tick);
    {
      const at = Number(b.dataset.nextAt),
        unit = tr(lang, '秒內', 's');
      this.tick = setInterval(() => {
        const s = Math.max(0, Math.round((at - Date.now()) / 1000));
        b.textContent = `${s} ${unit}`;
        if (s === 0) {
          clearInterval(this.tick);
          this.onExpire?.();
        }
      }, 1000);
    }
  }
  /** An MRT station's card (features/metro builds it). The same content again leaves the DOM, and focus, alone. */
  showMetro(html: string) {
    if (this.isOpen() && this.kind === 'metro' && this.metroHtml === html) return;
    this.open(html, 'metro');
    this.metroHtml = html;
  }
  private metroHtml = '';
  showChooser(opts: ChooserOption[], lang: Lang) {
    this.opts = opts;
    this.open(renderChooserHtml(opts, lang), 'chooser');
  }
  close() {
    this.dropWaiting();
    if (!this.isOpen()) return;
    clearInterval(this.tick);
    // It sinks away (style.css), its content still in it; then it goes.
    playLeave(this.el, () => {
      this.el.hidden = true;
      this.el.innerHTML = '';
    });
    const was = this.kind;
    this.kind = null;
    this.onClose?.();
    if (was === 'metro') this.onMetroClose?.();
    this.onChange?.();
  }
}
