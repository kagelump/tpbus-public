// features/search/controller (moved from ui/search-controller.ts in step 6.3): the search box and its results list (#q, #results):
// typing, the input debounce, rendering hits, keyboard navigation and the loading state. Navigation stays with the caller: entering
// Search as a destination, choosing a hit and Escape past the closed list are callbacks, so this module never reads or writes the
// navigation stack.
import './places.css';
import type { Analytics, AnalyticsEvent } from '../../analytics';
import { search, startsWithQuery, type SearchHit, type SearchIndex, type SearchOptions } from '../../core/search';
import { type Lang, tr } from '../../core/i18n';
import { noPlacesRowHtml, renderSearchResultsHtml, searchResultsStatus, type WalkMinutesFor } from '../../ui/search';
import { focusControl, snapshotFocus, restoreFocus, isImeKey, composingIn, type Composing } from '../../ui/focus';
import type { PlaceListHtml } from './place-list';
import { MAX_PLACE_ROWS, namedPlace, placeNote, placeSectionHtml, type PlaceRow, type PlaceState } from './places';

/** Place search inside the search box (features/search/places): which queries it answers, its rows, and choosing one. */
export interface SearchPlacesDeps {
  /** Whether this query searches places too (not route-shaped, long enough). */
  wants(q: string): boolean;
  state(): PlaceState | 'idle';
  /** Start loading the place data (the first place search). */
  ensure(): void;
  rows(q: string): PlaceRow[];
  /** The rows, drawn; `lead`: the first is the one the query names, drawn apart. */
  html(rows: readonly PlaceRow[], lead: boolean): PlaceListHtml;
  /** Load house numbers the query is waiting for; true when any loaded or failed. */
  refine(q: string): Promise<boolean>;
  /** Load again what failed to. */
  retry(): void;
  choose(row: PlaceRow): void;
}

/** MRT stations inside the search box (features/metro, its own chunk): a section of station rows, and choosing one. */
export interface SearchMetroDeps {
  /** The stations section for `q` (rows `data-m`), or null for none (not a station-shaped query, or the stations still loading: the
   *  owner calls `placesChanged` when they arrive). `at`: where the section goes among the bus results: first (a station's name is or
   *  starts with the query), after the ones whose name does (a station's name holds every typed word), or last. */
  section(q: string): { html: string; count: number; at: MetroSectionAt } | null;
  /** The `i`th row of the last section was chosen. */
  choose(i: number): void;
  /** Its directions button. */
  plan(i: number): void;
}

export type MetroSectionAt = 'first' | 'near' | 'last';

/** Typing settles for this long before the results are rebuilt. */
export const SEARCH_INPUT_DEBOUNCE_MS = 90;

type AttemptMode = 'text' | 'route_keypad';
type SearchEnded = Extract<AnalyticsEvent, { name: 'search_ended' }>['properties'];
/** One search attempt, from its first input to a choice or dismissal: sent as one `search_ended`. */
interface Attempt {
  mode: AttemptMode;
  /** What the list showed last: hits, nothing, or still loading (the stop data, or places with no stop hits). */
  last: SearchEnded['last'];
  sawEmpty: boolean;
  /** The stop data was still loading when the list last drew: a dismissal then is `unavailable`, not `abandoned`. */
  noStops: boolean;
}
const rankBucket = (index: number): SearchEnded['rank'] => (index < 1 ? '1' : index < 3 ? '2_3' : '4_plus');

