// features/location/hint-view: the nearby hint card and the ◎ button's busy state (Phase 2 step 2.6a), over the elements index.html
// has (`#maphint`, `#maphinttext`, `#maphintaction`, `#maphintclose`, `#locate`).

import type { Lang } from '../../core/i18n';
import { firstVisible, focusControl, restoreFocus, snapshotFocus } from '../../ui/focus';
import { nearbyHint, type HintView } from '../../ui/nearby';
import type { NearbyView } from './nearby';

export interface HintViewDeps {
  el<T extends HTMLElement = HTMLElement>(id: string): T;
  doc: Document;
  lang(): Lang;
  announce(text: string): void;
  /** The compass moves with the hint card. */
  placeCompass(): void;
}

export class NearbyHintView implements NearbyView {
  constructor(private readonly deps: HintViewDeps) {}

  show(v: HintView | null, announceNow: boolean): void {
    const { el } = this.deps,
      card = el('maphint'),
      hadFocus = card.contains(this.deps.doc.activeElement),
      snap = snapshotFocus(card);
    if (!v) {
      card.hidden = true;
      if (hadFocus) focusControl(el('locate'), false);
      this.deps.placeCompass();
      return;
    }
    const h = nearbyHint(v, this.deps.lang());
    el('maphinttext').textContent = h.text;
    const b = el<HTMLButtonElement>('maphintaction');
    b.hidden = !h.action;
    b.textContent = h.action?.label ?? '';
    b.dataset.action = h.action?.id ?? '';
    card.hidden = false;
    if (snap) restoreFocus(card, snap, () => firstVisible(b, el('maphintclose')), true);
    else if (hadFocus) focusControl(b.hidden ? el('maphintclose') : b, false);
    if (announceNow) this.deps.announce(h.announce);
    this.deps.placeCompass();
  }

  busy(on: boolean): void {
    const b = this.deps.el('locate');
    if (on) b.classList.add('busy');
    else b.classList.remove('busy');
    b.setAttribute('aria-busy', String(on));
  }

  hasFocus(): boolean {
    return this.deps.el('maphint').contains(this.deps.doc.activeElement);
  }

  focusAction(): void {
    const a = this.deps.el('maphintaction');
    focusControl(a.hidden ? this.deps.el('maphintclose') : a, false);
  }
}
