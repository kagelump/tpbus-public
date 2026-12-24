// features/stop/view: the stop sheet's DOM (step 6.1): the side tabs, the arrival cards and their freshness line, the peek hint, the
// side switch, the sheet's rise when a stop opens, and the focus and scroll Back restores once the arrivals render (#52). It paints
// the session (features/stop/controller) and turns the sheet's clicks into the stop screen's actions.
//
// Moved from main.ts with the bodies unchanged (fitCards, applyPalette, renderTabs, locLabels, renderCards, updatePeekHint,
// focusStopSide, sheetControlKey, stopSheetFallback, focusPendingStop, restorePendingStopScroll, the sheet slide's prepare, start, end
// and slideHeight, and the tabs, ⇄, cards-scroll, ↻ and ✕ listeners): bootstrap.ts's objects and functions come in through
// `StopSheetViewDeps` under their old names. Deviation from the feature anatomy (the view holds no state): the pending Back focus and
// scroll (`pendingStopFocus`, `pendingStopScroll`) and the slide's animation (`sheetSlide`) are DOM work in flight, kept here as 2.5c
// kept the route list's.

import { settleEasingCss } from '../../ui/motion';
import type { DeviceClockEstimate } from '../../core/device-clock';
import type { Lang } from '../../core/i18n';
import { tr } from '../../core/i18n';
import { setButtonName } from '../../ui/button-name';
import { nextStopLabel, directionPhrase } from '../../core/label';
import { presentLocation } from '../../core/present';
import { sourceClockText, ageLabel } from '../../core/source';
import { INLINE_PHASES, refreshStatusText } from '../../core/refresh';
import { cityOfLocations } from '../../core/eta-clock';
import { palOf } from '../../core/theme';
import { drawerHeight, type DrawerSizes } from '../../core/drawer';
import type { Arrival, Place, StaticIndex } from '../../core/types';
import { renderCardsHtml, esc } from '../../ui/cards';
import { renderTabsHtml } from '../../ui/tabs';
import { patchHtml } from '../../ui/patch-html';
import { byFocusKey, firstVisible, focusControl, restoreFocus, snapshotFocus } from '../../ui/focus';
import type { StopController } from './controller';
import type { StopTiles } from './tiles';
import { $ } from '../../ui/dom';
import { sideDirection } from '../../core/zero-state';

/** Back's saved card focus, applied once the arrivals render (#52). */
export type PendingStopFocus = { placeId: string; key: string; fallbackKey?: string; epoch: number };
/** Back's saved card scroll, applied once the arrivals render. `at`: where a first try, still short of `top`, left the cards. */
export type PendingStopScroll = { placeId: string; locationId: string | null; epoch: number; top: number; left: number; at?: number };

/** bootstrap.ts's objects and functions, under the names the moved bodies use. */
export interface StopSheetViewDeps {
  stopSession: StopController;
  router: { readonly mounted: string; readonly epoch: number };
  /** The sheet controller, by the shape the slide reads. */
  ctl: { readonly reduced: boolean; readonly dragging: boolean; settleMotion(): { to: number; ms: number } | null };
  layoutModel: { readonly sheet: { readonly sheetPx: number }; sizes(): DrawerSizes };
  catIndex(): StaticIndex;
  uiLang(): Lang;
  /** A feed stamp ahead of this device proves the device clock is behind (the signal layer's `observeSourceClock`, when it has one). */
  observeSourceClock(sourceUpdatedAt: number, now: number): void;
  /** The device clock's offset from trusted time (data/trusted-time), when measured: data stale only by a fast device clock says so. */
  deviceClock(): DeviceClockEstimate | null;
  /** Whether live GPS puts a bus of this row just before its stop (services/fleet `busNearStop`): an overdue estimate then reads 公車在附近. */
  busNearStop(a: Arrival): boolean;
  /** The active service notices at this boarding side, ready to show (app/service-alerts `atStop`): the strip's markup ('' for none)
   *  and the visits whose cards carry a mark (`routeId|stopId`). */
  serviceAlertsAt(locationId: string, now: number): { html: string; visits: ReadonlySet<string> };
  /** The arrival card whose route is loading keeps its spinner (bootstrap.ts's card → route entry). */
  paintCardRouteLoading(): void;
  setText(el: HTMLElement, text: string): void;
  announce(text: string): void;
  tlog(label: string, since?: number, extra?: Record<string, unknown>): void;
  /** The places the map draws (CatalogState.mapPlaces): where a drop-off-only stop looks for the nearest stop to board. */
  mapPlaces(): readonly Place[];
}