export interface SearchControllerDeps {
  /** Optional until the app composition root has an approved analytics policy. */
  analytics?: Analytics;
  input: HTMLInputElement;
  results: HTMLElement;
  /** Polite live region announcing the result count. */
  status: HTMLElement;
  index(): SearchIndex;
  lang(): Lang;
  dataLoaded(): boolean;
  /** Resolves once the stop data is in; a query typed before then is searched when it does. */
  dataReady: Promise<unknown>;
  /** Stops to mark on the map for the shown hits; null clears the marks. */
  setMapContext(placeIds: string[] | null): void;
  /** The results list opened: it is a consumable Back target. */
  onOpen(): void;
  /** Hits for a non-empty query were shown: record Search as a destination (or update the current one). */
  enterNavigation(): void;
  choose(hit: SearchHit): void;
  /** A stop row's directions button: plan a trip to it, or from it. Null, or no answer: rows have none (while riding). */
  planTo?(): ((hit: SearchHit & { kind: 'place' }) => void) | null;
  /** That button's name, when it is not the usual one. */
  planLabel?(placeId: string): string;
  /** Escape in the input (focusInput false) or the list (true). The caller decides between ride search, dismissing and Back. */
  escape(focusInput: boolean): void;
  /** The results list scrolled. */
  onScroll(): void;
  /** Ranking options for the current input (the bus route keypad puts routes first and boosts nearby ones). */
  options?(): SearchOptions;
  /** The overlay closed for a destination elsewhere (closeTransient). */
  onClose?(): void;
  /** Minutes on foot to each hit (from the search session's fix), or null for none. */
  walkMinutes?: WalkMinutesFor;
  /** Other cities' routes are still loading (services/sched-regions): a query with no result says only that. */
  regionsLoading?(): boolean;
  /** Places and addresses cannot be searched where the map is (core/city-gaps). */
  noPlacesHere?(): boolean;
  /** Elements beside the input whose focus keeps search engaged (the search box's buttons, the bus route keypad). */
  focusScope?: readonly HTMLElement[];
  /** ✕ in the search box: empties the query and keeps typing. */
  clearButton?: HTMLButtonElement;
  /** ‹ in the search box: leaves search for where it was opened from. */
  backButton?: HTMLButtonElement;
  /** ‹ was pressed. */
  exit?(): void;
  /** ✕ emptied the query. */
  onCleared?(): void;
  /** Places: the one the query names among the first rows, the others in their own section after the bus results; absent: buses only. */
  places?: SearchPlacesDeps;
  /** MRT stations as their own section; absent: none. */
  metro?: SearchMetroDeps;
  /** Search became engaged or idle, or the box gained or lost its text: the caller lays out the full-screen panel, ⋯/✕ and the keypad. */
  onEngagedChange?(engaged: boolean, hasText: boolean): void;
}

