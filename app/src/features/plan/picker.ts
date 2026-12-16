// features/plan/picker: choosing one end of a trip (trip setup design 2.1). A full-height panel over the plan sheet: a search box, then
// 你的位置, 在地圖上選擇 and recent ends before typing, stops and places while typing (never routes: a route is not a place to start).
// `pickerRowsHtml` is pure; `PlanPicker` owns #plan-picker and keeps the box mounted while the list below it changes, so typing (and an
// input method's composition) is never interrupted by a re-render.
import { tr, type Lang } from '../../core/i18n';
import { endpointKey, type PlanEndpoint, type PlanPoint } from '../../core/navigation';
import { esc } from '../../ui/cards';
import type { PlaceRow, PlaceState } from '../search/places';
import type { AnalyticsEvent } from '../../analytics';

type SearchEnded = Extract<AnalyticsEvent, { name: 'search_ended' }>['properties'];

/** Recent trip ends kept for the picker. */
export const MAX_RECENTS = 5;
const RECENTS_KEY = 'tpbus.plan.recents';

export type PickRow =
  | { kind: 'you' }
  | { kind: 'map' }
  | { kind: 'end'; chip: 'recent' | 'stop' | 'place' | 'address'; name: string; sub: string; end: PlanPoint; disabled?: boolean };

export interface PickerInput {
  query: string;
  /** Offer 你的位置 (not when the other end already is it). */
  offerYou: boolean;
  recents: readonly PlanPoint[];
  stops: readonly PlanPoint[];
  places: readonly PlaceRow[];
  placeState: PlaceState | 'idle' | null;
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
        sub: '',
        end,
      })),
    ];
  return [
    ...i.stops.map(end => ({ kind: 'end' as const, chip: 'stop' as const, name: end.name, sub: '', end })),
    ...i.places.map(r => ({
      kind: 'end' as const,
      chip: r.kind === 'poi' ? ('place' as const) : ('address' as const),
      name: r.name,
      sub: r.sub,
      end: placePoint(r),
      disabled: r.pending || !r.inArea,
    })),
  ];
}

function placePoint(r: PlaceRow): PlanPoint {
  return {
    kind: 'place',
    name: r.name,
    lat: r.lat,
    lon: r.lon,
    ...(r.poiId ? { poiId: r.poiId } : {}),
    ...(r.approx ? { approx: true } : {}),
  };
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
    if (r.kind === 'map')
      return `<li><button type="button" class="pk-row is-map" data-r="${n}"><span class="pk-icon is-map" aria-hidden="true">⌖</span><span class="pk-text">${tr(lang, '在地圖上選擇', 'Choose on map')}<small>${tr(lang, '移動地圖來指定一個點', 'Move the map to set a point')}</small></span></button></li>`;
    const chip = tr(lang, ...CHIP[r.chip]);
    const out = r.disabled && r.chip !== 'stop' ? tr(lang, '不在規劃範圍', 'Outside planning area') : '';
    const sub = [r.sub, out].filter(Boolean).join(' · ');
    return `<li><button type="button" class="pk-row" data-r="${n}"${r.disabled ? ' aria-disabled="true"' : ''}><em aria-hidden="true">${esc(chip)}</em><span class="pk-text">${esc(r.name)}${
      sub ? `<small>${esc(sub)}</small>` : ''
    }</span></button></li>`;
  });
  const q = i.query.trim();
  if (q && i.placeState === 'loading')
    items.push(`<li class="pk-note"><span role="status">${tr(lang, '地點資料載入中…', 'Loading places…')}</span></li>`);
  else if (q && !rows.length)
    items.push(`<li class="pk-note"><span role="status">${esc(tr(lang, `找不到「${q}」`, `Nothing found for “${q}”`))}</span></li>`);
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
  const next = [e, ...readRecents(storage).filter(r => endpointKey(r) !== key)].slice(0, MAX_RECENTS);
  try {
    storage.setItem(RECENTS_KEY, JSON.stringify(next));
  } catch {
    // storage full or blocked: recents are a convenience
  }
}