/** The sheet's controls, as actions of the stop screen. */
export interface StopSheetActions {
  selectLocation(id: string): void;
  /** Open another stop (a drop-off-only stop's "nearest stop to board"). */
  openPlace(id: string): void;
  refreshStop(): void;
  closePlace(): void;
}

export class StopSheetView {
  /** Back's saved card focus (#52), until the card can take it. */
  pendingStopFocus: PendingStopFocus | null = null;
  /** Back's saved card scroll, until the cards have height. */
  pendingStopScroll: PendingStopScroll | null = null;
  /**
   * Opening a stop, its sheet rises as one compositor transition: laid out once at its resting height and slid up from where the
   * zero-state sheet's top was, instead of growing every frame. Growing re-laid and repainted the sheet in every frame (a resized layer
   * and its shadow on iOS), and a phone's first frames of a new stop came ~150 ms apart (device log, 2026-12-02); a transition keeps
   * moving through those. The controller still steps p (the map band, the search bar, the FABs); a drag, a close or another settle
   * ends the slide.
   */
  private sheetSlide: { fromPx: number; toPx: number; anim: Animation | null; behind?: boolean } | null = null;

  /** The notice strip's markup as last written (renderAlerts). */
  private alertsHtml = '';
  private alertsLocation: string | null = null;
  /** The cards' order while arrivals come in and after (features/stop/tiles), once its chunk is in. */
  private tiles: StopTiles | null = null;

  constructor(private readonly d: StopSheetViewDeps) {}

  /** The sheet's own listeners: a side tab, ⇄, the cards' scroll (the peek hint), ↻ and ✕. */
  mount(a: StopSheetActions): void {
    const d = this.d;
    $('tabs').addEventListener('click', e => {
      const id = (e.target as HTMLElement).closest('button')?.dataset.id;
      if (id) a.selectLocation(id);
    });
    $('peek-switch').addEventListener('click', () => {
      if (!d.stopSession.place || d.stopSession.place.locations.length < 2) return;
      const i = d.stopSession.place.locations.findIndex(l => l.id === d.stopSession.selLoc);
      a.selectLocation(d.stopSession.place.locations[(i + 1) % d.stopSession.place.locations.length]!.id);
    });
    $('cards').addEventListener('scroll', () => this.updatePeekHint(), { passive: true });
    $('card-content').addEventListener('click', e => {
      const id = (e.target as HTMLElement).closest<HTMLElement>('[data-board-place]')?.dataset.boardPlace;
      if (id) a.openPlace(id);
    });
    $('stoprefresh').addEventListener('click', () => {
      a.refreshStop();
      // Its answer may sort the cards again (features/stop/tiles).
      if (this.tiles && d.stopSession.arrivals.refresh?.phase === 'loading') this.tiles.asked = true;
    });
    $('closeplace').addEventListener('click', () => a.closePlace());
    // Once the chunk is in, the cards are painted again through it (the placeholders take over from the loading line).
    void import('./tiles')
      .then(m => {
        m.watchTabs($('tabs'));
        this.tiles = new m.StopTiles($('cards'), () => this.renderCards());
        this.renderCards();
      })
      .catch(() => {});
  }

  /** Decide column count against the main-state space; overflow remains available in the full state. */
  fitCards(): void {
    const sheet = $('sheet'),
      cards = $('cards'),
      content = $('card-content'),
      buses = content.querySelector<HTMLElement>('.buses');
    // The loading placeholder has no bus grid to fit or overflow to reveal.
    if (!buses) return;
    const height = sheet.style.height,
      peek = sheet.classList.contains('is-peek');
    // Measure the main-state card area: no peek layout and no extra handle height (--handle-extra is ~44px while the sheet is full-screen, which would make the area look shorter and wrongly pick the dense layout).
    const handleExtra = sheet.style.getPropertyValue('--handle-extra');
    sheet.classList.remove('is-peek');
    sheet.style.height = `${this.d.layoutModel.sheet.sheetPx}px`;
    sheet.style.setProperty('--handle-extra', '0px');
    buses?.classList.remove('dense');
    // Three columns (no destination line) only when every card's name fits in ~90px; one long name or status card keeps two columns and the list scrolls.
    if (content.scrollHeight > cards.clientHeight - 6 && buses && !buses.querySelector('.bus:not([data-compact])'))
      buses.classList.add('dense');
    this.dense = buses.classList.contains('dense');
    sheet.style.height = height;
    if (handleExtra) sheet.style.setProperty('--handle-extra', handleExtra);
    else sheet.style.removeProperty('--handle-extra');
    sheet.classList.toggle('is-peek', peek);
  }

