// features/plan/pin-card: the dropped pin's card (trip setup design 2.4b): a long press on the map drops a pin, and its card offers
// 到這裡的路線 (plan to it) and 從這裡出發 (plan from it, then choose where to). `pinCardHtml` is pure; `PinCard` owns #pin-card and the
// pin drawn at the press. The card is transient: it adds no history until the rider picks an action.
import { cancelLeave, isLeaving, playLeave } from '../../ui/motion';
import { tr, type Lang } from '../../core/i18n';
import type { PlanPoint } from '../../core/navigation';
import { esc } from '../../ui/cards';

export interface PinCardState {
  name: string;
  sub: string;
}

export function pinCardHtml(s: PinCardState, lang: Lang): string {
  return `<div class="pc-head"><div class="pc-titles"><p class="pc-name">${esc(s.name)}</p>${
    s.sub ? `<p class="pc-sub">${esc(s.sub)}</p>` : ''
  }</div><button type="button" class="pc-close" aria-label="${tr(lang, '關閉', 'Close')}">✕</button></div>
<div class="pc-actions"><button type="button" class="pc-to">${tr(lang, '到這裡的路線', 'Routes to here')}</button><button type="button" class="pc-from">${tr(
    lang,
    '從這裡出發',
    'Start from here',
  )}</button></div>`;
}

export interface PinCardDeps {
  lang(): Lang;
  /** Light haptic on the drop. */
  haptic(): void;
  announce(text: string): void;
  routesTo(p: PlanPoint): void;
  startFrom(p: PlanPoint): void;
}

export class PinCard {
  private point: PlanPoint | null = null;
  constructor(
    private readonly card: HTMLElement,
    private readonly pin: HTMLElement,
    private readonly d: PinCardDeps,
  ) {
    card.addEventListener('click', e => {
      const t = e.target as HTMLElement;
      const p = this.point;
      if (t.closest('.pc-close')) return this.hide();
      if (!p) return;
      if (t.closest('.pc-to')) {
        this.hide();
        d.routesTo(p);
      } else if (t.closest('.pc-from')) {
        this.hide();
        d.startFrom(p);
      }
    });
    card.addEventListener('keydown', e => {
      if (e.key === 'Escape') {
        e.preventDefault();
        // Handled here: the app's Escape (goBack) must not also run and leave the stop or map screen.
        e.stopPropagation();
        this.hide();
      }
    });
  }

  /** What had focus before the card took it. */
  private opener: HTMLElement | null = null;

  /** The open card's point (null: no card). */
  get at(): PlanPoint | null {
    return this.open ? this.point : null;
  }

  get open(): boolean {
    return !this.card.hidden && !isLeaving(this.card);
  }

  /** Drop the pin at `screen` (page CSS px) for `point`, named `name` · `sub`. */
  show(point: PlanPoint, screen: { x: number; y: number }, sub: string, reducedMotion: boolean): void {
    const lang = this.d.lang();
    this.point = point;
    const prev = document.activeElement;
    if (!this.open) this.opener = prev instanceof HTMLElement && !this.card.contains(prev) ? prev : null;
    const name = point.name || tr(lang, '地圖上的位置', 'Point on map');
    cancelLeave(this.card);
    cancelLeave(this.pin);
    this.card.innerHTML = pinCardHtml({ name, sub }, lang);
    this.card.hidden = false;
    this.pin.style.left = `${screen.x}px`;
    this.pin.style.top = `${screen.y}px`;
    this.pin.classList.toggle('is-still', reducedMotion);
    this.pin.hidden = false;
    this.d.haptic();
    this.d.announce(tr(lang, `已放下圖釘：${name}`, `Pin dropped: ${name}`));
    this.card.querySelector<HTMLElement>('.pc-to')?.focus({ preventScroll: true });
  }

  /** The map moved: the pin's spot on screen is stale, so it goes; the card stays. */
  mapMoved(): void {
    this.pin.hidden = true;
  }

  hide(): boolean {
    if (!this.open) return false;
    const hadFocus = this.card.contains(document.activeElement);
    // The card sinks away and the pin shrinks into its tip (style.css), then they go.
    playLeave(this.card, () => (this.card.hidden = true));
    if (!this.pin.hidden) playLeave(this.pin, () => (this.pin.hidden = true));
    this.point = null;
    // Focus goes back where it was before the card took it (the map), not to the page body.
    if (hadFocus && this.opener?.isConnected) this.opener.focus({ preventScroll: true });
    this.opener = null;
    return true;
  }
}
