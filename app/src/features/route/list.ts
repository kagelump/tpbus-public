// features/route/list: the route sheet's stop list as the person scrolls, reveals and focuses it (Phase 2 step 2.5, the list cluster).
// The list scrolls on its own inside the sheet, and has no layout box at peek, so everything here waits for a settled non-peek detent:
// a fresh entry's reveal of your stop, the restore of the offset and row focus that Back (or a rerender at peek) left, a marker's reveal
// of its row in the top third, the row focus a lowered sheet took away, and keeping a focused row inside the list.
//
// Moved from main.ts without changing what runs when (recorded in the plan row). bootstrap.ts keeps the sheet's frame handler and calls
// `peekChanged` and `settled` from it, writes the parked work through the methods below, and passes the router and sheet reads in
// `RouteListDeps`.

import type { Scheduler } from '../../ports';
import type { RouteSyncResult } from '../../core/route-sync';
import { byFocusKey, firstVisible, focusControl } from '../../ui/focus';

/** A marker's reveal of its row (core/route-sync's scroll command). */
export type MarkerReveal = RouteSyncResult['scrollCmd'];
/** A fresh route entry that opened at peek waits for the person to raise the sheet instead of polling frames. */
export interface PendingEntryReveal {
  epoch: number;
  routeId: string;
  occurrence: number | null;
  frameScrollTop: number;
}
/** Back to a peek route (or a rerender at peek) restores its offset and row focus on the first settled non-peek frame. */
export interface PendingRestore {
  epoch: number;
  routeId: string;
  key: string | null;
  scrollTop: number;
}
/** Row focus a lowered sheet moved to a visible control, given back once it is raised. */
export interface PendingFocus {
  routeId: string;
  key: string;
  fallbackKey: string;
  epoch: number;
}

export interface RouteListDeps {
  /** #route-sheet. */
  scope(): HTMLElement;
  /** The sheet is at peek (`#sheet.is-peek`). */
  peek(): boolean;
  /** The navigation epoch. */
  epoch(): number;
  /** The mounted route's id: the route screen is mounted and its frame is current; else null. */
  mountedRoute(): string | null;
  /** The current history entry's route id when it is a route; else null. */
  navRoute(): string | null;
  /** Write the list's offset to the route frame (core/route-sync `list-scroll`). */
  listScrolled(top: number): void;
  /** The next scroll event is the app's (features/route/arrivals). */
  noteProgrammaticScroll(): void;
  /** The sheet is settling or being dragged. */
  settling(): boolean;
  dragging(): boolean;
  scheduler: Scheduler;
}

export class RouteListController {
  entryReveal: PendingEntryReveal | null = null;
  restoreAtExpand: PendingRestore | null = null;
  markerReveal: MarkerReveal;
  pendingFocus: PendingFocus | null = null;
  /** Focus a raise moved off the body (a lost-focus fallback) during this navigation: a fresh entry's own focus still wins over it. */
  private lostAt: { epoch: number; key: string } | null = null;
  /** Back restores the saved list offset first; do not let the settled-focus guard scroll it away once. */
  suppressEnsureOnce = false;
  /** Test/diagnostic counters: prove a parked-peek entry is not retried every frame. */
  entryRevealTicks = 0;
  revealTicks = 0;
  restoreTicks = 0;
  private markerScrollList: HTMLElement | null = null;

  constructor(private readonly d: RouteListDeps) {}

  /**
   * Whether `active` holds focus only because a raise moved lost focus there in navigation `epoch` (the same logical control, by its
   * focus key: a rerender replaces the element). A fresh entry's focus (its heading) then still applies: the sheet re-rendering during
   * the entry can drop focus to the body, and the raise's fallback must not stand in for the entry focus.
   */
  isLostFallback(epoch: number, active: Element | null): boolean {
    const f = this.lostAt;
    return !!f && f.epoch === epoch && active instanceof HTMLElement && active.dataset.focusKey === f.key;
  }

