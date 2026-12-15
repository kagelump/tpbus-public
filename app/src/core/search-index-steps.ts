// The search index for the catalog in use, built when idle in short steps, one per task (core/search searchIndexSteps). Built in one
// call it held the main thread for 280-570 ms on a 4x slowed CPU, a few seconds after launch and again after an adopted refresh, and
// showed up as `search_index` UI stalls (docs/architecture/analytics-and-observability.md). Clock and timer are injectable for tests.
import type { Place, StaticIndex } from './types';
import { searchIndexSteps, type SearchIndex } from './search';

export interface SteppedSearchIndexDeps {
  /** The catalog in use (the index is rebuilt when this changes identity). */
  index(): StaticIndex;
  places(): readonly Place[];
  /** Runs one step, or a build finished at once: the app wraps it in work('search_index'). */
  run<T>(fn: () => T): T;
  /** Queues the next step on a new task. Default: setTimeout(fn, 0). */
  later?(fn: () => void): void;
  /** Timing log for each step (perf tlog). */
  log?(label: string, since: number): void;
  now?(): number;
}

type Building = { i: StaticIndex; steps: Generator<void, SearchIndex, void>; then?: () => void };

export class SteppedSearchIndex {
  private built: { i: StaticIndex; v: SearchIndex } | null = null;
  private building: Building | null = null;

  constructor(private readonly deps: SteppedSearchIndexDeps) {}

  /** The index for the catalog in use. A search cannot wait, so one not built yet is built now, finishing a prewarm in progress. */
  get(): SearchIndex {
    const i = this.deps.index();
    if (this.built?.i !== i) {
      const b = this.building?.i === i ? this.building : null;
      this.building = null;
      const steps = b?.steps ?? searchIndexSteps(i, this.deps.places());
      this.built = { i, v: this.timed('lazy', () => drain(steps)) };
      b?.then?.();
    }
    return this.built.v;
  }

  /** Builds the index one step per task, then calls `then`. Already built: `then` at once; already stepping for this catalog: goes on. */
  prewarm(then?: () => void): void {
    const i = this.deps.index();
    if (this.built?.i === i) return then?.();
    if (this.building?.i === i) {
      this.building.then = then;
      return;
    }
    const b: Building = (this.building = { i, steps: searchIndexSteps(i, this.deps.places()), then });
    const step = () => {
      if (this.building !== b) return; // finished by a search, dropped, or replaced by a newer catalog's
      // Let go of it while it steps: a step that throws leaves a generator that is done with no index, which a search must not drain.
      this.building = null;
      const r = this.timed('step', () => b.steps.next());
      if (!r.done) {
        this.building = b;
        return void (this.deps.later ?? (fn => setTimeout(fn, 0)))(step);
      }
      this.built = { i, v: r.value };
      b.then?.();
    };
    step();
  }

  /** The catalog changed: let go of the old index and stop a build in progress. */
  drop(): void {
    this.built = null;
    this.building = null;
  }

  private timed<T>(what: 'lazy' | 'step', fn: () => T): T {
    const now = this.deps.now ?? (() => performance.now());
    const t = now();
    try {
      return this.deps.run(fn);
    } finally {
      this.deps.log?.(`buildSearchIndex (${what})`, t);
    }
  }
}

function drain<T>(g: Generator<void, T, void>): T {
  for (;;) {
    const r = g.next();
    if (r.done) return r.value;
  }
}
