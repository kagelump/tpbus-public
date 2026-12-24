// @vitest-environment happy-dom
// The first controller test on a DOM (happy-dom): ui/ controllers extracted from main.ts take their elements and callbacks through
// a Deps interface, so they can be driven here without the app or a map.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseStatic, type Feed, type RawLoc, type RawRoute, type RawStop } from '../src/data/taipei-parse';
import { groupPlaces } from '../src/core/group';
import type { AnalyticsEvent } from '../src/analytics';
import { buildSearchIndex, type SearchHit } from '../src/core/search';
import { SearchController, SEARCH_INPUT_DEBOUNCE_MS, type SearchControllerDeps } from '../src/features/search/controller';
import { placeRowsHtml } from '../src/features/search/place-list';
import type { PlaceRow } from '../src/features/search/places';

// A path, not new URL(…, import.meta.url): under happy-dom the global URL is the DOM's.
const fixtures = join(dirname(fileURLToPath(import.meta.url)), '../fixtures');
const f = <T>(n: string) => JSON.parse(readFileSync(join(fixtures, `${n}.json`), 'utf8')) as Feed<T>;
const idx = parseStatic(f<RawLoc>('GetStopLocation'), f<RawStop>('GetStop'), f<RawRoute>('GetRoute'), 0);
const si = buildSearchIndex(idx, groupPlaces(Object.values(idx.locations)));

function setup(over: Partial<SearchControllerDeps> = {}) {
  document.body.innerHTML = '<input id="q"><ul id="results" hidden></ul><div id="status"></div>';
  const calls = { open: 0, enter: 0, escape: [] as boolean[], chosen: [] as SearchHit[], marks: [] as (string[] | null)[] };
  const d: SearchControllerDeps = {
    input: document.getElementById('q') as HTMLInputElement,
    results: document.getElementById('results')!,
    status: document.getElementById('status')!,
    index: () => si,
    lang: () => 'zh-Hant',
    dataLoaded: () => true,
    dataReady: Promise.resolve(),
    setMapContext: ids => calls.marks.push(ids),
    onOpen: () => calls.open++,
    enterNavigation: () => calls.enter++,
    choose: h => calls.chosen.push(h),
    escape: focusInput => calls.escape.push(focusInput),
    onScroll: () => {},
    ...over,
  };
  return { ctl: new SearchController(d), d, calls };
}
const type = (input: HTMLInputElement, text: string) => {
  input.value = text;
  input.dispatchEvent(new Event('input', { bubbles: true }));
};
const key = (el: HTMLElement, k: string) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));