export class SearchController {
  hits: SearchHit[] = [];
  placeRows: PlaceRow[] = [];
  /** Station rows the list shows now. */
  private metroCount = 0;
  private tm: ReturnType<typeof setTimeout> | undefined;
  private attempt: Attempt | undefined;
  private composing: Composing = 0;
  /** The text the list was last drawn for while an input method composed it. */
  private drawn: string | null = null;
  /** The query 再試一次 was tapped for, until its failed line is back or the rider scrolls. */
  private retriedFor = '';
  /** How the list was first ordered for its query. Places that arrive later join below it: no row moves from under a finger or the focus. */
  private order = { key: '', byName: false, lead: '' };
  private seen = { engaged: false, hasText: false };
  constructor(private d: SearchControllerDeps) {
    const { input, results } = d;
    const searchIn = (ms: number) => {
      clearTimeout(this.tm);
      this.tm = setTimeout(() => {
        // Composed text begins its attempt here, not as it changes: at a commit WebKit empties the box and fills it again.
        if (this.composing < 2) this.queryEdited();
        this.show();
      }, ms);
    };
    input.addEventListener('input', event => {
      this.composing = composingIn(event);
      if (!this.composing) this.queryEdited();
      searchIn(this.composing ? 300 : SEARCH_INPUT_DEBOUNCE_MS);
      this.syncEngaged();
    });
    // The committed character: Chrome and Android WebView send no input event after compositionend, so search here.
    input.addEventListener('compositionend', () => {
      this.composing = 0;
      clearTimeout(this.tm);
      // Leaving search (‹, a chosen row) can be what ended it: once that is through, search is no longer engaged, and stays closed.
      queueMicrotask(() => {
        if (!this.engaged) return;
        this.queryEdited();
        // A list already drawn for this text stays: TalkBack may be reading a row of it.
        if (input.value.trim() !== this.drawn) searchIn(SEARCH_INPUT_DEBOUNCE_MS);
      });
    });
    // Engagement follows focus: wait for it to land (a key that re-renders under focus moves it within the keypad).
    document.addEventListener('focusin', () => this.syncEngaged());
    document.addEventListener('focusout', () => queueMicrotask(() => this.syncEngaged()));
    const { clearButton, backButton } = d;
    // ✕ and ‹ never take focus from the box on the press: ✕ goes on typing, and ‹ must still be there (search still engaged) when the
    // release lands, since losing focus with an empty query would end search under the finger.
    for (const btn of [clearButton, backButton])
      for (const t of ['pointerdown', 'mousedown'] as const) btn?.addEventListener(t, e => e.preventDefault());
    clearButton?.addEventListener('click', () => this.clear());
    backButton?.addEventListener('click', () => d.exit?.());
    input.addEventListener('focus', () => this.show());
    input.addEventListener('keydown', e => {
      if (isImeKey(e)) return; // the key is the input method's (choosing a candidate): it must not open a result or leave Search
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        clearTimeout(this.tm);
        this.show();
        results.querySelector<HTMLElement>('.search-hit')?.focus();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        clearTimeout(this.tm);
        this.show();
        // The first row on screen (a station's when its section leads, a place's when there is no bus result).
        results.querySelector<HTMLButtonElement>('.search-hit')?.click();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        d.escape(false);
      }
    });
    results.addEventListener('keydown', e => {
      const buttons = [...results.querySelectorAll<HTMLButtonElement>('.search-hit')];
      // From a row's directions button too: its row's place in the list.
      const i = buttons.findIndex(b => b.closest('li')!.contains(document.activeElement));
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Home' || e.key === 'End') {
        e.preventDefault();
        if (!buttons.length) return;
        const next =
          e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? buttons.length - 1
              : e.key === 'ArrowDown'
                ? (i + 1) % buttons.length
                : i <= 0
                  ? buttons.length - 1
                  : i - 1;
        buttons[next]!.focus();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        d.escape(true);
      }
    });
    // Scrolling the results is incidental state, not a new destination: the caller keeps the current search frame current.
    results.addEventListener('scroll', () => d.onScroll(), { passive: true });
    // a rider who scrolls on after 再試一次 is reading: the list stays where they put it
    for (const ev of ['touchmove', 'wheel']) results.addEventListener(ev, () => (this.retriedFor = ''), { passive: true });
    // 再試一次 leaves focus (and the keyboard) in the box: the button goes with the redraw.
    results.addEventListener('mousedown', e => isRetry(e) && e.preventDefault());
    results.addEventListener('click', e => {
      if (isRetry(e)) {
        if (results.contains(document.activeElement)) focusControl(input, false); // pressed from a keyboard
        this.retriedFor = input.value.trim();
        d.places?.retry();
        return this.render();
      }
      const hit = (e.target as HTMLElement).closest('.search-hit, .hit-go');
      const btn = hit?.closest('li')?.querySelector<HTMLButtonElement>('.search-hit');
      if (!btn) return;
      const go = hit!.matches('.hit-go');
      // Ranks count rows as drawn.
      const rank = rankBucket([...results.querySelectorAll('.search-hit')].indexOf(btn));
      if (btn.dataset.m !== undefined) {
        this.endAttempt('chose', 'metro', rank);
        d.metro?.[go ? 'plan' : 'choose'](+btn.dataset.m);
        return;
      }
      if (btn.dataset.p !== undefined) {
        const r = this.placeRows[+btn.dataset.p];
        if (r && !r.pending) {
          this.endAttempt('chose', 'place', rank);
          d.places?.choose(r);
        }
        return;
      }
      const h = btn.dataset.i !== undefined ? this.hits[+btn.dataset.i] : undefined;
      if (!h) return;
      // The search attempt ends before navigation closes the overlay.
      this.endAttempt('chose', h.kind === 'route' ? 'route' : 'stop', rank);
      if (go && h.kind === 'place') d.planTo?.()?.(h);
      else d.choose(h);
    });
  }
  /** The on-screen route keypad changes the value without an input event. */
  showFromKeypad() {
    this.cancelPending();
    this.composing = 0;
    this.queryEdited('route_keypad');
    this.show();
  }
  private queryEdited(mode: AttemptMode = 'text') {
    if (!this.d.analytics) return;
    if (!this.d.input.value.trim()) {
      this.abandonAttempt();
    } else if (!this.attempt) {
      this.attempt = { mode, last: 'none', sawEmpty: false, noStops: false };
    }
  }
  private abandonAttempt() {
    this.endAttempt(this.attempt?.noStops ? 'unavailable' : 'abandoned', 'none', 'none');
  }
  /** Sends the attempt's one `search_ended`; nothing when no attempt is open (a choice already ended it). */
  private endAttempt(outcome: SearchEnded['outcome'], chosen: SearchEnded['chosen'], rank: SearchEnded['rank']) {
    const attempt = this.attempt;
    this.attempt = undefined;
    if (attempt)
      this.d.analytics?.track({
        name: 'search_ended',
        properties: { mode: attempt.mode, outcome, chosen, rank, last: attempt.last, saw_empty: attempt.sawEmpty ? 'yes' : 'no' },
      });
  }
  get isOpen() {
    return !this.d.results.hidden;
  }
  /** Search is in use: the results are up, or focus is in the box or one of its controls (the keypad's keys included). */
  get engaged(): boolean {
    if (!this.d.results.hidden) return true;
    const a = document.activeElement;
    // The box's directions button is not search: it goes as search opens, and would leave from under the finger that focused it.
    if (!a || a === document.body || a.id === 'q-plan') return false;
    return a === this.d.input || !!this.d.focusScope?.some(el => el.contains(a));
  }
  /** Tell the caller when engagement or the box's emptiness changed. */
  syncEngaged() {
    const now = { engaged: this.engaged, hasText: this.d.input.value !== '' };
    if (now.engaged === this.seen.engaged && now.hasText === this.seen.hasText) return;
    this.seen = now;
    this.d.onEngagedChange?.(now.engaged, now.hasText);
  }
  /** ✕: empty the query and keep focus in the box, as the system clear button does. */
  clear() {
    clearTimeout(this.tm);
    const input = this.d.input;
    input.value = '';
    if (document.activeElement !== input) input.focus({ preventScroll: true });
    // Listeners that follow the text (the keypad's keys, the caret) hear about it as they would a typed change.
    input.dispatchEvent(new Event('input', { bubbles: true }));
    clearTimeout(this.tm);
    this.render();
    this.d.onCleared?.();
    this.syncEngaged();
  }
  /** Drop a pending debounced search (a destination change or Escape must not let it reopen the list). */
  cancelPending() {
    clearTimeout(this.tm);
  }
  setOpen(open: boolean) {
    this.d.results.hidden = !open;
    if (!open) {
      this.drawn = null;
      clearTimeout(this.tm); // a tap on the map just after typing: the pending search must not reopen the list
      this.abandonAttempt();
      this.d.setMapContext(null);
    }
    if (open) this.d.onOpen();
    this.syncEngaged();
  }
  /** Escape dismisses the results overlay first; once it is closed, Escape follows the normal Back transition. */
  dismiss(focusInput = false): boolean {
    clearTimeout(this.tm); // Escape inside the input debounce must not let the pending search reopen the list
    if (this.d.results.hidden) {
      this.abandonAttempt();
      return false;
    }
    // Focus first: the input's focus listener rebuilds/reopens the list, so close afterwards.
    if (focusInput) focusControl(this.d.input, false);
    this.setOpen(false);
    setText(this.d.status, '');
    return true;
  }
  /** A non-search destination must close the transient overlay and cancel its pending input debounce. */
  closeTransient() {
    clearTimeout(this.tm);
    this.setOpen(false);
    setText(this.d.status, '');
    this.d.onClose?.();
  }
  /** Render the current query without changing the navigation destination (used by history restore too). */
  render() {
    const { input, results, status } = this.d,
      lang = this.d.lang();
    const q = input.value.trim();
    if (!q) {
      this.hits = [];
      this.setOpen(false);
      setText(status, '');
      return;
    }
    const snap = snapshotFocus(results);
    const options = this.d.options?.();
    this.hits = search(this.d.index(), q, 20, lang, options);
    this.setOpen(true);
    // Places: loaded on the first place search; bus results never wait for them.
    const places = this.d.places?.wants(q) ? this.d.places : undefined;
    let placeState: PlaceState | null = null;
    this.placeRows = [];
    if (places) {
      if (places.state() === 'idle') places.ensure();
      const st = places.state();
      placeState = st === 'idle' ? 'loading' : st;
      if (st === 'ready') {
        this.placeRows = places.rows(q);
        void places.refine(q).then(changed => {
          if (changed && this.d.input.value.trim() === q) this.placesChanged(); // never reopens a list closed since (a stop was chosen)
        });
      }
    }
    // MRT stations: their own section, among or after the buses (`at`).
    const metro = this.d.metro?.section(q) ?? null;
    this.metroCount = metro?.count ?? 0;
    // Typed as a name (not on the route keypad), and a station or a place has it: those first, then stops, then routes.
    // (The place data's own entry for a station is not said twice: its MRT row is there.)
    const byStation = metro?.at === 'first';
    const stops = this.hits.filter(h => h.kind === 'place');
    const typed = !options?.routesFirst && !!places;
    const key = JSON.stringify([q, lang, typed]);
    let named = -1;
    if (key === this.order.key) named = this.order.lead ? this.placeRows.findIndex(r => r.key === this.order.lead) : -1;
    else {
      if (typed) named = namedPlace(this.placeRows, q, byStation);
      this.order = { key, byName: named >= 0 || (typed && byStation), lead: this.placeRows[named]?.key ?? '' };
    }
    const lead = named >= 0;
    if (lead) this.placeRows.unshift(...this.placeRows.splice(named, 1));
    const byName = this.order.byName;
    if (byName) this.hits = [...stops, ...this.hits.filter(h => h.kind === 'route')];
    const list = places?.html(this.placeRows, lead);
    const placeHtml = placeState ? placeSectionHtml(placeState, list!.rest, lang) : '';
    const none = {
      q,
      loading: !!this.d.regionsLoading?.(),
      noPlaces: placeState === 'ready' && !!this.d.noPlacesHere?.(),
    };
    /** Why places, or an address's house numbers, are missing from the list. */
    const problem = placeState === 'failed' || this.placeRows.some(r => r.numbers === 'failed') ? placeNote(lang, placeState!) : '';
    /** The places are not in: with no other match, that is what the list says, not "no match". */
    const unread = placeState === 'loading' || (placeState === 'failed' && !none.loading);
    const near = (byName ? stops : this.hits).map(startsWithQuery).lastIndexOf(true) + 1;
    const metroRows = metro && { html: metro.html, at: metro.at === 'first' ? 0 : metro.at === 'near' ? near : this.hits.length };
    const leadRow = lead && { html: list!.lead, at: 0 };
    const among = (byStation ? [metroRows, leadRow] : [leadRow, metroRows]).filter(x => !!x);
    if (this.hits.length)
      results.innerHTML = renderSearchResultsHtml(this.hits, lang, this.d.walkMinutes, none, {
        among,
        places: placeHtml,
        credit: list?.credit,
        directions: this.d.planTo?.() ? id => this.d.planLabel?.(id) ?? '' : null,
      });
    else {
      // No bus result: show the places and stations alone (or the places' loading or failed line) rather than "no match"; under places or
      // stations, still that other cities are loading. That one line goes under the matches there are, so they do not move when it goes.
      const line =
        unread || (!none.loading && (this.placeRows.length || this.metroCount)) ? '' : renderSearchResultsHtml([], lang, undefined, none);
      const matched = this.placeRows.length > 0 || this.metroCount > 0;
      const far = none.noPlaces && matched && !none.loading ? noPlacesRowHtml(lang) : '';
      results.innerHTML = among.map(g => g.html).join('') + far + placeHtml + line + (list?.credit ?? '');
    }
    this.d.setMapContext(this.hits.flatMap(h => (h.kind === 'place' ? [h.placeId] : [])));
    setText(
      status,
      unread && !this.hits.length && !this.metroCount
        ? placeNote(lang, placeState!)
        : searchResultsStatus(this.hits, lang, Math.min(this.placeRows.length, MAX_PLACE_ROWS), this.metroCount, none) +
            (problem && tr(lang, '。', '. ') + problem),
    );
    // The loading line is shorter than the failed one: a list scrolled to its end would show only part of it.
    const again = results.querySelector('.place-retry');
    if (again && q === this.retriedFor) {
      this.retriedFor = '';
      again.closest('li')!.scrollIntoView({ block: 'nearest' });
    }
    if (snap) restoreFocus(results, snap, () => results.querySelector<HTMLElement>('.search-hit'), true);
    this.drawn = this.composing ? q : null;
    // The attempt's outcome follows what the list settled on; half a character never shows here (show() waits).
    const attempt = this.attempt;
    if (attempt) {
      const shown = this.hits.length > 0 || this.placeRows.length > 0 || this.metroCount > 0;
      attempt.last = shown ? 'results' : placeState === 'loading' ? 'loading' : 'empty';
      attempt.noStops = false;
      if (attempt.last === 'empty') attempt.sawEmpty = true;
    }
  }
  /** The place data arrived or failed: redraw an open list. */
  placesChanged() {
    if (!this.d.results.hidden && this.d.input.value.trim() && this.composing < 2) this.render();
  }
  /** Render the query and, when it has hits to show, enter Search as a destination. */
  show() {
    const { input, results, status } = this.d,
      lang = this.d.lang();
    if (!this.d.dataLoaded() && input.value.trim()) {
      // Typed before the stop data arrived: say so, and search as soon as it is in.
      this.setOpen(true);
      results.innerHTML = `<li class="search-loading"><span role="status">${tr(lang, '載入站牌資料中…', 'Loading stops…')}</span></li>`;
      setText(status, tr(lang, '載入站牌資料中', 'Loading stops'));
      if (this.attempt) {
        this.attempt.last = 'loading';
        this.attempt.noStops = true;
      }
      void this.d.dataReady.then(() => {
        if (!results.hidden && input.value.trim()) this.show(); // never reopens a list closed while it loaded
      });
      return;
    }
    if (!this.d.dataLoaded()) return;
    // Mid-character (Zhuyin, Pinyin, handwriting): keep the last results; the committed character searches.
    if (this.composing > 1) return;
    this.render();
    this.d.enterNavigation();
  }
}

/** Only touch a live region when its text really changes, so rerenders do not repeat it. */
function setText(el: HTMLElement, text: string) {
  if (el.textContent !== text) el.textContent = text;
}

/** On a failed line's 再試一次. */
const isRetry = (e: Event) => !!(e.target as HTMLElement).closest('.place-retry');
