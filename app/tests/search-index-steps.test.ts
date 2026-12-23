// The search index built in steps (core/search searchIndexSteps) and pre-warmed one step per task (core/search-index-steps), so it
// never holds the main thread for the whole build (`search_index` UI stalls a few seconds after launch). On the bundled seed: the
// stepped build is the same index, and a search issued mid-prewarm still gets it.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { migrateStaticIndex } from '../src/data/cache';
import { buildCatalog } from '../src/core/catalog';
import { buildSearchIndex, norm, oneStation, search, searchIndexSteps, SEARCH_INDEX_STEP, type SearchIndex } from '../src/core/search';
import { SteppedSearchIndex } from '../src/core/search-index-steps';
import type { Place, StaticIndex } from '../src/core/types';

const seed = migrateStaticIndex(
  JSON.parse(gunzipSync(readFileSync(new URL('../public/seed-static.json.gz', import.meta.url))).toString()),
)!.index;
const places = buildCatalog(seed).places;

function drainCounting(g: Generator<void, SearchIndex, void>): { v: SearchIndex; steps: number } {
  let steps = 0;
  for (;;) {
    steps++;
    const r = g.next();
    if (r.done) return { v: r.value, steps };
  }
}

/** A fake event loop: each queued callback is one task. */
function fakeLoop() {
  const queue: (() => void)[] = [];
  return {
    queue,
    later: (fn: () => void) => void queue.push(fn),
    /** Runs one task; returns false when none is queued. */
    task: () => {
      const fn = queue.shift();
      fn?.();
      return !!fn;
    },
  };
}

describe('searchIndexSteps', () => {
  it('yields at least once per 250 places and drains to the same index as buildSearchIndex', () => {
    const { v, steps } = drainCounting(searchIndexSteps(seed, places));
    expect(places.length).toBeGreaterThan(2000);
    expect(steps).toBeGreaterThanOrEqual(Math.ceil(places.length / SEARCH_INDEX_STEP));
    expect(v).toEqual(buildSearchIndex(seed, places));
  });

  it('keeps the old route order and alias keys (a shared collator, normalised once per string)', () => {
    const v = buildSearchIndex(seed, places);
    const old = Object.values(seed.routes)
      .map(r => r.id)
      .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
    expect(v.routes.map(r => r.id)).toEqual(old);
    for (const e of v.places.slice(0, 200)) {
      const raw = e.p.locations.flatMap(l => [l.nameEn, ...(seed.visitsByLocation[l.id] ?? []).flatMap(x => [x.nameEn, x.name])]);
      // Last, a district office's name without its 區 (土城公所), when it is one.
      const k = norm(e.p.name),
        short = k.replace(/^((?:捷運)?..)區(?=公所|行政)/u, '$1');
      const said = [...raw, e.p.name, e.p.nameEn].filter((s): s is string => !!s?.trim());
      expect(e.aliases).toEqual([...new Set([...said.flatMap(s => [norm(s), norm(oneStation(s))]), ...(short === k ? [] : [short])])]);
    }
  });

  it('builds an empty catalog in one go', () => {
    const empty = { ...seed, routes: {} } as StaticIndex;
    expect(drainCounting(searchIndexSteps(empty, [])).v).toEqual({ places: [], routes: [] });
  });
});

describe('SteppedSearchIndex', () => {
  const make = (index: () => StaticIndex = () => seed, ps: () => readonly Place[] = () => places) => {
    const loop = fakeLoop();
    let runs = 0;
    const si = new SteppedSearchIndex({
      index,
      places: ps,
      run: fn => {
        runs++;
        return fn();
      },
      later: loop.later,
    });
    return { si, loop, runs: () => runs };
  };

  it('prewarms one step per task, each in its own run (work span), then calls back once', () => {
    const { si, loop, runs } = make();
    let done = 0;
    si.prewarm(() => done++);
    let tasks = 1; // prewarm itself ran the first step
    expect(runs()).toBe(1);
    while (loop.task()) {
      tasks++;
      expect(runs()).toBe(tasks); // never more than one step in a task
      expect(loop.queue.length).toBeLessThanOrEqual(1);
    }
    expect(tasks).toBeGreaterThanOrEqual(Math.ceil(places.length / SEARCH_INDEX_STEP));
    expect(done).toBe(1);
    expect(si.get()).toEqual(buildSearchIndex(seed, places));
    expect(runs()).toBe(tasks); // already built: get() builds nothing
  });

  it('a search mid-prewarm finishes the build at once and gets the full index', () => {
    const { si, loop } = make();
    let done = 0;
    si.prewarm(() => done++);
    loop.task();
    loop.task();
    const v = si.get();
    expect(v).toEqual(buildSearchIndex(seed, places));
    expect(search(v, '台北車站', 5, 'zh-Hant').length).toBeGreaterThan(0);
    expect(done).toBe(1);
    while (loop.task()); // the queued step sees the build was finished and stops
    expect(done).toBe(1);
    expect(si.get()).toBe(v);
  });

  it('a second prewarm for the same catalog carries on; a dropped or changed catalog stops the old build', () => {
    let ix = seed;
    const { si, loop } = make(() => ix);
    si.prewarm();
    loop.task();
    si.prewarm(); // no restart: still one chain
    expect(loop.queue.length).toBe(1);
    si.drop();
    while (loop.task());
    const small = { ...seed, routes: {} } as StaticIndex;
    ix = small;
    const v = si.get(); // nothing kept from the dropped build
    expect(v.routes).toEqual([]);
  });

  it('a prewarm step that throws leaves nothing half built: the next search builds the index afresh', () => {
    const bad = [...places];
    Object.defineProperty(bad, SEARCH_INDEX_STEP + 1, {
      get() {
        throw new Error('bad place');
      },
    });
    let ps: readonly Place[] = bad;
    const { si, loop } = make(undefined, () => ps);
    si.prewarm();
    expect(() => {
      while (loop.task());
    }).toThrow('bad place');
    ps = places;
    expect(si.get()).toEqual(buildSearchIndex(seed, places));
  });

  it('already built: prewarm calls back at once without stepping', () => {
    const { si, loop, runs } = make();
    si.get();
    let done = 0;
    si.prewarm(() => done++);
    expect(done).toBe(1);
    expect(loop.queue.length).toBe(0);
    expect(runs()).toBe(1);
  });
});
