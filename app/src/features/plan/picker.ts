// features/plan/picker: choosing one end of a trip (trip setup design 2.1). A full-height panel over the plan sheet: a search box, then
// 你的位置, 在地圖上選擇 and recent ends before typing, stops and places while typing (never routes: a route is not a place to start).
// `pickerRowsHtml` is pure; `PlanPicker` owns #plan-picker and keeps the box mounted while the list below it changes, so typing (and an
// input method's composition) is never interrupted by a re-render. An MRT station is one row, the main search's (捷運, its lines' discs),
// with its exits and same-named places folded under it, and the bus stops named after it below it.
import { distM } from '../../core/geo';
import { tr, type Lang } from '../../core/i18n';
import type { MetroNetwork } from '../../core/metro';
import {
  metroFullName,
  metroSearchKey,
  metroSectionAt,
  searchMetroStations,
  wantsMetro,
  type MetroSearchRow,
} from '../../core/metro-station';
import { metroMarks, type MetroMark } from '../../core/metro-style';
import { onePerPlace } from '../../core/stop-city';
import { tellApart } from '../search/rows-apart';
import { metroHitHtml } from '../metro/station';
import { endpointKey, type PlanEndpoint, type PlanPoint } from '../../core/navigation';
import { esc } from '../../ui/cards';
import { noPlacesLine, placesOnlyIn } from '../../ui/search';
import { composingIn, type Composing } from '../../ui/focus';
import { numbersLoading, placeEndpoint, placeFailedHtml, placeNote, type PlaceRow, type PlaceState } from '../search/places';
import { pickerStops, type FoundStop, type PickStop } from './picker-stops';
import type { AnalyticsEvent } from '../../analytics';

type SearchEnded = Extract<AnalyticsEvent, { name: 'search_ended' }>['properties'];

/** Recent trip ends kept for the picker. */
export const MAX_RECENTS = 5;
/** How long the page is held at the top after the picker closes, at most, while the keyboard goes down. */
const KEYBOARD_GONE_MS = 1000;
/** Place rows shown while typing. */
const MAX_PLACES = 6;
const RECENTS_KEY = 'tpbus.plan.recents';

export type PickRow =
  | { kind: 'you' }
  | { kind: 'map' }
  | {
      kind: 'end';
      chip: 'recent' | 'stop' | 'place' | 'address';
      name: string;
      sub: string;
      end: PlanPoint;
      disabled?: boolean;
      pending?: PlaceRow;
    }
  /** An MRT station: `end` is the station, whichever of its platforms suits the trip. */
  | { kind: 'station'; row: MetroSearchRow; end: PlanPoint };

export interface PickerInput {
  query: string;
  /** Offer 你的位置 (not when the other end already is it). */
  offerYou: boolean;
  recents: readonly PlanPoint[];
  stops: readonly PickStop[];
  places: readonly PlaceRow[];
  placeState: PlaceState | 'idle' | null;
  /** The bus stop a point is near, as the pin's name says it (木柵市場附近, "Near Muzha Market"); '' when none is. */
  near?(lat: number, lon: number): string;
  /** Places and addresses cannot be searched where the map is (core/city-gaps). */
  noPlaces?: boolean;
  /** MRT stations matching the query, best first (absent: none, or the network is not in yet). */
  stations?: readonly MetroSearchRow[];
}

/** Two places of one name this close are one trip end (metres). */
const SAME_PLACE_M = 200;
/** A place that is one of a station's exits (「2號出口」, "Exit 2"), when this close to it (metres). */
const EXIT = /出口|\bexit\b/i;
const EXIT_M = 300;
/** A query that names an exit: 「出口」, "exit 2", "M4". */
const NAMES_EXIT = /出口|exit|\bm\d{1,2}\b/i;
/** Facilities worth less than a landmark of the same name: lockers, parcel lockers (i郵箱), ATMs, parking. */
const FACILITY = /置物櫃|寄物|locker|\batm\b|提款機|停車場|parking|郵箱/i;

