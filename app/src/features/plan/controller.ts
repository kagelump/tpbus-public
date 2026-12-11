// features/plan/controller: the journey planner sheet's session, headless (D7): where the rider is going, from where, the plan and the
// option shown. It plans at once from the published headways, then again once the live arrivals at the stops near the origin are in, so
// the first bus's wait is the feed's where it has one. No DOM, no map, no navigation: the screen shows what `view` holds.
import { store, type ReadStore } from '../../core/store';
import type { Lang } from '../../core/i18n';
import { accessLocations, liveArrivals, liveWait } from '../../core/planner/live';
import { buildTransitNetwork, type TransitNetwork } from '../../core/planner/network';
import { ACCESS_MAX_M, plan, type Itinerary, type Plan } from '../../core/planner/router';
import type { ArrivalsResult, StaticIndex } from '../../core/types';
import { optionSteps, presentPlan, type OptionRow, type PlanDestination, type PlanStep } from './model';

/** Where the plan starts: the rider's own fix, or the map's centre when there is none fresh enough. */
export interface PlanOrigin {
  lat: number;
  lon: number;
  kind: 'you' | 'map';
}

export interface PlanView {
  destination: PlanDestination | null;
  origin: PlanOrigin | null;
  /** `loading`: no plan yet; `ready`: options (maybe none, see `plan.empty`); `live`: refined with live arrivals. */
  status: 'idle' | 'loading' | 'ready' | 'live';
  plan: Plan | null;
  /** The options shown (near-duplicates hidden unless `showAll`), and their itineraries, index for index. */
  rows: OptionRow[];
  itineraries: Itinerary[];
  /** Options left out as similar to a shown one. */
  hidden: number;
  showAll: boolean;
  selectedKey: string | null;
  /** The selected option's timeline: walks, rides and the changes between them. */
  steps: PlanStep[];
}

export interface PlanControllerDeps {
  index(): StaticIndex;
  lang(): Lang;
  /** The trusted current time (epoch ms). */
  now(): number;
  /** Live arrivals at these boarding sides (the data worker's `arrivals`). */
  arrivals(locationIds: string[]): Promise<ArrivalsResult>;
}

const IDLE: PlanView = {
  destination: null,
  origin: null,
  status: 'idle',
  plan: null,
  rows: [],
  itineraries: [],
  hidden: 0,
  showAll: false,
  selectedKey: null,
  steps: [],
};

export class PlanController {
  private readonly s = store<PlanView>(IDLE);
  readonly view: ReadStore<PlanView> = this.s;
  private net: { index: StaticIndex; net: TransitNetwork } | null = null;
  private run = 0;

  constructor(private readonly d: PlanControllerDeps) {}

  /** The network for the current index, built once per index (about 0.1 s and 3 MB for Taipei and New Taipei). */
  private network(): TransitNetwork {
    const index = this.d.index();
    if (this.net?.index !== index) this.net = { index, net: buildTransitNetwork(index) };
    return this.net.net;
  }

  /** Plan to `destination` from `origin`; `selectedKey` keeps an option shown before (Back). Resolves when the live pass is done. */
  async start(destination: PlanDestination, origin: PlanOrigin, selectedKey: string | null = null): Promise<void> {
    const run = ++this.run;
    this.s.set({ ...IDLE, destination, origin, status: 'loading', selectedKey });
    if (!this.d.index()) return; // the stop catalog is still loading: stay on "planning" rather than throw
    const net = this.network();
    const departAt = this.d.now();
    const req = { from: { lat: origin.lat, lon: origin.lon }, to: { lat: destination.lat, lon: destination.lon }, departAt };
    this.apply(plan(net, req), 'ready');
    let live: ArrivalsResult;
    try {
      live = await this.d.arrivals(accessLocations(net, req.from, ACCESS_MAX_M));
    } catch {
      return; // the headway plan stands, each wait labelled as such
    }
    if (run !== this.run) return;
    const now = this.d.now();
    this.apply(plan(net, { ...req, departAt: now }, { wait: liveWait(liveArrivals(live), now) }), 'live');
  }

  private apply(p: Plan, status: PlanView['status']) {
    const v = this.s.get();
    const shown = presentPlan(p, this.d.index(), this.d.lang(), v.showAll);
    const rows = shown.options.map(o => o.row);
    const selectedKey = v.selectedKey && rows.some(r => r.key === v.selectedKey) ? v.selectedKey : (rows[0]?.key ?? null);
    this.put({ ...v, status, plan: p, rows, itineraries: shown.options.map(o => o.itinerary), hidden: shown.hidden, selectedKey });
  }

  /** Set the view, with the selected option's timeline worked out. */
  private put(v: PlanView) {
    const i = v.rows.findIndex(r => r.key === v.selectedKey);
    const it = i >= 0 ? v.itineraries[i] : undefined;
    const steps = it ? optionSteps(it, this.d.index(), this.d.lang(), v.origin?.kind === 'you', v.destination?.name ?? '') : [];
    this.s.set({ ...v, steps });
  }

  select(key: string): void {
    const v = this.s.get();
    if (v.selectedKey !== key && v.rows.some(r => r.key === key)) this.put({ ...v, selectedKey: key });
  }

  /** The option shown, with its itinerary. */
  selected(): { row: OptionRow; itinerary: Itinerary } | null {
    const v = this.s.get();
    const i = v.rows.findIndex(r => r.key === v.selectedKey);
    return i >= 0 ? { row: v.rows[i]!, itinerary: v.itineraries[i]! } : null;
  }

  /** Show the options hidden as similar too. */
  showAll(): void {
    const v = this.s.get();
    if (v.showAll) return;
    this.s.set({ ...v, showAll: true });
    if (v.plan) this.apply(v.plan, v.status);
  }

  /** The language changed: the same plan, reworded. */
  relabel(): void {
    const v = this.s.get();
    if (v.plan) this.apply(v.plan, v.status);
  }

  release(): void {
    this.run++;
    this.s.set(IDLE);
  }
}