  /** A restored card may not be rendered until arrivals return; keep focus on the sheet until it can land on the card. */
  private sheetControlKey(el: Element | null): string | null {
    if (!(el instanceof HTMLElement)) return null;
    return el.dataset.focusKey ?? (el.id ? `#${el.id}` : null);
  }
  /** The sheet's first visible control: the selected side's tab, its ⇄ at peek, ↻, ✕. */
  stopSheetFallback(): HTMLElement | null {
    return firstVisible(
      $('tabs').querySelector<HTMLElement>('.tab[aria-pressed="true"]'),
      $('peek-switch'),
      $('stoprefresh'),
      $('stopplan'),
      $('closeplace'),
    );
  }
  focusPendingStop(): void {
    const d = this.d;
    const pending = this.pendingStopFocus;
    if (!pending) return;
    if (d.router.mounted !== 'stop' || d.stopSession.place?.id !== pending.placeId || pending.epoch !== d.router.epoch) {
      this.pendingStopFocus = null;
      return;
    }
    const active = document.activeElement;
    const activeKey = this.sheetControlKey(active);
    // The Back control that started this transition is retired while arrivals load; it, the body and
    // controls hidden by the new layout are not evidence that the person moved focus somewhere else.
    const retiringBack = active instanceof HTMLElement && (active.id === 'routeback' || active.id === 'stopback');
    const hiddenRetiredControl = active instanceof HTMLElement && active.getClientRects().length === 0;
    const transient = !active || active === document.body || active === document.documentElement || retiringBack || hiddenRetiredControl;
    const fallback = this.stopSheetFallback();
    const fallbackKey = this.sheetControlKey(fallback);
    const onFallback =
      (!!fallbackKey && activeKey === fallbackKey) || (pending.fallbackKey !== undefined && activeKey === pending.fallbackKey);
    const card = byFocusKey($('card-content'), pending.key);
    const savedControl = card ? null : byFocusKey($('sheet'), pending.key);
    if (savedControl) {
      // The saved control already exists outside the arrivals strip (selected side, refresh, header).
      if (transient || onFallback) focusControl(savedControl, false);
      this.pendingStopFocus = null;
      return;
    }
    if (card) {
      // Only a person still on the transition/fallback target gets moved to the restored card; a
      // deliberate move to another visible control wins.
      if (transient || onFallback || active === $('cards')) {
        if (focusControl(card, false)) {
          this.pendingStopFocus = null;
          return;
        }
      } else {
        this.pendingStopFocus = null;
        return;
      }
    }
    // No card yet (delayed arrivals, or a failure/backoff): never leave focus on the body. Put it on
    // a visible sheet control immediately, but keep the saved card key for a later render.
    if (transient) {
      if (fallback && focusControl(fallback, false)) pending.fallbackKey = fallbackKey ?? undefined;
      return;
    }
    if (onFallback) {
      pending.fallbackKey = activeKey ?? pending.fallbackKey;
      return;
    }
    // A visible control elsewhere in the sheet was chosen deliberately; stop following the saved card.
    this.pendingStopFocus = null;
  }
  /** A restored card strip has no height until its arrivals render; reapply the saved scroll then. */
  restorePendingStopScroll(): void {
    const d = this.d;
    const pending = this.pendingStopScroll;
    if (!pending) return;
    if (
      d.router.mounted !== 'stop' ||
      d.stopSession.place?.id !== pending.placeId ||
      d.stopSession.selLoc !== pending.locationId ||
      pending.epoch !== d.router.epoch
    ) {
      this.pendingStopScroll = null;
      return;
    }
    const { result, refresh } = d.stopSession.arrivals;
    if (!result) return;
    const cards = $('cards');
    if (pending.at === undefined || pending.at === cards.scrollTop) {
      cards.scrollTop = pending.top;
      cards.scrollLeft = pending.left;
      // Times handed on while the first poll runs can leave the cards more room than its answer will (the side tabs grow with their
      // times), which cuts the scroll short: once more on that answer, unless the person has scrolled since.
      pending.at = cards.scrollTop;
      if (refresh?.phase === 'loading' && pending.at < pending.top) return;
    }
    this.pendingStopScroll = null;
  }