/**
 * The place rows to show: one of each name, spacing aside, within a short walk (「Taipei101置物櫃」, 「Taipei 101置物櫃」); lockers, ATMs
 * and parking after the rest; and, under a station's row, none of its exits (unless the query names one) nor places named as it.
 */
export function pickerPlaces(places: readonly PlaceRow[], stations: readonly MetroSearchRow[], q: string): PlaceRow[] {
  const named = new Set(stations.map(s => metroSearchKey(s.name)));
  const keep = onePerPlace(places, SAME_PLACE_M).filter(r => {
    if (!stations.length || r.kind !== 'poi') return true;
    const exit = EXIT.test(r.name) && stations.some(s => distM(s.lat, s.lon, r.lat, r.lon) < EXIT_M);
    return !named.has(metroSearchKey(r.name)) && (!exit || NAMES_EXIT.test(q));
  });
  return [...keep.filter(r => !FACILITY.test(r.name)), ...keep.filter(r => FACILITY.test(r.name))];
}

/** The rows to show, in order. */
export function pickerRows(i: PickerInput, lang: Lang): PickRow[] {
  const q = i.query.trim();
  if (!q)
    return [
      ...(i.offerYou ? [{ kind: 'you' } as const] : []),
      { kind: 'map' } as const,
      ...i.recents.slice(0, MAX_RECENTS).map(end => ({
        kind: 'end' as const,
        chip: 'recent' as const,
        name: end.name || tr(lang, '地圖上的位置', 'Point on map'),
        sub: end.where ?? '',
        end,
      })),
    ];
  const found = i.stations ?? [];
  const stations = found.map(row => ({
    kind: 'station' as const,
    row,
    end: {
      kind: 'place' as const,
      name: metroFullName(row.name, lang),
      lat: row.lat,
      lon: row.lon,
      station: row.station,
      anyPlatform: true,
    },
  }));
  const stops = i.stops.map(({ name, sub, end }) => ({ kind: 'end' as const, chip: 'stop' as const, name, sub, end }));
  // Where the main search puts them (core/metro-station metroSectionAt).
  const at = metroSectionAt(found);
  const before = at === 'first' ? 0 : at === 'near' ? i.stops.map(s => s.starts).lastIndexOf(true) + 1 : stops.length;
  return [
    ...stops.slice(0, before),
    ...stations,
    ...stops.slice(before),
    ...tellApart(pickerPlaces(i.places, found, q).slice(0, MAX_PLACES), i.near, lang).map(r => ({
      kind: 'end' as const,
      chip: r.kind === 'poi' ? ('place' as const) : ('address' as const),
      name: r.name,
      sub: r.sub,
      end: placeEndpoint(r),
      disabled: r.pending || !r.inArea,
      ...(r.pending && { pending: r }),
    })),
  ];
}

const CHIP: Record<'recent' | 'stop' | 'place' | 'address', [string, string]> = {
  recent: ['最近', 'Recent'],
  stop: ['站牌', 'Stop'],
  place: ['地點', 'Place'],
  address: ['地址', 'Address'],
};