export interface PlanPickerDeps {
  lang(): Lang;
  /** Stops matching `q`, as trip ends. */
  stops(q: string): PlanPoint[];
  places?: {
    readonly state: PlaceState | 'idle';
    ensure(): Promise<void>;
    rows(q: string): PlaceRow[];
    refine(q: string): Promise<boolean>;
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
  private composing = false;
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
    const chosen: SearchEnded['chosen'] = r?.kind !== 'end' ? 'none' : r.chip === 'stop' ? 'stop' : 'place';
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
    el.addEventListener('click', e => {
      const t = e.target as HTMLElement;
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

  show(end: 'from' | 'to', offerYou: boolean): void {
    this.endSearch(null);
    this.end = end;
    this.offerYou = offerYou;
    const lang = this.d.lang();
    this.el.innerHTML = `<div class="pk-head"><button type="button" class="pk-back" aria-label="${tr(lang, '返回路線規劃', 'Back to the trip')}">‹</button><input class="pk-input" type="search" enterkeyhint="search" autocomplete="off" placeholder="${
      end === 'from'
        ? tr(lang, '出發地：站牌、地點或地址', 'Start: stop, place or address')
        : tr(lang, '目的地：站牌、地點或地址', 'Destination: stop, place or address')
    }" aria-label="${end === 'from' ? tr(lang, '搜尋出發地', 'Search for a start') : tr(lang, '搜尋目的地', 'Search for a destination')}"></div><ul class="pk-list" aria-label="${tr(lang, '選項', 'Choices')}"></ul>`;
    this.input = this.el.querySelector<HTMLInputElement>('.pk-input')!;
    this.list = this.el.querySelector<HTMLElement>('.pk-list')!;
    this.input.addEventListener('input', e => {
      this.composing = e instanceof InputEvent && e.isComposing;
      clearTimeout(this.tm);
      this.tm = setTimeout(() => !this.composing && this.render(), 90);
    });
    // No input event follows compositionend in Chrome / Android WebView: the committed text searches here.
    this.input.addEventListener('compositionend', () => {
      this.composing = false;
      clearTimeout(this.tm);
      this.tm = setTimeout(() => this.render(), 90);
    });
    this.el.hidden = false;
    this.render();
    this.input.focus();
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

  /** Redraw the list (the place data arrived). */
  render(): void {
    if (this.el.hidden) return;
    const q = this.input.value.trim();
    const lang = this.d.lang();
    const places = this.d.places;
    let placeRows: PlaceRow[] = [];
    let placeState: PlaceState | 'idle' | null = null;
    if (q && places) {
      if (places.state === 'idle') void places.ensure().then(() => this.render());
      placeState = places.state;
      if (placeState === 'ready') {
        placeRows = places.rows(q);
        if (placeRows.some(r => r.pending))
          void places.refine(q).then(loaded => {
            if (loaded && this.input.value.trim() === q) this.render();
          });
      }
    }
    const input: PickerInput = {
      query: q,
      offerYou: this.offerYou,
      recents: readRecents(this.d.storage),
      stops: q ? this.d.stops(q).slice(0, 6) : [],
      places: placeRows.slice(0, 6),
      placeState,
    };
    this.rows = pickerRows(input, lang);
    this.list.innerHTML = pickerRowsHtml(this.rows, input, lang);
    if (q) {
      // A search starts with the first typed text; it settles empty when nothing matched and place data is not still loading.
      const loading = !!places && (placeState === 'idle' || placeState === 'loading');
      const last: SearchEnded['last'] = this.rows.length ? 'results' : loading ? 'loading' : 'empty';
      this.search = { sawEmpty: (this.search?.sawEmpty ?? false) || last === 'empty', last };
    } else if (this.search) this.search.last = 'none';
  }
}