  applyPalette(i: number): void {
    const p = palOf(i),
      st = $('sheet').style;
    st.setProperty('--c', p.c);
    st.setProperty('--tint', p.tint);
    st.setProperty('--line', p.line);
    st.setProperty('--bg', p.bg);
    $('top').style.setProperty('--line', p.line);
  }
  renderTabs(): void {
    const d = this.d;
    if (!d.stopSession.place) return;
    const scope = $('tabs'),
      snap = snapshotFocus(scope),
      now = Date.now();
    // No choice to make, no tab: one side's heading is the subtitle under the name (#direction) and its cards take the room; at a
    // drop-off-only stop nobody boards on any side, so its notice is the whole sheet.
    scope.hidden = !!d.stopSession.place.dropOffOnly || d.stopSession.place.locations.length < 2;
    patchHtml(
      scope,
      renderTabsHtml(d.stopSession.place, d.stopSession.selLoc, d.catIndex(), d.stopSession.arrivals.result, now, d.uiLang()),
    );
    if (snap)
      restoreFocus(
        scope,
        snap,
        () => scope.querySelector<HTMLElement>('.tab[aria-pressed="true"]') ?? scope.querySelector<HTMLElement>('.tab'),
        true,
      );
    const i = d.stopSession.place.locations.findIndex(l => l.id === d.stopSession.selLoc);
    this.applyPalette(Math.max(0, i));
  }
  /** After a list/dialog choice opens a stop, put keyboard focus on the selected boarding side. The sheet
   *  starts in peek mode while its opening animation runs, so retry briefly until the tabs are laid out. */
  focusStopSide(attempt = 0, origin: Element | null = document.activeElement): void {
    const d = this.d;
    const tabs = $('tabs');
    // With no side tabs (one side, drop-off only), the sheet's first control.
    if (focusControl(tabs.hidden ? this.stopSheetFallback() : tabs.querySelector<HTMLElement>('.tab[aria-pressed="true"]'), false)) {
      // Focus must not scroll the fixed sheet and hide the title/Back control.
      $('sheet').scrollTop = 0;
      requestAnimationFrame(() => {
        if (d.router.mounted === 'stop') $('sheet').scrollTop = 0;
      });
      return;
    }
    if (attempt >= 30) return;
    setTimeout(() => {
      const current = document.activeElement;
      // Keep retrying while the opening animation still hides the tabs. Stop if the person moved focus elsewhere.
      if (current && current !== origin && current !== document.body && current !== document.documentElement) return;
      this.focusStopSide(attempt + 1, origin);
    }, 50);
  }
  /**
   * The sides' direction labels, as the map's side markers show them; a drop-off-only kerb's says so (僅下車), so the map still marks and
   * names the kerb that is open.
   */
  locLabels(): string[] {
    const d = this.d;
    return (d.stopSession.place?.locations ?? []).map(l => sideDirection(d.catIndex(), l.id, d.uiLang()));
  }
  /** What the card layout (fitCards) was last decided for: a new stop, side, language, sheet height or compact count decides it again. */
  private fitKey = '';
  /** The columns fitCards chose: three (dense), or two. */
  private dense = false;
  /**
   * Paint the side's cards. An ETA tick with the same cards changes only their text in place (ui/patch-html), keeps their scroll, and
   * keeps the layout fitCards chose; `refit`: the card area changed size or content (a resize, a setting), so it is chosen again.
   */
  renderCards(preserveScroll = true, refit = false): void {
    const d = this.d;
    const place = d.stopSession.place,
      selLoc = d.stopSession.selLoc;
    if (!place || !selLoc) return;
    const { result, lastError, refresh: stopRefresh } = d.stopSession.arrivals;
    const scrollTop = preserveScroll ? $('cards').scrollTop : 0,
      scrollLeft = preserveScroll ? $('cards').scrollLeft : 0,
      now = Date.now(),
      banner = $('banner'),
      loc = d.catIndex().locations[selLoc];
    if (!loc) return;
    const content = $('card-content'),
      cardSnap = snapshotFocus(content);
    if (!preserveScroll) this.tiles?.open(); // a side opens
    const lab = nextStopLabel(d.catIndex(), selLoc);
    const shortLab = d.uiLang() === 'en' ? (lab.shortEn ?? lab.short) : lab.short;
    const fullLab = d.uiLang() === 'en' ? (lab.nextEn ?? lab.next) : lab.next;
    const direction = directionPhrase(shortLab, lab, d.uiLang(), loc.bearing);
    $('direction').textContent = directionPhrase(fullLab, lab, d.uiLang(), loc.bearing);
    const side = place.locations.findIndex(l => l.id === selLoc);
    const switcher = $<HTMLButtonElement>('peek-switch');
    switcher.hidden = place.locations.length < 2;
    $('peek-switch-label').textContent = direction;
    $('peek-switch-count').textContent = `${side + 1}/${place.locations.length}`;
    switcher.setAttribute(
      'aria-label',
      tr(
        d.uiLang(),
        `${direction}，第 ${side + 1} 個，共 ${place.locations.length} 個站位。切換至下一站位`,
        `${direction}, side ${side + 1} of ${place.locations.length}. Switch to the next boarding side`,
      ),
    );
    const dropOff = !!place.dropOffOnly;
    $('stoprefresh').hidden = dropOff;
    $('refreshage').hidden = dropOff;
    if (dropOff) {
      // Nobody boards here: no arrivals to wait for, so the body says so and where to board instead (core/drop-off).
      banner.hidden = true;
      $('refreshstatus').hidden = true;
      this.renderAlerts('', selLoc);
      this.renderTabs();
      // Static, so painted once per side and language: a repaint (the display refresh) leaves it and its button's focus alone.
      const key = `${selLoc}|${d.uiLang()}`;
      if (content.querySelector<HTMLElement>('.dropoff-notice')?.dataset.for === key) return;
      content.innerHTML = '';
      const same = () => d.stopSession.place === place && d.stopSession.selLoc === selLoc; // not another stop or side by now
      // Loaded on first use (a chunk of its own), so a rare stop costs the launch bundle nothing; offline without it, the tag alone.
      void import('../../ui/drop-off').then(
        m => {
          if (same()) content.innerHTML = m.dropOffNotice(d.catIndex(), d.mapPlaces(), place, selLoc, d.uiLang());
        },
        () => {
          if (same())
            content.innerHTML = `<div class="dropoff-notice"><p>${esc(tr(d.uiLang(), '此站只能下車，不能上車。', 'Buses stop here only to let riders off.'))}</p></div>`;
        },
      );
      return;
    }
    const view = presentLocation({
      result: d.stopSession.arrivals.result,
      locationId: selLoc,
      now,
      lastError: d.stopSession.arrivals.lastError,
      unchanged: d.stopSession.arrivals.unchanged,
      lang: d.uiLang(),
      departures: d.stopSession.arrivals.departures,
      city: cityOfLocations(d.catIndex(), [selLoc]),
      deviceClock: d.deviceClock(),
      index: d.catIndex(),
      busNearby: a => d.busNearStop(a),
    });
    // 'unchanged' is reported on the single freshness line below, so it never also takes a banner row.
    const notices = view.notices.filter(n => n.kind !== 'unchanged');
    banner.hidden = notices.length === 0;
    banner.className = notices[0]?.kind ?? '';
    d.setText(banner, notices.map(n => n.text).join(' · '));
    const alerts = d.serviceAlertsAt(selLoc, now);
    this.renderAlerts(alerts.html, selLoc);
    if (result && result.sourceUpdatedAt !== null && Number.isFinite(result.sourceUpdatedAt))
      d.observeSourceClock(result.sourceUpdatedAt, now); // a feed stamp AHEAD of this device proves the device clock is behind
    // This side's own clock: on a stop served by both cities, a fresh Taipei feed must not label New Taipei arrivals as fresh.
    const clock = result ? sourceClockText(view.sourceUpdatedAt, now) : null;
    // The only freshness cue is a small label under the refresh button ("1分前"), measured from the source clock. Failures and pauses still get a status row below.
    const age = result ? ageLabel(view.sourceUpdatedAt, now, d.uiLang(), d.deviceClock()) : { text: '', stale: false },
      ageEl = $('refreshage');
    d.setText(ageEl, age.text);
    ageEl.classList.toggle('is-now', !!result && now - (view.sourceUpdatedAt ?? 0) < 60_000);
    if (age.stale) ageEl.dataset.stale = '';
    else delete ageEl.dataset.stale;
    const feedback = refreshStatusText(stopRefresh, now, clock, d.uiLang()),
      quiet = !!stopRefresh && INLINE_PHASES.has(stopRefresh.phase);
    const refreshStatus = $('refreshstatus');
    d.setText(refreshStatus, feedback ?? '');
    refreshStatus.hidden = !feedback;
    refreshStatus.className = quiet ? 'sr' : (stopRefresh?.phase ?? ''); // quiet phases stay in the live region for screen readers but take no visual row
    const refreshButton = $<HTMLButtonElement>('stoprefresh');
    refreshButton.setAttribute('aria-busy', String(stopRefresh?.phase === 'loading'));
    const refreshLabel =
      stopRefresh?.phase === 'loading'
        ? tr(d.uiLang(), '正在更新到站時間', 'Updating arrival times')
        : tr(d.uiLang(), '重新整理到站時間', 'Refresh arrival times');
    // Named by hidden text inside it, which also says the age it shows (ui/button-name; WCAG 2.5.3).
    setButtonName(
      refreshButton,
      age.text ? tr(d.uiLang(), `${refreshLabel}（${age.text}）`, `${refreshLabel} (${age.text})`) : refreshLabel,
    );
    const tiles = this.tiles;
    if (tiles && stopRefresh?.phase === 'error') tiles.asked = false; // ↻ brought no answer: a later poll's does not sort
    let patched: boolean;
    if (result) {
      patched = patchHtml(
        content,
        renderCardsHtml(view, d.uiLang(), alerts.visits, tiles?.order(place.id + selLoc, result, view, lastError)),
        {
          keepClasses: ['dense'],
        },
      );
      this.renderTabs();
    } else
      patched = patchHtml(
        content,
        // Before the first answer, the side's routes as placeholders (features/stop/tiles), which starts the order over; the loading
        // words until its chunk is in, and nothing after a failure.
        tiles?.placeholders(d.catIndex(), selLoc, d.uiLang(), lastError) ??
          `<div class="empty">${lastError ? '' : esc(tr(d.uiLang(), '載入到站時間…', 'Loading arrival times…'))}</div>`,
      );
    d.paintCardRouteLoading();
    // Laying the cards out at the main-state height is a forced layout of every card: only for new cards, or a new side or size, or
    // when a card's name gained or lost its compact form (dense is chosen only when every card has it).
    const fitSide = `${place.id}|${selLoc}|${d.uiLang()}|${d.layoutModel.sheet.sheetPx}|`,
      fitKey = fitSide + content.querySelectorAll('[data-compact]').length;
    // Cards that hold their places (features/stop/tiles) keep their columns.
    if (tiles?.held && !refit && this.fitKey.startsWith(fitSide)) content.querySelector('.buses')?.classList.toggle('dense', this.dense);
    else if (!patched || refit || fitKey !== this.fitKey) {
      this.fitKey = fitKey;
      this.fitCards();
    }
    if (cardSnap) {
      // A row can disappear while the sheet is peeked; the side tabs are display:none there, so the
      // selected side's #peek-switch (same side, same label + count) is its visible control in that layout.
      // Never leave focus on the body: fall back through the strip, the selected side, and the sheet header.
      const restored = restoreFocus(
        content,
        cardSnap,
        () => firstVisible(content.querySelector<HTMLElement>('button.bus') /* a card, not a placeholder */, this.stopSheetFallback()),
        true,
      );
      if (restored && restored.dataset.focusKey !== cardSnap.key && cardSnap.routeText) {
        d.announce(
          tr(
            d.uiLang(),
            `${cardSnap.routeText} 已不在目前到站清單中，焦點已移到下一個可用控制項。`,
            `${cardSnap.routeText} is no longer in the current arrivals list; focus moved to the next available control.`,
          ),
        );
      }
    }
    if (preserveScroll && !patched) {
      $('cards').scrollTop = scrollTop;
      $('cards').scrollLeft = scrollLeft;
    }
    this.restorePendingStopScroll();
    this.updatePeekHint();
    this.focusPendingStop();
  }
  /** The side's service notices (app/service-alerts). Rewritten only when they change, so an open disclosure stays open and focused. */
  private renderAlerts(html: string, locationId: string): void {
    const el = $('stopalerts');
    if (this.alertsHtml !== html || this.alertsLocation !== locationId) {
      // Kept open only on the same side (another stop's strip starts closed), and focus kept on it when it had it.
      const sameSide = this.alertsLocation === locationId,
        wasOpen = sameSide && !!el.querySelector<HTMLDetailsElement>('details')?.open,
        hadFocus = sameSide && el.contains(document.activeElement);
      el.innerHTML = html;
      this.alertsHtml = html;
      this.alertsLocation = locationId;
      const details = el.querySelector<HTMLDetailsElement>('details');
      if (details && wasOpen) details.open = true;
      if (hadFocus) details?.querySelector<HTMLElement>('summary')?.focus({ preventScroll: true });
    }
    el.hidden = !html;
  }
  updatePeekHint(): void {
    const cards = $('cards');
    // The loading placeholder cannot overflow horizontally; measuring it forces the newly opened sheet to lay out.
    $('peek-scroll-hint').hidden =
      !this.d.stopSession.arrivals.result ||
      !$('sheet').classList.contains('is-peek') ||
      cards.scrollWidth - cards.clientWidth - cards.scrollLeft < 2;
  }