/** The list under the box (`data-r` is the row's index). */
export function pickerRowsHtml(rows: readonly PickRow[], i: PickerInput, lang: Lang): string {
  const items = rows.map((r, n) => {
    if (r.kind === 'you')
      return `<li><button type="button" class="pk-row is-you" data-r="${n}"><span class="pk-icon is-you" aria-hidden="true"></span><span class="pk-text">${tr(lang, '你的位置', 'Your location')}</span></button></li>`;
    if (r.kind === 'station')
      return `<li><button type="button" class="pk-row metro-hit" data-r="${n}">${metroHitHtml(r.row, lang, 'pk-text')}</button></li>`;
    if (r.kind === 'map')
      return `<li><button type="button" class="pk-row is-map" data-r="${n}"><span class="pk-icon is-map" aria-hidden="true">⌖</span><span class="pk-text">${tr(lang, '在地圖上選擇', 'Choose on map')}<small>${tr(lang, '移動地圖來指定一個點', 'Move the map to set a point')}</small></span></button></li>`;
    const chip = tr(lang, ...CHIP[r.chip]);
    const out = r.pending
      ? r.pending.numbers === 'failed'
        ? ''
        : numbersLoading(lang)
      : r.disabled && r.chip !== 'stop'
        ? tr(lang, '不在規劃範圍', 'Outside planning area')
        : '';
    const sub = [r.sub, out].filter(Boolean).join(' · ');
    return `<li><button type="button" class="pk-row" data-r="${n}"${r.disabled ? ' aria-disabled="true"' : ''}><em aria-hidden="true">${esc(chip)}</em><span class="pk-text">${esc(r.name)}${
      sub ? `<small>${esc(sub)}</small>` : ''
    }</span></button></li>`;
  });
  const q = i.query.trim();
  if (q && i.placeState === 'loading') items.push(`<li class="pk-note"><span role="status">${placeNote(lang, i.placeState)}</span></li>`);
  else if (q && (i.placeState === 'failed' || i.places.some(r => r.numbers === 'failed')))
    items.push(`<li class="pk-note"><span role="status">${placeFailedHtml(lang, i.placeState as PlaceState)}</span></li>`);
  else if (q && i.places.some(r => r.numbers === 'loading') && !rows.some(r => r.kind === 'end' && r.pending))
    items.push(`<li class="pk-note"><span role="status">${numbersLoading(lang)}</span></li>`);
  else if (q && !rows.length) {
    const more = i.noPlaces ? tr(lang, '。', '. ') + placesOnlyIn(lang) + tr(lang, '請試試站名。', 'Try a stop name.') : '';
    items.push(`<li class="pk-note"><span role="status">${esc(tr(lang, `找不到「${q}」`, `Nothing found for “${q}”`) + more)}</span></li>`);
  } else if (q && i.noPlaces && i.placeState === 'ready') {
    // Above the far-off places, as in search.
    const far = rows.findIndex(r => r.kind === 'end' && (r.chip === 'place' || r.chip === 'address'));
    items.splice(far < 0 ? rows.length : far, 0, `<li class="pk-note"><span role="status">${esc(noPlacesLine(lang))}</span></li>`);
  }
  return items.join('');
}

/** Recent trip ends, newest first. */
export function readRecents(storage: Pick<Storage, 'getItem'> | null): PlanPoint[] {
  try {
    const v = JSON.parse(storage?.getItem(RECENTS_KEY) ?? '[]') as unknown;
    return Array.isArray(v)
      ? v
          // Stored data can be old or damaged: keep only entries the picker can show.
          .filter(
            (e): e is PlanPoint =>
              !!e &&
              typeof e === 'object' &&
              (e.kind === 'place' || e.kind === 'stop' || e.kind === 'pin') &&
              typeof e.name === 'string' &&
              (e.where === undefined || typeof e.where === 'string') &&
              Number.isFinite(e.lat) &&
              Number.isFinite(e.lon),
          )
          .slice(0, MAX_RECENTS)
      : [];
  } catch {
    return [];
  }
}

/** Remember `e` first, once. */
export function rememberRecent(storage: Pick<Storage, 'getItem' | 'setItem'> | null, e: PlanEndpoint): void {
  if (e.kind === 'you' || !storage) return;
  const key = endpointKey(e);
  const old = readRecents(storage);
  // Picked again from a list where nothing shared its name: what told it apart before still does.
  const where = e.where ?? old.find(r => endpointKey(r) === key && r.name === e.name)?.where;
  // A station picked before its row said which station it is: a bare point of that name, now replaced.
  const bare = (r: PlanPoint) => !!e.station && r.kind === 'place' && r.name === e.name && !r.station && !r.poiId;
  const next = [where ? { ...e, where } : e, ...old.filter(r => endpointKey(r) !== key && !bare(r))].slice(0, MAX_RECENTS);
  try {
    storage.setItem(RECENTS_KEY, JSON.stringify(next));
  } catch {
    // storage full or blocked: recents are a convenience
  }
}