  list(): HTMLElement | null {
    return this.d.scope().querySelector<HTMLElement>('.rd-stops');
  }
  /** A hidden/peek route list has no layout box and reports scrollTop 0; never treat that as a user offset. */
  liveScroll(): number | undefined {
    const list = this.list();
    if (!list || !list.isConnected || list.clientHeight <= 0 || list.getClientRects().length === 0) return undefined;
    return list.scrollTop;
  }
  /** Drop the parked entry reveal and restore (an unmount, a missing route, a new mount). */
  clearParked() {
    this.entryReveal = null;
    this.restoreAtExpand = null;
  }
  /** Complete a deferred fresh-entry context reveal once the sheet has a usable non-peek list. */
  revealPendingEntry(allowLayoutRetry = true) {
    const pending = this.entryReveal;
    if (!pending) return;
    this.revealTicks++;
    if (pending.epoch !== this.d.epoch() || this.d.mountedRoute() !== pending.routeId) {
      this.entryReveal = null;
      return;
    }
    if (this.d.peek()) return;
    const list = this.list();
    if (!list) {
      this.entryReveal = null;
      return;
    }
    if (list.clientHeight <= 0) {
      if (allowLayoutRetry) {
        const token = pending;
        this.d.scheduler.frame(() => {
          if (this.entryReveal !== token) return;
          this.revealPendingEntry(false);
        });
      } else this.entryReveal = null;
      return;
    }
    if (this.entryReveal !== pending) return;
    this.entryReveal = null;
    const userMoved = Math.abs(list.scrollTop - pending.frameScrollTop) > 2;
    if (userMoved) return;
    if (pending.occurrence !== null) this.scrollOccurrenceIntoView(pending.occurrence);
    else {
      this.d.noteProgrammaticScroll();
      list.scrollTop = pending.frameScrollTop;
    }
  }
  /** Restore a saved row focus/scroll after Back landed on peek and the user expanded. */
  restorePendingAtExpand(allowLayoutRetry = true) {
    const pending = this.restoreAtExpand;
    if (!pending) return;
    this.restoreTicks++;
    if (pending.epoch !== this.d.epoch() || this.d.mountedRoute() !== pending.routeId) {
      this.restoreAtExpand = null;
      return;
    }
    if (this.d.peek()) return;
    const list = this.list();
    if (!list) {
      this.restoreAtExpand = null;
      return;
    }
    if (list.clientHeight <= 0) {
      if (allowLayoutRetry) {
        const token = pending;
        this.d.scheduler.frame(() => {
          if (this.restoreAtExpand !== token) return;
          this.restorePendingAtExpand(false);
        });
      } else this.restoreAtExpand = null;
      return;
    }
    if (this.restoreAtExpand !== pending) return;
    this.restoreAtExpand = null;
    const max = Math.max(0, list.scrollHeight - list.clientHeight);
    this.d.noteProgrammaticScroll();
    list.scrollTop = Math.max(0, Math.min(max, pending.scrollTop));
    this.syncScroll(list.scrollTop);
    const row = pending.key ? byFocusKey(this.d.scope(), pending.key) : null;
    const lr = list.getBoundingClientRect(),
      rr = row?.getBoundingClientRect();
    const rowVisible = !!row && !!rr && rr.height > 0 && rr.top >= lr.top - 1 && rr.bottom <= lr.bottom + 1;
    if (rowVisible) focusControl(row, true);
    else if (pending.key) focusControl(this.d.scope().querySelector<HTMLElement>('#rd-title'), true);
  }
  /** Move the list from code (`move`): the arrivals don't take it for the rider's scroll, and the route keeps the new offset. */
  moveList(move: () => void) {
    this.d.noteProgrammaticScroll();
    move();
    const list = this.list();
    if (list) this.syncScroll(list.scrollTop);
  }
  /** Persist a programmatic route-list scroll immediately so Back/refresh cannot resurrect a stale offset. */
  syncScroll(top: number) {
    if (this.d.navRoute() === null) return;
    this.list()?.toggleAttribute('data-at-top', top <= 0);
    this.d.listScrolled(top);
  }
  stopMarkerScroll() {
    if (this.markerScrollList?.isConnected) {
      this.d.noteProgrammaticScroll();
      this.markerScrollList.scrollTo({ top: this.markerScrollList.scrollTop, behavior: 'auto' });
    }
    this.markerScrollList = null;
  }
  cancelPending(clearFocus = false) {
    this.entryReveal = null;
    this.restoreAtExpand = null;
    this.markerReveal = undefined;
    this.stopMarkerScroll();
    if (clearFocus) this.pendingFocus = null;
  }
  /** Marker selection scrolls to the top third after the final sheet height is available; a reveal retained from a peek tap waits here
   *  until the sheet settles away from peek. */
  revealMarker() {
    const cmd = this.markerReveal;
    if (!cmd || this.d.settling() || this.d.dragging() || this.d.peek()) return;
    const list = this.list();
    const row = list?.querySelector<HTMLElement>(`.rd-stop[data-occurrence="${cmd.occurrence}"]`);
    if (!list || !row || list.clientHeight <= 0) return;
    this.markerReveal = undefined;
    const lr = list.getBoundingClientRect(),
      rr = row.getBoundingClientRect();
    const offset = Math.max(0, Math.min(lr.height / 3, lr.height - rr.height));
    const top = Math.max(0, Math.min(list.scrollHeight - list.clientHeight, list.scrollTop + rr.top - lr.top - offset));
    this.d.noteProgrammaticScroll();
    list.scrollTo({ top, behavior: cmd.behavior });
    if (cmd.behavior === 'smooth') this.markerScrollList = list;
    this.syncScroll(list.scrollTop);
  }
  /** Bring a fresh route's selected/context occurrence into its independently scrollable list viewport. */
  scrollOccurrenceIntoView(occurrence: number) {
    const list = this.list();
    if (!list || list.clientHeight <= 0) return;
    const row = list.querySelector<HTMLElement>(`.rd-stop[data-occurrence="${occurrence}"]`);
    if (!row) return;
    const lr = list.getBoundingClientRect(),
      rr = row.getBoundingClientRect();
    // Keep the row near the top third when there is room, but never reserve more space than remains
    // below it: a compact sheet must still fully contain the selected/context row.
    const roomBelowRow = Math.max(0, Math.floor(lr.height - rr.height - 2));
    const topOffset = Math.min(roomBelowRow, Math.max(0, Math.min(64, Math.round(lr.height * 0.2))));
    if (rr.top < lr.top + topOffset - 2 || rr.bottom > lr.bottom - 2) {
      const desired = list.scrollTop + rr.top - lr.top - topOffset;
      const max = Math.max(0, list.scrollHeight - list.clientHeight);
      this.d.noteProgrammaticScroll();
      list.scrollTop = Math.max(0, Math.min(max, desired));
    }
    this.syncScroll(list.scrollTop);
  }
  /**
   * A settled non-peek route detent (including full→half) can clip the focused row even though it is
   * still the active element. Scroll that occurrence back into the list and keep the saved offset
   * coherent; if the row cannot fit, move focus to a visible route control instead. Called only at a
   * settled detent, never per animation frame, so focus does not churn.
   */
  ensureSettledRowFocus() {
    const focused = document.activeElement;
    if (!(focused instanceof HTMLElement) || !focused.closest('#route-sheet .rd-stops') || !focused.dataset.focusKey) return;
    const list = this.list();
    if (!list) return;
    const inside = () => {
      const lr = list.getBoundingClientRect(),
        rr = focused.getBoundingClientRect();
      return focused.getClientRects().length > 0 && rr.height > 0 && rr.top >= lr.top - 1 && rr.bottom <= lr.bottom + 1;
    };
    if (inside()) return;
    const occurrence = Number(focused.dataset.occurrence);
    if (Number.isFinite(occurrence)) this.scrollOccurrenceIntoView(occurrence);
    if (inside()) return;
    const scope = this.d.scope();
    focusControl(
      firstVisible(scope.querySelector<HTMLElement>('.rd-head .rd-back'), scope.querySelector<HTMLElement>('.rd-stop:not([disabled])')),
      false,
    );
  }
  /**
   * The sheet crossed into or out of peek with the route current. Raised: focus lost to the body or a control the peek layout hid goes
   * to a visible route control. Lowered: a focused control that no longer intersects the list or the peek viewport (peek hides the
   * direction buttons and clips most rows) moves to a visible one, and its key is kept to give back on the raise. `focused` is the
   * route-sheet control with a focus key that had focus before the peek classes changed.
   */
  peekChanged(isPeek: boolean, focused: HTMLElement | null) {
    const scope = this.d.scope();
    if (!isPeek) {
      const active = document.activeElement;
      const lost =
        !active ||
        active === document.body ||
        active === document.documentElement ||
        (scope.contains(active) && active instanceof HTMLElement && active.getClientRects().length === 0);
      if (lost) {
        const to = firstVisible(
          scope.querySelector<HTMLElement>('.rd-head .rd-back'),
          scope.querySelector<HTMLElement>('.rd-stop:not([disabled])'),
        );
        if (focusControl(to, false) && to?.dataset.focusKey) this.lostAt = { epoch: this.d.epoch(), key: to.dataset.focusKey };
      }
      return;
    }
    if (!focused) return;
    const fr = focused.getBoundingClientRect(),
      listRect = this.list()?.getBoundingClientRect();
    const visible =
      focused.getClientRects().length > 0 &&
      fr.height > 0 &&
      (!listRect || focused.closest('.rd-head, .rd-no-sequence') !== null || (fr.bottom > listRect.top && fr.top < listRect.bottom));
    if (visible) return;
    const fallback = firstVisible(scope.querySelector<HTMLElement>('.rd-head .rd-back'), scope.querySelector<HTMLElement>('#rd-title'));
    if (fallback && focusControl(fallback, false)) {
      this.pendingFocus = {
        routeId: this.d.navRoute()!,
        key: focused.dataset.focusKey!,
        fallbackKey: fallback.dataset.focusKey ?? '',
        epoch: this.d.epoch(),
      };
    }
  }
  /**
   * The sheet is at rest away from peek with the route current and no card motion: keep a focused row in the list (unless Back's restore
   * or a marker's reveal goes first), finish the parked reveals and restore, then give back the row focus a lowered sheet took.
   */
  settled(cameraMoving: boolean) {
    if (this.suppressEnsureOnce || this.markerReveal) this.suppressEnsureOnce = false;
    else if (!cameraMoving) this.ensureSettledRowFocus();
    this.revealPendingEntry();
    this.restorePendingAtExpand();
    this.revealMarker();
    if (!this.pendingFocus) return;
    const pending = this.pendingFocus;
    this.pendingFocus = null;
    if (pending.epoch !== this.d.epoch() || pending.routeId !== this.d.navRoute()) return;
    const focused = document.activeElement;
    const onFallback =
      focused instanceof HTMLElement &&
      (focused.dataset.focusKey === pending.fallbackKey || focused === document.body || focused === document.documentElement);
    if (!onFallback) return;
    this.d.scheduler.frame(() =>
      this.d.scheduler.frame(() => {
        if (this.d.mountedRoute() !== pending.routeId || this.d.peek()) return;
        const target = byFocusKey(this.d.scope(), pending.key);
        if (!target) return;
        focusControl(target, false);
        const occurrence = Number(target.dataset.occurrence);
        if (Number.isFinite(occurrence)) this.scrollOccurrenceIntoView(occurrence);
      }),
    );
  }
}