  /** Before the open's first frame: slide up from `fromPx` (the sheet's visible height to start at) when there is room to rise. */
  prepareSheetSlide(fromPx: number): void {
    const d = this.d;
    this.endSheetSlide(); // a stop closed mid-rise (closePlaceNow renders no frame that would end it)
    const toPx = drawerHeight(0, d.layoutModel.sizes());
    this.sheetSlide =
      !d.ctl.reduced && typeof $('sheet').animate === 'function' && fromPx > 0 && fromPx < toPx - 8 ? { fromPx, toPx, anim: null } : null;
  }
  /** Once the open's settle has started: run the slide over the same time and curve (the sheet spring from rest: the settle curve). */
  startSheetSlide(): void {
    const s = this.sheetSlide,
      m = this.d.ctl.settleMotion();
    if (!s) return;
    if (!m || m.to !== 0 || this.d.ctl.dragging) return this.endSheetSlide();
    const anim = $('sheet').animate([{ transform: `translateY(${s.toPx - s.fromPx}px)` }, { transform: 'none' }], {
      duration: m.ms,
      easing: settleEasingCss(),
    });
    s.anim = anim;
    anim.onfinish = () => {
      if (this.sheetSlide?.anim === anim) this.sheetSlide = null;
    };
  }
  endSheetSlide(): void {
    this.sheetSlide?.anim?.cancel();
    this.sheetSlide = null;
  }
  /**
   * The sheet height the slide holds; undefined once the settle is over (the frame sets it from p again, the same mid height). The slide
   * starts at its first frame, after the settle's clock (a slow tap on a phone), so it may still be finishing then: it runs out on its own
   * rather than snapping the rest of the way. A drag, or a settle to another detent (a close), ends it at once.
   */
  slideHeight(): number | undefined {
    const s = this.sheetSlide;
    if (!s) return undefined;
    const m = this.d.ctl.settleMotion();
    if (this.d.ctl.dragging || (s.anim && m && m.to !== 0)) {
      this.endSheetSlide();
      return undefined;
    }
    if (!s.anim || m) return s.toPx;
    if (!s.behind) {
      s.behind = true;
      const left = (s.anim.effect?.getComputedTiming().duration as number) - Number(s.anim.currentTime ?? 0);
      if (left > 0) this.d.tlog('SHEET open slide behind its settle', undefined, { ms: Math.round(left) }); // perf builds: how late its first frame was
    }
    return undefined;
  }
}