export interface PlanPickerDeps {
  lang(): Lang;
  /** Stops matching `q`, best first. */
  stops(q: string): FoundStop[];
  /** The MRT network, for station rows (null: not available; absent: none). */
  metro?(): Promise<MetroNetwork | null>;
  /** The rider's location, when known: of stations matching equally well the nearest come first. */
  here?(): { lat: number; lon: number } | null;
  /** Places and addresses cannot be searched where the map is (core/city-gaps). */
  noPlacesHere?(): boolean;
  places?: {
    readonly state: PlaceState | 'idle';
    ensure(): Promise<void>;
    rows(q: string): PlaceRow[];
    refine(q: string): Promise<boolean>;
    /** Load again what failed to. */
    retry(): void;
    /** A point's district ('' until the data is in). */
    district(lat: number, lon: number): string;
  };
  storage: Pick<Storage, 'getItem' | 'setItem'> | null;
  pick(end: 'from' | 'to', e: PlanEndpoint): void;
  /** 在地圖上選擇 opened (true) or closed: the sheet drops to a short bar so the map shows, or comes back. */
  mapMode(on: boolean): void;
  cancel(): void;
  /** The map's centre (the fixed pin is drawn there). */
  center(): { lat: number; lon: number };
  /** A point's name: the nearest stop within 300 m (近), else the district; for the bar and the pin's name. */
  nameAt(lat: number, lon: number): { name: string; sub: string };
}

export class PlanPicker {
  private end: 'from' | 'to' = 'from';
  /** The trip end being chosen. */
  get which(): 'from' | 'to' {
    return this.end;
  }
  private offerYou = true;
  private rows: PickRow[] = [];
  private input!: HTMLInputElement;
  private list!: HTMLElement;
  private tm: ReturnType<typeof setTimeout> | undefined;
  private composing: Composing = 0;
  /** The text the list was last drawn for while an input method composed it. */
  private drawn: string | null = null;
  /** One search in the box, from its first typed text to a choice or leaving (`search_ended`, mode `plan_place`). */
  private search: { sawEmpty: boolean; last: SearchEnded['last'] } | null = null;
  /** Each search in the box, as it ends (features/plan/telemetry). */
  onSearchEnded: ((p: SearchEnded) => void) | null = null;

  /** The open search ends: `row`, the chosen row's index (the rows are the typed query's), or null for none. */
  private endSearch(row: number | null, outcome: SearchEnded['outcome'] = row === null ? 'abandoned' : 'chose'): void {
    const s = this.search;
    this.search = null;
    if (!s) return;
    // The box was cleared: the rows are recents and the like, not the search's results.
    if (s.last === 'none' && row !== null) [row, outcome] = [null, 'other'];
    const r = row === null ? undefined : this.rows[row];
    const chosen: SearchEnded['chosen'] =
      r?.kind === 'station' ? 'metro' : r?.kind !== 'end' ? 'none' : r.chip === 'stop' ? 'stop' : 'place';
    const rank: SearchEnded['rank'] = chosen === 'none' ? 'none' : row! < 1 ? '1' : row! < 3 ? '2_3' : '4_plus';
    try {
      this.onSearchEnded?.({
        mode: 'plan_place',
        outcome: chosen === 'none' && outcome === 'chose' ? 'other' : outcome,
        chosen,
        rank,
        last: s.last,
        saw_empty: s.sawEmpty ? 'yes' : 'no',
      });
    } catch {
      // telemetry only
    }
  }