describe('SearchController', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('debounces typing, then opens the list, marks the hits on the map and enters Search as a destination', () => {
    const { ctl, d, calls } = setup();
    type(d.input, '信義敦化');
    expect(d.results.hidden).toBe(true);
    vi.advanceTimersByTime(SEARCH_INPUT_DEBOUNCE_MS);
    expect(ctl.isOpen).toBe(true);
    // No aria-expanded: a search box (role searchbox) may not carry it (axe aria-allowed-attr); the polite status says the count.
    expect(d.input.hasAttribute('aria-expanded')).toBe(false);
    expect(d.results.querySelectorAll('.search-hit').length).toBe(ctl.hits.length);
    expect(ctl.hits[0]!.label).toContain('信義敦化');
    expect(calls.marks.at(-1)!.length).toBeGreaterThan(0);
    expect(calls.enter).toBe(1);
    expect(d.status.textContent).not.toBe('');
  });

  it('names a query with no result, or says only that other cities are still loading', () => {
    let loading = false;
    const { d } = setup({ regionsLoading: () => loading });
    type(d.input, 'zzqq');
    vi.advanceTimersByTime(SEARCH_INPUT_DEBOUNCE_MS);
    expect(d.results.querySelector('.none')!.textContent).toBe('找不到「zzqq」試試路線號碼或站名的一部分。');
    expect(d.status.textContent).toBe('找不到「zzqq」');
    loading = true;
    type(d.input, 'zzqqq');
    vi.advanceTimersByTime(SEARCH_INPUT_DEBOUNCE_MS);
    expect(d.results.textContent).toBe('其他縣市的路線還在載入…');
    expect(d.status.textContent).toBe('其他縣市的路線還在載入…');
  });

  it('with stations but no bus result, says other cities are loading under the stations, so they stay put when it goes', () => {
    const section = () => ({ html: '<li id="st">西門</li>', count: 1, at: 'last' as const });
    const { d } = setup({ regionsLoading: () => true, metro: { section } as never });
    type(d.input, 'zzqq');
    vi.advanceTimersByTime(SEARCH_INPUT_DEBOUNCE_MS);
    expect([...d.results.children].map(li => li.id || li.className)).toEqual(['st', 'none']);
  });

  it('draws the stations first, after the results that start with the query, or last, and counts ranks as drawn', () => {
    const ranks: unknown[] = [];
    let at: 'first' | 'near' | 'last' = 'near';
    const section = () => ({ html: '<li class="m"><button class="search-hit" data-m="0">信義安和</button></li>', count: 1, at });
    const { ctl, d } = setup({
      metro: { section, choose: () => {}, plan: () => {} },
      analytics: { track: (e: { properties: { rank: string } }) => void ranks.push(e.properties.rank) } as never,
    });
    const rowAt = (where: typeof at) => {
      at = where;
      type(d.input, '敦化');
      vi.advanceTimersByTime(SEARCH_INPUT_DEBOUNCE_MS);
      return [...d.results.querySelectorAll('.search-hit')].findIndex(b => (b as HTMLElement).dataset.m === '0');
    };
    const starts = (h: { label: string }) => h.label.startsWith('敦化');
    expect(rowAt('first')).toBe(0);
    expect(rowAt('last')).toBe(ctl.hits.length);
    expect(rowAt('near')).toBe(ctl.hits.filter(starts).length);
    // Every row still opens its own result.
    const hit = d.results.querySelector<HTMLElement>('[data-i="0"]')!;
    expect(hit.textContent).toContain(ctl.hits[0]!.label);
    d.results.querySelector<HTMLElement>('[data-m="0"]')!.click();
    expect(ranks).toEqual([rowAt('near') < 1 ? '1' : rowAt('near') < 3 ? '2_3' : '4_plus']);
  });

  it("is not in use while only the search bar's directions button has the focus", () => {
    const { ctl, d } = setup();
    const box = document.createElement('div');
    box.innerHTML = '<button id="q-plan"></button><button id="q-keys"></button>';
    document.body.append(box);
    d.focusScope = [box];
    document.getElementById('q-plan')!.focus();
    expect(ctl.engaged).toBe(false);
    document.getElementById('q-keys')!.focus();
    expect(ctl.engaged).toBe(true);
  });

  describe('names and directions', () => {
    const place = (name: string) =>
      ({
        key: name,
        kind: 'poi',
        name,
        sub: '',
        lat: 25,
        lon: 121.5,
        approx: false,
        pending: false,
        inArea: true,
        distM: null,
        credit: '© X',
      }) as PlaceRow;
    const places = (names: string[], chosen: PlaceRow[] = []): Partial<SearchControllerDeps> => ({
      places: {
        wants: () => true,
        state: () => 'ready',
        ensure: () => {},
        rows: () => names.map(place),
        html: (rows, lead) => placeRowsHtml(rows, 'zh-Hant', lead),
        refine: () => Promise.resolve(false),
        retry: () => {},
        choose: r => chosen.push(r),
      },
    });
    const goRow = '<li class="m go"><button class="search-hit" data-m="0">敦化</button><button class="hit-go">x</button></li>';
    const metro = (at: 'first' | 'near' | 'last', planned: number[] = []) => ({
      metro: { section: () => ({ html: goRow, count: 1, at }), choose: () => {}, plan: (i: number) => void planned.push(i) },
    });
    const search = (d: SearchControllerDeps, q: string) => {
      type(d.input, q);
      vi.advanceTimersByTime(SEARCH_INPUT_DEBOUNCE_MS);
      return [...d.results.querySelectorAll<HTMLElement>('.search-hit')].map(b =>
        b.dataset.m ? 'station' : b.dataset.p ? `place ${b.dataset.p}` : b.matches('.r') ? 'route' : 'stop',
      );
    };
    const once = (kinds: string[]) => kinds.filter((k, i) => k !== kinds[i - 1]);

    it('puts the station and the place the query names first, then stops, then routes, then other places; notes last', () => {
      const chosen: PlaceRow[] = [];
      const { d } = setup({ ...metro('first'), ...places(['大敦化', '敦化書局', '敦化'], chosen) });
      expect(once(search(d, '敦化'))).toEqual(['station', 'place 0', 'stop', 'route', 'place 1', 'place 2']);
      const last = [...d.results.children].slice(-2).map(li => li.className);
      expect(last).toEqual(['scope-label', 'scope-label place-credit']);
      d.results.querySelector<HTMLElement>('[data-p="0"]')!.click();
      expect(chosen.map(r => r.name)).toEqual(['敦化']); // the row drawn first opens its own place
    });
    it('does not lead with a place that only starts with the name of a station or a stop there is', () => {
      const station = setup({ ...metro('first'), ...places(['敦化站出口4']) });
      expect(once(search(station.d, '敦化'))).toEqual(['station', 'stop', 'route', 'place 0']);
      const { d, ctl } = setup(places([]));
      search(d, '信義敦化');
      const stop = ctl.hits.find(h => h.kind === 'place')!.label;
      expect(search(setup(places([`${stop}停車場`])).d, stop).at(-1)).toBe('place 0');
    });
    it('adds places that load after the list is drawn below it: no row moves, and focus stays', () => {
      const { d, ctl } = setup(places(['敦化']));
      const { places: p } = d;
      let state: 'loading' | 'ready' = 'loading';
      p!.state = () => state;
      const before = search(d, '敦化');
      const stop = d.results.querySelector<HTMLElement>('.search-hit:not(.r)')!;
      const key = stop.dataset.focusKey;
      stop.focus();
      state = 'ready';
      ctl.placesChanged();
      const after = [...d.results.querySelectorAll<HTMLElement>('.search-hit')];
      expect(after.length).toBe(before.length + 1);
      expect(after.at(-1)!.dataset.p).toBe('0');
      expect((document.activeElement as HTMLElement).dataset.focusKey).toBe(key);
      search(d, '敦');
      expect(search(d, '敦化')[0]).toBe('place 0'); // typed again: in its place
    });
    it('puts the place first when the station only holds the query', () => {
      const { d } = setup({ ...metro('last'), ...places(['敦化']) });
      expect(once(search(d, '敦化')).slice(0, 2)).toEqual(['place 0', 'stop']);
    });
    it('leaves the order alone on the route keypad, and when no place is named', () => {
      const keys = setup({ ...places(['敦化']), options: () => ({ routesFirst: true }) });
      expect(search(keys.d, '敦化').at(-1)).toBe('place 0');
      expect(search(setup(places(['大敦化'])).d, '敦化').at(-1)).toBe('place 0');
    });
    it('plans to a stop or a station from its arrow, and to nothing while riding; the row still opens it', () => {
      const planned: SearchHit[] = [];
      const stations: number[] = [];
      let riding = false;
      const { d, calls, ctl } = setup({ ...metro('last', stations), planTo: () => (riding ? null : h => void planned.push(h)) });
      search(d, '信義敦化');
      const go = d.results.querySelector<HTMLElement>('li:has([data-i="0"]) .hit-go')!;
      expect(go.textContent).toBe(`到這裡的路線，${ctl.hits[0]!.label}`);
      go.click();
      expect(planned).toEqual([ctl.hits[0]]);
      expect(calls.chosen).toEqual([]);
      d.results.querySelector<HTMLElement>('.m .hit-go')!.click();
      expect(stations).toEqual([0]);
      d.results.querySelector<HTMLElement>('[data-i="0"]')!.click();
      expect(calls.chosen).toEqual([ctl.hits[0]]);
      // The arrow keys go on from the row whose arrow has the focus.
      go.focus();
      key(go, 'ArrowDown');
      expect(document.activeElement).toBe(d.results.querySelectorAll('.search-hit')[1]);
      riding = true;
      search(d, '敦化');
      expect(d.results.querySelector('li:not(.m) .hit-go')).toBeNull();
    });
    it('calls the arrow what the stop will be: where to go, or where to start', () => {
      const { d, ctl } = setup({
        planTo: () => () => {},
        planLabel: id => (id === (ctl.hits[0] as { placeId: string }).placeId ? '從這裡出發' : ''),
      });
      search(d, '信義敦化');
      const go = d.results.querySelector<HTMLElement>('li:has([data-i="0"]) .hit-go')!;
      expect(go.textContent).toBe(`從這裡出發，${ctl.hits[0]!.label}`);
    });
    it('gives a route row no arrow', () => {
      const { d } = setup({ planTo: () => () => {} });
      search(d, '307');
      expect(d.results.querySelector('li.r .hit-go')).toBeNull();
    });
  });

  it('searches the committed text when an input method ends its composition (no input event follows compositionend)', async () => {
    const { ctl, d } = setup();
    d.input.focus();
    d.input.value = '信義敦化';
    d.input.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true }));
    vi.advanceTimersByTime(SEARCH_INPUT_DEBOUNCE_MS);
    expect(ctl.isOpen).toBe(false); // mid-composition: nothing yet
    d.input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '信義敦化' }));
    await Promise.resolve();
    vi.advanceTimersByTime(SEARCH_INPUT_DEBOUNCE_MS);
    expect(ctl.isOpen).toBe(true);
    expect(ctl.hits[0]!.label).toContain('信義敦化');
  });

  describe('while an input method composes', () => {
    /** `data`: the composed part, `after` what is in the box already. */
    const compose = (input: HTMLInputElement, data: string, after = '') => {
      input.value = after + data;
      input.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true, data }));
    };
    /** The composition ends. The search it leads to waits for what ended it (a blur()) to be through. */
    const commit = async (input: HTMLInputElement) => {
      input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
      await Promise.resolve();
    };
    /** Search with its box in use, as while typing. */
    const focused = (over?: Parameters<typeof setup>[0]) => {
      const s = setup(over);
      s.d.input.focus();
      return s;
    };

    it('searches plain letters after a longer pause (Gboard with TalkBack on), and does not draw them again when they are committed', async () => {
      const { ctl, d } = focused();
      compose(d.input, 'xinyi');
      vi.advanceTimersByTime(SEARCH_INPUT_DEBOUNCE_MS);
      expect(ctl.isOpen).toBe(false);
      vi.advanceTimersByTime(300);
      expect(ctl.hits.length).toBeGreaterThan(0);
      const row = d.results.querySelector('.search-hit');
      await commit(d.input);
      vi.advanceTimersByTime(1000);
      expect(d.results.querySelector('.search-hit')).toBe(row);
    });

    it('keeps the list through half a character, also when places arrive, then searches the character', async () => {
      const { ctl, d } = focused();
      type(d.input, '敦化');
      vi.advanceTimersByTime(SEARCH_INPUT_DEBOUNCE_MS);
      const row = d.results.querySelector('.search-hit');
      for (const [half, after] of [['ㄋ', '敦化'], ['ㄋㄢˊ', '敦化'], ["nan'lu", '敦化'], ['nan', '敦化'], ["tai'bei"]] as const) {
        compose(d.input, half, after);
        vi.advanceTimersByTime(1000);
        ctl.placesChanged();
        expect(d.results.querySelector('.search-hit'), half).toBe(row);
      }
      compose(d.input, '信義');
      await commit(d.input);
      vi.advanceTimersByTime(SEARCH_INPUT_DEBOUNCE_MS);
      expect(ctl.hits[0]!.label).toContain('信義');
    });

    it('empties the list when the composed text is deleted before the pause', async () => {
      const { ctl, d } = focused();
      type(d.input, '信義');
      vi.advanceTimersByTime(SEARCH_INPUT_DEBOUNCE_MS);
      compose(d.input, '');
      await commit(d.input);
      vi.advanceTimersByTime(SEARCH_INPUT_DEBOUNCE_MS);
      expect(ctl.isOpen).toBe(false);
    });

    it('searches plain words after others with an apostrophe or accent in them, and digits after characters', async () => {
      const { ctl, d } = focused();
      const looked = vi.spyOn(ctl, 'render');
      for (const [data, after] of [
        ['hospital', "children's "],
        ['hospital', 'children’s '],
        ['road', 'café '],
        ['101', '台北'],
        ['5', '紅'],
      ] as const) {
        looked.mockClear();
        compose(d.input, data, after);
        vi.advanceTimersByTime(300);
        expect(looked, after + data).toHaveBeenCalledTimes(1);
      }
    });

    it('leaves the list when the text is committed with a space after it', async () => {
      const { d } = focused();
      compose(d.input, 'xinyi');
      vi.advanceTimersByTime(300);
      const row = d.results.querySelector('.search-hit');
      compose(d.input, 'xinyi ');
      await commit(d.input);
      vi.advanceTimersByTime(1000);
      expect(d.results.querySelector('.search-hit')).toBe(row);
    });

    it('is one search, however it ends', async () => {
      const track = vi.fn<(e: AnalyticsEvent) => void>();
      const { ctl, d } = focused({ analytics: { track } as unknown as SearchControllerDeps['analytics'] });
      const sent = () => track.mock.calls.splice(0).map(([e]) => e.properties);
      // ‹: the list closes, then the box loses the focus, which ends the composition, then it is emptied.
      for (const wait of [0, 1000]) {
        compose(d.input, 'xinyi');
        vi.advanceTimersByTime(wait);
        ctl.closeTransient();
        d.input.blur();
        await commit(d.input);
        type(d.input, '');
        d.input.focus();
        vi.advanceTimersByTime(1000);
        expect(sent()).toMatchObject(wait ? [{ outcome: 'abandoned', last: 'results' }] : []); // left before it was searched: no search
      }
      // A row chosen while the text is still composed.
      compose(d.input, 'xinyi');
      vi.advanceTimersByTime(1000);
      d.results.querySelector<HTMLButtonElement>('.search-hit')!.click();
      ctl.closeTransient(); // as opening the result does
      d.input.blur();
      await commit(d.input);
      vi.advanceTimersByTime(1000);
      expect(ctl.isOpen).toBe(false); // what was opened stays in front
      type(d.input, '');
      d.input.focus();
      vi.advanceTimersByTime(1000);
      expect(sent()).toMatchObject([{ outcome: 'chose', last: 'results' }]);
      // WebKit ends a composition with two more composing inputs: the box emptied, then the final text.
      const webkitCommit = async (text: string) => {
        d.input.value = '';
        d.input.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true, data: null }));
        compose(d.input, text);
        await commit(d.input);
      };
      compose(d.input, 'xinyi');
      vi.advanceTimersByTime(1000);
      await webkitCommit('信義');
      vi.advanceTimersByTime(1000);
      expect(sent()).toEqual([]);
      type(d.input, '');
      d.input.focus();
      expect(sent()).toHaveLength(1);
      compose(d.input, 'xinyi');
      vi.advanceTimersByTime(1000);
      ctl.closeTransient();
      d.input.blur();
      await webkitCommit('xinyi');
      type(d.input, '');
      d.input.focus();
      vi.advanceTimersByTime(1000);
      expect(sent()).toHaveLength(1);
      // Half a character over a list, left there; and alone, deleted again.
      type(d.input, 'xinyi');
      vi.advanceTimersByTime(1000);
      compose(d.input, 'ㄒ', 'xinyi');
      ctl.closeTransient();
      d.input.blur();
      await commit(d.input);
      type(d.input, '');
      d.input.focus();
      vi.advanceTimersByTime(1000);
      expect(sent()).toHaveLength(1);
      compose(d.input, 'ㄒ');
      vi.advanceTimersByTime(1000);
      type(d.input, '');
      d.input.focus();
      expect(sent()).toEqual([]);
      // Enter right after the commit chooses before the list is drawn.
      compose(d.input, 'xinyi');
      await commit(d.input);
      key(d.input, 'Enter');
      expect(sent()).toMatchObject([{ outcome: 'chose', last: 'results' }]);
      type(d.input, '');
      // A character: the search begins when it is chosen.
      compose(d.input, 'ㄒ');
      compose(d.input, '信義');
      await commit(d.input);
      vi.advanceTimersByTime(1000);
      type(d.input, '');
      d.input.focus();
      expect(sent()).toMatchObject([{ outcome: 'abandoned', last: 'results', saw_empty: 'no' }]);
    });
  });

  it('Enter chooses the first hit; a click chooses the hit clicked', () => {
    const { ctl, d, calls } = setup();
    type(d.input, '信義');
    key(d.input, 'Enter');
    expect(calls.chosen[0]).toBe(ctl.hits[0]);
    const second = d.results.querySelectorAll<HTMLButtonElement>('.search-hit')[1]!;
    second.click();
    expect(calls.chosen[1]).toBe(ctl.hits[1]);
  });

  it('Escape inside the debounce closes nothing and lets no pending search reopen the list', () => {
    const { ctl, d, calls } = setup();
    type(d.input, '信義');
    key(d.input, 'Escape');
    expect(calls.escape).toEqual([false]);
    expect(ctl.dismiss()).toBe(false); // the list was never opened
    vi.advanceTimersByTime(SEARCH_INPUT_DEBOUNCE_MS * 2);
    expect(ctl.isOpen).toBe(false);
    expect(calls.enter).toBe(0);
  });

  it('Home, Locate or the menu inside the debounce (closeTransient, bootstrap.ts closeSearchForAction) lets no pending search reopen', () => {
    const { ctl, d, calls } = setup();
    type(d.input, '信義');
    vi.advanceTimersByTime(SEARCH_INPUT_DEBOUNCE_MS / 2);
    ctl.closeTransient();
    vi.advanceTimersByTime(SEARCH_INPUT_DEBOUNCE_MS * 2);
    expect(ctl.isOpen).toBe(false);
    expect(d.results.hidden).toBe(true);
    expect(calls.enter).toBe(0);
    expect(calls.marks.at(-1) ?? null).toBeNull();
  });

  it('dismiss closes an open list, clears the map marks and the live region', () => {
    const { ctl, d, calls } = setup();
    type(d.input, '信義');
    vi.advanceTimersByTime(SEARCH_INPUT_DEBOUNCE_MS);
    expect(ctl.dismiss()).toBe(true);
    expect(ctl.isOpen).toBe(false);
    expect(calls.marks.at(-1)).toBeNull();
    expect(d.status.textContent).toBe('');
  });

  it('a query typed before the stop data arrives says it is loading, then searches when the data is in', async () => {
    let loaded = false,
      ready!: () => void;
    const { ctl, d, calls } = setup({ dataLoaded: () => loaded, dataReady: new Promise<void>(r => (ready = r)) });
    type(d.input, '信義');
    vi.advanceTimersByTime(SEARCH_INPUT_DEBOUNCE_MS);
    expect(d.results.querySelector('.search-loading')).not.toBeNull();
    expect(calls.enter).toBe(0);
    loaded = true;
    ready();
    await vi.runAllTimersAsync();
    expect(d.results.querySelector('.search-loading')).toBeNull();
    expect(ctl.hits.length).toBeGreaterThan(0);
    expect(calls.enter).toBe(1);
  });

  it('stop data arriving never reopens a list closed while it loaded; the kept query is searched on returning to the box', async () => {
    let loaded = false,
      ready!: () => void;
    const { ctl, d, calls } = setup({ dataLoaded: () => loaded, dataReady: new Promise<void>(r => (ready = r)) });
    type(d.input, '信義');
    vi.advanceTimersByTime(SEARCH_INPUT_DEBOUNCE_MS);
    ctl.setOpen(false); // a tap on the map
    loaded = true;
    ready();
    await vi.runAllTimersAsync();
    expect([ctl.isOpen, calls.enter]).toEqual([false, 0]);
    d.input.dispatchEvent(new Event('focus'));
    expect([ctl.isOpen, calls.enter]).toEqual([true, 1]);
  });

  it('closing the list just after typing drops the pending search, which would reopen it', () => {
    const { ctl, d } = setup();
    type(d.input, '信義');
    ctl.setOpen(false);
    vi.advanceTimersByTime(SEARCH_INPUT_DEBOUNCE_MS);
    expect(ctl.isOpen).toBe(false);
  });

  it('an emptied query closes the list and clears the map marks (bootstrap.ts enterSearchNavigation ignores the empty query)', () => {
    const { ctl, d, calls } = setup();
    type(d.input, '信義');
    vi.advanceTimersByTime(SEARCH_INPUT_DEBOUNCE_MS);
    type(d.input, '   ');
    vi.advanceTimersByTime(SEARCH_INPUT_DEBOUNCE_MS);
    expect(ctl.isOpen).toBe(false);
    expect(ctl.hits).toEqual([]);
    expect(calls.marks.at(-1)).toBeNull();
    expect(d.status.textContent).toBe('');
  });
  it('reports one search_ended per attempt, after it settled on nothing and then on hits, with no query text', () => {
    const events: AnalyticsEvent[] = [];
    const { ctl, d } = setup({ analytics: { track: event => events.push(event) } });
    d.input.value = '恢復的搜尋';
    ctl.render();
    ctl.show();
    expect(events).toEqual([]);

    type(d.input, '不存在的搜尋嘗試 𠮷');
    vi.advanceTimersByTime(SEARCH_INPUT_DEBOUNCE_MS);
    ctl.show();
    d.input.value = '信義敦化';
    ctl.showFromKeypad(); // the same attempt keeps its original input mode
    ctl.render();
    ctl.show();
    ctl.closeTransient();
    ctl.closeTransient();
    expect(events).toEqual([
      {
        name: 'search_ended',
        properties: { mode: 'text', outcome: 'abandoned', chosen: 'none', rank: 'none', last: 'results', saw_empty: 'yes' },
      },
    ]);
  });

  it('ends a keypad attempt with the kind and rank of the chosen hit, never as abandoned', () => {
    const events: AnalyticsEvent[] = [];
    const { ctl, d, calls } = setup({ analytics: { track: event => events.push(event) } });
    d.input.value = '信義敦化';
    ctl.showFromKeypad();
    key(d.input, 'Enter');
    expect(calls.chosen.length).toBe(1);
    ctl.closeTransient();
    const kind = calls.chosen[0]!.kind === 'route' ? 'route' : 'stop';
    expect(events).toEqual([
      {
        name: 'search_ended',
        properties: { mode: 'route_keypad', outcome: 'chose', chosen: kind, rank: '1', last: 'results', saw_empty: 'no' },
      },
    ]);
  });

  it('reports a search left on an empty list as abandoned with last: empty', () => {
    const events: AnalyticsEvent[] = [];
    const { ctl, d } = setup({ analytics: { track: event => events.push(event) } });
    type(d.input, '不存在的搜尋嘗試');
    vi.advanceTimersByTime(SEARCH_INPUT_DEBOUNCE_MS);
    ctl.closeTransient();
    expect(events).toEqual([
      {
        name: 'search_ended',
        properties: { mode: 'text', outcome: 'abandoned', chosen: 'none', rank: 'none', last: 'empty', saw_empty: 'yes' },
      },
    ]);
  });

  it('reports a dismissed attempt that was waiting for stop data as unavailable', async () => {
    const events: AnalyticsEvent[] = [];
    let loaded = false,
      ready!: () => void;
    const { ctl, d } = setup({
      analytics: { track: event => events.push(event) },
      dataLoaded: () => loaded,
      dataReady: new Promise<void>(resolve => {
        ready = resolve;
      }),
    });
    type(d.input, '信義敦化');
    vi.advanceTimersByTime(SEARCH_INPUT_DEBOUNCE_MS);
    expect(ctl.dismiss()).toBe(true);
    loaded = true;
    ready();
    await vi.runAllTimersAsync();
    expect(events).toEqual([
      {
        name: 'search_ended',
        properties: { mode: 'text', outcome: 'unavailable', chosen: 'none', rank: 'none', last: 'loading', saw_empty: 'no' },
      },
    ]);
  });

  it('reports a search dismissed while only the places were loading as abandoned, not unavailable', () => {
    const events: AnalyticsEvent[] = [];
    const { ctl, d } = setup({
      analytics: { track: event => events.push(event) },
      places: {
        wants: () => true,
        state: () => 'loading',
        ensure: () => {},
        rows: () => [],
        html: rows => placeRowsHtml(rows, 'zh-Hant'),
        refine: () => Promise.resolve(false),
        retry: () => {},
        choose: () => {},
      },
    });
    type(d.input, '不存在的搜尋嘗試');
    vi.advanceTimersByTime(SEARCH_INPUT_DEBOUNCE_MS);
    ctl.closeTransient();
    expect(events[0]?.properties).toMatchObject({ outcome: 'abandoned', last: 'loading' });
  });

  it('says places could not be loaded instead of "no match", and tries again from there', () => {
    let state: 'failed' | 'loading' = 'failed';
    const retry = vi.fn(() => void (state = 'loading'));
    const { d } = setup({
      places: {
        wants: () => true,
        state: () => state,
        ensure: () => {},
        rows: () => [],
        html: rows => placeRowsHtml(rows, 'zh-Hant'),
        refine: async () => false,
        retry,
        choose: () => {},
      },
    });
    d.input.focus();
    type(d.input, '信義路五段7號');
    vi.advanceTimersByTime(SEARCH_INPUT_DEBOUNCE_MS);
    expect(d.results.textContent).toContain('無法載入地點和地址');
    expect(d.results.textContent).not.toContain('找不到');
    expect(d.status.textContent).toBe('無法載入地點和地址');
    const button = d.results.querySelector<HTMLElement>('.place-retry')!;
    const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    button.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true); // the box keeps focus and the keyboard
    button.click();
    expect(retry).toHaveBeenCalledTimes(1);
    expect(d.results.textContent).toContain('地點資料載入中…');
    expect(d.status.textContent).toBe('地點資料載入中…');
    expect(document.activeElement).toBe(d.input);
  });

  it('keeps a keyboard retry in the search box, and says a failure beside the other results', () => {
    let state: 'failed' | 'loading' = 'failed';
    const { ctl, d } = setup({
      places: {
        wants: () => true,
        state: () => state,
        ensure: () => {},
        rows: () => [],
        html: rows => placeRowsHtml(rows, 'zh-Hant'),
        refine: async () => false,
        retry: () => void (state = 'loading'),
        choose: () => {},
      },
    });
    type(d.input, '信義敦化');
    vi.advanceTimersByTime(SEARCH_INPUT_DEBOUNCE_MS);
    expect(ctl.hits.length).toBeGreaterThan(0);
    expect(d.status.textContent).toMatch(/。無法載入地點和地址$/);
    const button = d.results.querySelector<HTMLElement>('.place-retry')!;
    button.focus();
    expect(document.activeElement).toBe(button);
    button.click();
    expect(document.activeElement).toBe(d.input); // not the first result
    state = 'failed';
    const shown = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {});
    ctl.render();
    expect(shown).toHaveBeenCalledTimes(1);
    ctl.render(); // a later redraw leaves the list where the rider scrolled it
    expect(shown).toHaveBeenCalledTimes(1);
    d.results.querySelector<HTMLElement>('.place-retry')!.click();
    d.results.dispatchEvent(new Event('touchmove')); // reading on while it loads
    state = 'failed';
    ctl.render();
    expect(d.results.querySelector('.place-retry')).not.toBeNull();
    expect(shown).toHaveBeenCalledTimes(1);
    shown.mockRestore();
  });

  it('loads a missing county\u2019s house numbers again though no row shown waits for them', () => {
    let numbers: PlaceRow['numbers'] = 'failed';
    const refine = vi.fn(async () => false);
    const found: PlaceRow = {
      key: 'a',
      kind: 'address',
      name: '中華路100號',
      sub: '新北市三重區',
      lat: 25.06,
      lon: 121.49,
      approx: false,
      pending: false,
      inArea: true,
      distM: null,
      credit: '',
    };
    const { d } = setup({
      places: {
        wants: () => true,
        state: () => 'ready',
        ensure: () => {},
        rows: () => [{ ...found, numbers }],
        html: rows => placeRowsHtml(rows, 'zh-Hant'),
        refine,
        retry: () => void (numbers = 'loading'),
        choose: () => {},
      },
    });
    type(d.input, '中華路100號');
    vi.advanceTimersByTime(SEARCH_INPUT_DEBOUNCE_MS);
    expect(d.status.textContent).toContain('無法載入門牌');
    const before = refine.mock.calls.length;
    d.results.querySelector<HTMLElement>('.place-retry')!.click();
    expect(refine).toHaveBeenCalledTimes(before + 1);
    expect(d.results.textContent).toContain('正在載入門牌…');
  });

  it('still says other cities are loading when places failed', () => {
    const { d } = setup({
      regionsLoading: () => true,
      places: {
        wants: () => true,
        state: () => 'failed',
        ensure: () => {},
        rows: () => [],
        html: rows => placeRowsHtml(rows, 'zh-Hant'),
        refine: async () => false,
        retry: () => {},
        choose: () => {},
      },
    });
    type(d.input, '信義路五段7號');
    vi.advanceTimersByTime(SEARCH_INPUT_DEBOUNCE_MS);
    expect(d.results.textContent).toContain('其他縣市');
    expect(d.results.querySelector('.place-retry')).not.toBeNull();
  });

  it('redraws an open list when the house numbers arrive, and never reopens one closed since (a stop was chosen)', async () => {
    let loaded = (_: boolean) => {};
    const row = (pending: boolean): PlaceRow => ({
      key: 'a',
      kind: 'address',
      name: '松仁路1號',
      sub: '',
      lat: 25.03,
      lon: 121.56,
      approx: true,
      pending,
      inArea: true,
      distM: null,
      credit: '',
    });
    let rows = [row(true)];
    const { ctl, d, calls } = setup({
      places: {
        wants: () => true,
        state: () => 'ready',
        ensure: () => {},
        rows: () => rows,
        html: rows => placeRowsHtml(rows, 'zh-Hant'),
        refine: () => new Promise(r => (loaded = r)),
        retry: () => {},
        choose: () => {},
      },
    });
    const search = () => {
      rows = [row(true)];
      type(d.input, '信義敦化');
      vi.advanceTimersByTime(SEARCH_INPUT_DEBOUNCE_MS);
      rows = [row(false)];
    };
    search();
    loaded(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(ctl.placeRows[0]!.pending).toBe(false);
    expect(ctl.isOpen).toBe(true);

    search();
    ctl.closeTransient(); // what opening a stop does; the box keeps its text for Back
    const opened = calls.open;
    loaded(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(ctl.isOpen).toBe(false);
    expect(calls.open).toBe(opened);
  });
});