  constructor(
    private readonly el: HTMLElement,
    private readonly d: PlanPickerDeps,
  ) {
    // 再試一次 leaves focus (and the keyboard) in the box: the button goes with the redraw.
    el.addEventListener('mousedown', e => (e.target as HTMLElement).closest('.place-retry') && e.preventDefault());
    el.addEventListener('click', e => {
      const t = e.target as HTMLElement;
      if (t.closest('.place-retry')) {
        d.places?.retry();
        if (this.list.contains(document.activeElement)) this.input.focus({ preventScroll: true }); // pressed from a keyboard
        return this.render(); // and again when the load ends
      }
      if (t.closest('.pk-back, .mp-cancel')) return this.mapOpen ? this.closeMap() : (this.endSearch(null), d.cancel());
      if (t.closest('.mp-set') && this.mapAt) {
        this.endSearch(null, 'other'); // typed, then chose on the map
        const pin: PlanPoint = { kind: 'pin', name: this.mapAt.name, lat: this.mapAt.lat, lon: this.mapAt.lon };
        rememberRecent(d.storage, pin);
        this.stopPoll();
        d.mapMode(false);
        return d.pick(this.end, pin);
      }
      const b = t.closest<HTMLElement>('.pk-row');
      if (!b?.dataset.r || b.getAttribute('aria-disabled') === 'true') return;
      const r = this.rows[Number(b.dataset.r)];
      if (!r) return;
      if (r.kind === 'map') return this.showMap(this.end);
      this.endSearch(Number(b.dataset.r));
      const e2: PlanEndpoint = r.kind === 'you' ? { kind: 'you' } : r.end;
      rememberRecent(d.storage, e2);
      d.pick(this.end, e2);
    });
    el.addEventListener('keydown', e => {
      if (e.key === 'Escape') {
        e.preventDefault();
        // Handled here: the app's Escape (goBack) must not also run and leave the planner.
        e.stopPropagation();
        if (this.mapOpen) this.closeMap();
        else {
          this.endSearch(null);
          d.cancel();
        }
      }
    });
  }

  get open(): boolean {
    return !this.el.hidden;
  }

  /** `start`: where the trip starts, said above the search for its destination ('': the rider's own location, or not chosen). */
  show(end: 'from' | 'to', offerYou: boolean, start = ''): void {
    this.endSearch(null);
    this.end = end;
    this.offerYou = offerYou;
    const lang = this.d.lang();
    const from = start && `<p class="pk-from" id="pk-from">${esc(tr(lang, `從 ${start} 出發`, `From ${start}`))}</p>`;
    this.el.innerHTML = `${from}<div class="pk-head"><button type="button" class="pk-back" aria-label="${tr(lang, '返回路線規劃', 'Back to the trip')}">‹</button><input class="pk-input" type="search" enterkeyhint="search" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" placeholder="${
      this.d.noPlacesHere?.()
        ? end === 'from'
          ? tr(lang, '出發地：站牌', 'From: stop')
          : tr(lang, '目的地：站牌', 'To: stop')
        : end === 'from'
          ? tr(lang, '出發地：站牌、地點或地址', 'From: stop, place or address')
          : tr(lang, '目的地：站牌、地點或地址', 'To: stop, place or address')
    }" aria-label="${end === 'from' ? tr(lang, '搜尋出發地', 'Search for a start') : tr(lang, '搜尋目的地', 'Search for a destination')}"${from && ' aria-describedby="pk-from"'}></div><ul class="pk-list" aria-label="${tr(lang, '選項', 'Choices')}"></ul>`;
    this.input = this.el.querySelector<HTMLInputElement>('.pk-input')!;
    this.list = this.el.querySelector<HTMLElement>('.pk-list')!;
    this.input.addEventListener('input', e => {
      this.composing = composingIn(e);
      clearTimeout(this.tm);
      this.tm = setTimeout(() => this.render(), this.composing ? 300 : 90);
    });
    // No input event follows compositionend in Chrome / Android WebView: the committed text searches here.
    this.input.addEventListener('compositionend', () => {
      this.composing = 0;
      clearTimeout(this.tm);
      // A list already drawn for this text stays: TalkBack may be reading a row of it.
      if (this.input.value.trim() === this.drawn) return;
      this.tm = setTimeout(() => this.render(), 90);
    });
    this.composing = 0;
    this.el.hidden = false;
    this.render();
    this.trackKeyboard(true);
    // The sheet is still rising to full here, so the box sits where the keyboard will be: iOS (which does not resize the layout for
    // its keyboard) would scroll the whole page up to reveal it, and the box ended above the screen once the sheet was at full.
    this.input.focus({ preventScroll: true });
  }

  // ── The iOS keyboard. The page is fixed and never scrolls; iOS scrolls it anyway to reveal a focused box, and keeps that offset after
  // the keyboard closes (a gap above the sheet). While the picker is open the page is held at the top, and the list ends above the
  // keyboard (--pk-keyboard: how much of the layout the keyboard covers), so its last rows can be reached. After it closes the keyboard
  // is still going down, and iOS can scroll the page again meanwhile: the page is held until the visual viewport is whole again (or
  // KEYBOARD_GONE_MS).
  private tracking = false;
  private listening = false;
  private holdTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly onViewport = () => {
    const w = this.el.ownerDocument.defaultView;
    if (!w) return;
    if (w.scrollX || w.scrollY) w.scrollTo(0, 0);
    const vv = w.visualViewport;
    // Not less the visual viewport's offset: iOS shifts it while a list is dragged, and the inset dropped mid-scroll (rows stayed hidden).
    const covered = vv ? Math.max(0, Math.round(w.innerHeight - vv.height)) : 0;
    if (this.tracking) this.el.style.setProperty('--pk-keyboard', `${covered}px`);
    else if (!covered) this.listen(false);
  };
  private listen(on: boolean) {
    const w = this.el.ownerDocument.defaultView;
    if (!w || on === this.listening) return;
    this.listening = on;
    clearTimeout(this.holdTimer);
    this.holdTimer = undefined;
    const m = on ? 'addEventListener' : 'removeEventListener';
    w[m]('scroll', this.onViewport);
    w.visualViewport?.[m]('resize', this.onViewport);
    w.visualViewport?.[m]('scroll', this.onViewport);
  }
  private trackKeyboard(on: boolean) {
    if (on) {
      this.tracking = true;
      this.listen(true);
      clearTimeout(this.holdTimer);
      this.holdTimer = undefined;
      this.onViewport();
      return;
    }
    if (!this.tracking) return;
    this.tracking = false;
    this.el.style.removeProperty('--pk-keyboard');
    this.holdTimer = setTimeout(() => this.listen(false), KEYBOARD_GONE_MS);
    this.onViewport();
  }

  /** `silent`: the plan is leaving (unmount), so the sheet is the next screen's and map mode is not undone on it. */
  hide(silent = false): void {
    this.endSearch(null);
    clearTimeout(this.tm);
    if (this.mapOpen) {
      this.stopPoll();
      this.mapOpen = false;
      if (!silent) this.d.mapMode(false);
    }
    this.trackKeyboard(false);
    this.el.hidden = true;
    this.el.innerHTML = '';
  }

  // ── 在地圖上選擇: a fixed pin at the map's centre; the rider moves the map under it (works on every renderer: only the camera centre
  // is read), and the name line follows when the map stops. Keyboard: arrow keys pan the map; the name line is a polite live region.
  private mapOpen = false;
  private mapAt: { lat: number; lon: number; name: string } | null = null;
  private poll: ReturnType<typeof setInterval> | undefined;

  /** Choose this end on the map (also reachable from the plan sheet's empty states). */
  showMap(end: 'from' | 'to'): void {
    this.end = end;
    this.mapOpen = true;
    const lang = this.d.lang();
    this.el.innerHTML = `<div class="mp-pin" aria-hidden="true"></div><div class="mp-bar" role="group" aria-label="${tr(lang, '在地圖上選擇', 'Choose on map')}">
<p class="mp-prompt">${
      end === 'from'
        ? tr(lang, '移動地圖，把圖釘對準出發地', 'Move the map to put the pin on your start')
        : tr(lang, '移動地圖，把圖釘對準目的地', 'Move the map to put the pin on your destination')
    }</p><p class="mp-name" aria-live="polite"></p>
<div class="mp-actions"><button type="button" class="mp-set">${end === 'from' ? tr(lang, '設為出發地', 'Set as start') : tr(lang, '設為目的地', 'Set as destination')}</button><button type="button" class="mp-cancel">${tr(lang, '取消', 'Cancel')}</button></div></div>`;
    this.el.hidden = false;
    this.el.classList.add('is-map');
    this.d.mapMode(true);
    this.mapAt = null;
    let last = '';
    let still = 0;
    const tick = () => {
      const c = this.d.center();
      const key = `${c.lat.toFixed(5)},${c.lon.toFixed(5)}`;
      if (key !== last) {
        last = key;
        still = 0;
        return;
      }
      if (++still !== 1) return; // the map has stopped: name the point once
      const n = this.d.nameAt(c.lat, c.lon);
      this.mapAt = { ...c, name: n.name };
      const line = this.el.querySelector('.mp-name');
      if (line) line.textContent = [n.name || tr(this.d.lang(), '地圖上的位置', 'Point on map'), n.sub].filter(Boolean).join(' · ');
    };
    tick();
    this.poll = setInterval(tick, 250);
    this.el.querySelector<HTMLElement>('.mp-set')?.focus();
  }

  private stopPoll() {
    clearInterval(this.poll);
    this.mapOpen = false;
    this.el.classList.remove('is-map');
  }

  /** Back or 取消 from the map: to the plan sheet. */
  private closeMap() {
    this.stopPoll();
    this.d.mapMode(false);
    this.d.cancel();
  }

  /** The MRT network and its marks (a station's point), once loaded (null: none to load); `metroP` while loading. */
  private metro: { net: MetroNetwork; marks: readonly MetroMark[] } | null | undefined;
  private metroP: Promise<unknown> | null = null;
  /** When the network last came back null: an offline moment or a slow load, so typing asks again only after a while. */
  private metroNullAt = 0;

  /** Stations matching `q`; the first station-shaped query loads the network, and the list redraws when it is in. */
  private stations(q: string, lang: Lang): MetroSearchRow[] {
    if (!this.d.metro || !wantsMetro(q)) return [];
    if (this.metro) return searchMetroStations(this.metro.net, this.metro.marks, q, lang, this.d.here?.());
    if (this.metro === null && Date.now() - this.metroNullAt < 30_000) return [];
    this.metroP ??= this.d
      .metro()
      .then(net => {
        // No network (offline, timed out, or not here): not asked again for 30 s, so each keystroke does not load it again.
        this.metro = net && { net, marks: metroMarks(net) };
        this.metroP = null;
        if (!net) return void (this.metroNullAt = Date.now());
        this.render();
      })
      .catch(() => (this.metroP = null));
    return [];
  }

  /** Redraw the list (typed text, or the place data arrived), but not for half a character: the chosen one searches. */
  render(): void {
    if (this.el.hidden || this.composing > 1) return;
    const q = this.input.value.trim();
    const lang = this.d.lang();
    const places = this.d.places;
    let placeRows: PlaceRow[] = [];
    let placeState: PlaceState | 'idle' | null = null;
    if (q && places) {
      if (places.state === 'idle' || places.state === 'loading') void places.ensure().then(() => this.render());
      placeState = places.state;
      if (placeState === 'ready') {
        placeRows = places.rows(q);
        void places.refine(q).then(changed => {
          if (changed && this.input.value.trim() === q) this.render();
        });
      }
    }
    const input: PickerInput = {
      query: q,
      offerYou: this.offerYou,
      recents: readRecents(this.d.storage),
      stops: q ? pickerStops(this.d.stops(q), lang, (lat, lon) => places?.district(lat, lon) ?? '') : [],
      places: placeRows,
      placeState,
      stations: q ? this.stations(q, lang) : [],
      noPlaces: !!this.d.noPlacesHere?.(),
      // A stop out of service still marks the spot; its note would read as the shop's.
      near: (lat, lon) => this.d.nameAt(lat, lon).name.replace(/\(暫時裁撤\)/, ''),
    };
    this.rows = pickerRows(input, lang);
    this.list.innerHTML = pickerRowsHtml(this.rows, input, lang);
    this.drawn = this.composing ? q : null;
    if (q) {
      // A search starts with the first typed text; it settles empty when nothing matched and place data is not still loading.
      const loading = !!places && (placeState === 'idle' || placeState === 'loading');
      const last: SearchEnded['last'] = this.rows.length ? 'results' : loading ? 'loading' : 'empty';
      this.search = { sawEmpty: (this.search?.sawEmpty ?? false) || last === 'empty', last };
    } else if (this.search) this.search.last = 'none';
  }
}
