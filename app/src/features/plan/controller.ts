// features/plan/controller: the journey planner sheet's session, headless (D7): the trip (from, to, when), the plan and the option
// shown. It plans at once from the published headways, then again once the live arrivals at the stops near the start are in, so the
// first bus's wait is the feed's where it has one. A leave-at trip skips the live pass: its waits are frequency estimates and say so.
// No DOM, no map, no navigation: the screen shows what `view` holds.
//
// Trip setup (design of 2026-12-11, /mnt/project-files/journey-planner/trip-setup-design.md): either end is the rider's location, a
// place, a stop or a point on the map; the rider can swap them and choose when to leave. "Your location" is resolved here when
// planning: a fresh fix, else a recent one labelled with its time, else no plan until the rider chooses a start (never a silent plan
// from the map's centre).
import { store, type ReadStore } from '../../core/store';
import { distM } from '../../core/geo';
import { tr, type Lang } from '../../core/i18n';
import { taipeiClock } from '../../core/intercity-schedule';
import { LAST_FIX_MAX_MS } from '../../core/user-fix';
import { endpointKey, type PlanEndpoint } from '../../core/navigation';
import {
  accessLocations,
  hopeful,
  liveArrivals,
  liveWait,
  newsRow,
  ridesToAsk,
  tonightWait,
  type LiveArrival,
  type RideToAsk,
} from '../../core/planner/live';
import { lastStart, mayBeLast } from '../../core/planner/last-way';
import { holidayNote, type HolidayNote } from '../../core/planner/holiday';
import { boardsToday, learnOff, markOff, ridesOff, type OffToday } from '../../core/planner/off-today';
import { cityAt, planGaps, type PlanGaps } from '../../core/city-gaps';
import { buildTransitNetwork, TRANSFER_MAX_M, walkSeconds, withWalkTransfers, type TransitNetwork } from '../../core/planner/network';
import {
  ACCESS_MAX_M,
  plan,
  type Itinerary,
  type Plan,
  type PlannerWalks,
  type PlanRequest,
  type RideLeg,
} from '../../core/planner/router';
import { boardingsOf, laterDepartures, type Later } from '../../core/planner/later';
import { tripEnd } from '../../core/planner/poles';
import type { WaitProvider } from '../../core/planner/timing';
import { itineraryFare } from '../../core/planner/fares';
import { DEFAULT_RIDER } from '../../core/fares/types';
import type { FareRegistry } from '../../core/fares/engine';
import type { WalkProvider } from '../../core/walking/provider';
import { buildTransfersInSlices } from '../../core/walking/transfers';
import type { ArrivalsResult, StaticIndex } from '../../core/types';
import { patternKey } from '../../core/intercity';
import type { MetroNetwork } from '../../core/metro';
import { planArriveBy } from '../../core/planner/arrive-by';
import { beats, firstMorningRide, mayWait, type FirstRide } from '../../core/planner/first';
import { withDepartures, type CityDays } from '../../core/planner/departures';
import type { LiveSites } from './live-sites';
import { rideBucket, timedNetwork, type RideTimes } from '../../core/planner/ride-times';
import { taipeiServiceDay } from '../../core/timetable';
import {
  endpointName,
  fareSummaryText,
  fareQuote,
  pickOption,
  type FareQuote,
  type FirstOption,
  firstOption,
  optionSteps,
  presentPlan,
  type FareOf,
  type OptionRow,
  type PlanStep,
} from './model';

/** Where the rider is, as the planner may use it. */
export type Here =
  | { kind: 'fresh'; lat: number; lon: number }
  /** An older fix (up to LAST_FIX_MAX_MS): usable, but said with its time. */
  | { kind: 'last'; lat: number; lon: number; at: number }
  /** Permission is granted and a fix is on its way. */
  | { kind: 'locating' }
  | { kind: 'none'; denied: boolean };

/** How long to wait for a fix before asking for a start instead (design 2.1 rule 2). */
export const LOCATE_WAIT_MS = 3000;
/** Ends closer than this are the same place. */
export const SAME_PLACE_M = 30;
/** Ends closer than this are "just walk": only the walk and faster options show. */
export const VERY_CLOSE_M = 250;
/** A chosen time closer than this to now is "now". */
export const LEAVE_NOW_SNAP_MS = 5 * 60_000;
/** The rider has moved this far from where "your location" was planned. */
export const MOVED_M = 150;
/** On return to the app, a depart-now plan older than this is planned again. */
export const RESUME_REPLAN_MS = 60_000;

export interface PlanTrip {
  from: PlanEndpoint | null;
  to: PlanEndpoint | null;
  /** Leave at (epoch ms); null: now. */
  departAt: number | null;
  /** `departAt` is when to be there by, not when to leave. */
  arrive?: true;
}

/** A trip end resolved to a point, with its name. */
export interface ResolvedEnd {
  lat: number;
  lon: number;
  name: string;
  /** The rider's own location. */
  you: boolean;
  /** Set when "your location" is an older fix: when it was taken. */
  lastAt?: number;
}

/** Why there is no plan to show: an end is missing or the ends are the same. */
export type PlanProblem = 'noOrigin' | 'noDestination' | 'noLocation' | 'locationDenied' | 'same';

/** The one-line notice above the options. */
export type PlanNotice = { kind: 'lastFix'; at: string } | { kind: 'timePassed' } | { kind: 'moved' };

/** The status slot beside the time chip. */
export type LiveNote = 'updating' | 'updated' | 'failed' | 'offline' | null;

export interface PlanView {
  trip: PlanTrip;
  from: ResolvedEnd | null;
  to: ResolvedEnd | null;
  /**
   * `locating`: waiting for a fix; `blocked`: no plan, see `problem`; `loading`: no plan yet; `ready`: options (maybe none, see
   * `plan.empty`); `live`: refined with live arrivals.
   */
  status: 'idle' | 'locating' | 'blocked' | 'loading' | 'ready' | 'live';
  problem: PlanProblem | null;
  notice: PlanNotice | null;
  liveNote: LiveNote;
  /** The ends are within VERY_CLOSE_M: the walk is always an option, with only what beats it. */
  close: boolean;
  /** When the plan was made (epoch ms). */
  plannedAt: number;
  plan: Plan | null;
  /** At night with no way to go now (the plan is then empty): the first departure that gets there. */
  first: FirstOption | null;
  /** The options shown (near-duplicates hidden unless `showAll`), and their itineraries, index for index. */
  rows: OptionRow[];
  itineraries: Itinerary[];
  /** Options left out as similar to a shown one. */
  hidden: number;
  showAll: boolean;
  selectedKey: string | null;
  /** The rider chose the selected option (a tap, or the option they came back to): a new plan keeps it; otherwise it shows the best. */
  selectedByUser: boolean;
  /** The option the rider chose is no longer among the options: another is shown, and the sheet says so. */
  optionGone: boolean;
  /** The selected option's timeline: walks, rides and the changes between them. */
  steps: PlanStep[];
  /** The selected option's fare line; null for a walk, and until fares are loaded. */
  fareSummary: string | null;
  /** The plan included the MRT (its network was in): the empty states speak of trains as well as buses. */
  withMetro: boolean;
  /** What the plan leaves out where it starts or ends (core/city-gaps). */
  gaps: PlanGaps;
  /** It is for a public holiday: what that means for its buses (core/planner/holiday). */
  holiday: HolidayNote;
  /** The options are the night's last ways there: the latest start that still makes it. `now`: that time has come. Null while not known. */
  lastStart: { at: number; now: boolean } | null;
}

export interface PlanControllerDeps {
  index(): StaticIndex;
  lang(): Lang;
  /** The trusted current time (epoch ms). */
  now(): number;
  /** Taipei's and New Taipei's live arrivals at these boarding sides (the data worker's `arrivals`). */
  arrivals(locationIds: string[]): Promise<ArrivalsResult>;
  /** The other cities' and the coaches' live sites (services/intercity), asked one route direction at a time. Absent: not asked. */
  sites?: LiveSites;
  /** Where the rider is now. */
  here(): Here;
  /** Resolves with a fix once one arrives, or with `here()` after `ms`. */
  waitForFix(ms: number): Promise<Here>;
  /** The network is reachable (false: plan from frequencies and say so). */
  online(): boolean;
  /** Fares, once fare data ships. */
  fareOf?: FareOf;
  /**
   * Load the fare registry (both cities' fare feeds), good for whatever index comes later. Rejects when a feed fails: fares stay as they
   * were and the next plan tries again.
   */
  loadFares?: () => Promise<FareRegistry>;
  /**
   * The walking map (core/walking, loaded on the first plan). Until it is in, or if it fails, walks are straight-line estimates and
   * say so; once it is in, the plan shown is worked out again with walks along it.
   */
  walks?: () => Promise<WalkProvider>;
  /** Yields to the page between slices of preparing the walking map (default: a macrotask). */
  pause?: () => Promise<void>;
  /**
   * The MRT and light-rail network (features/metro, its own chunk), planned with the buses by the same router; null where the app may
   * not show the MRT yet (an older native build). Absent: buses only.
   */
  metro?: () => Promise<MetroNetwork | null>;
  /**
   * Measured ride times and headways (core/planner/ride-times.ts, public/geo/ride-times.json), loaded in the background with the first
   * plan; until they are in (or if they fail) the network's own estimates plan. Absent: the estimates.
   */
  rideTimes?: () => Promise<RideTimes | null>;
  /**
   * The departures the cities publish for the service day of `at` (epoch ms), for the waits of routes that publish no headway
   * (core/planner/departures.ts), less those of the cities in `have`; null when none can be read, and those waits are guessed. Absent:
   * guessed.
   */
  departures?: (q: { at: number; have: CityDays }) => Promise<CityDays | null>;
}

/**
 * The planner asks these sites about at most this many route directions a plan, in this many rounds (a bus found far off makes the next
 * best option worth asking about), and waits this long in all. One of the sites blocks a phone that asks about 45 times a minute
 * (services/intercity FEED_LIMITS), and the stop cards ask too.
 */
export const MAX_ASKED = 16;
const ASK_ROUNDS = 3;
export const ASK_WAIT_MS = 8000;

/** The first plan waits this long for the MRT network (a 90 KB file the app ships); a later arrival plans the trip shown again. */
const METRO_WAIT_MS = 1500;
/**
 * The first plan also waits this long for the walking map being prepared: straight-line walks run short, so a plan made with them
 * changes its numbers, and maybe its order, seconds later.
 */
const WALK_WAIT_MS = 2500;
/**
 * And this long for the feed to say which of a plan's buses do not run today (a later answer plans the trip shown again), for this many
 * plans: without a bus that does not run, the next best may be another.
 */
const OFF_WAIT_MS = 2500;
const OFF_ROUNDS = 5;
/** A feed still on its way (New Taipei's, past its short grace) is asked again after this long, this many times. */
const OFF_AGAIN_MS = 1000;
const OFF_ASKS = 6;
/** What the feed said of that is asked for again after this long. */
const OFF_MAX_AGE_MS = 15 * 60_000;

/** The walking graph's transfers over a network's stops (core/walking buildTransfers). */
type WalkTransfers = Parameters<typeof withWalkTransfers>[1];

/** How often a plan opened before the stop catalog looks for it. */
const INDEX_POLL_MS = 200;
/** Walking transfers by the walking map: the straight-line limit's time plus a minute, and a detour's worth of metres. */
const WALK_TRANSFER_MAX_S = walkSeconds(TRANSFER_MAX_M) + 60;
const WALK_TRANSFER_MAX_M = TRANSFER_MAX_M * 1.3;
/** Fares older than this are loaded again with the next plan (the feeds are updated daily); until then the old ones stand. */
const FARES_MAX_AGE_MS = 24 * 3600_000;
/** Days of published departures kept: today's, and those the rider plans for. */
const MAX_DEPARTURE_DAYS = 3;

/** A network to plan on, and the walking map for it once ready (absent: straight-line walks). */
interface Planning {
  net: TransitNetwork;
  walks?: PlannerWalks;
}

const IDLE: PlanView = {
  trip: { from: null, to: null, departAt: null },
  from: null,
  to: null,
  status: 'idle',
  problem: null,
  notice: null,
  liveNote: null,
  close: false,
  plannedAt: 0,
  plan: null,
  first: null,
  rows: [],
  itineraries: [],
  hidden: 0,
  showAll: false,
  selectedKey: null,
  selectedByUser: false,
  optionGone: false,
  steps: [],
  fareSummary: null,
  withMetro: false,
  gaps: { metro: null, busOnly: false },
  holiday: null,
  lastStart: null,
};

export class PlanController {
  private readonly s = store<PlanView>(IDLE);
  readonly view: ReadStore<PlanView> = this.s;
  private net: {
    index: StaticIndex;
    metro: MetroNetwork | null;
    net: TransitNetwork;
    walked: { net: TransitNetwork; walks: PlannerWalks; transfers: WalkTransfers } | null;
  } | null = null;
  /** The MRT network once in (null: not yet, not allowed, or unreadable), and its load. */
  private metro: MetroNetwork | null = null;
  private metroLoad: Promise<MetroNetwork | null> | null = null;
  /** A load came back empty or failed: later plans ask again in the background but no longer wait for it. */
  private metroMissed = false;
  private run = 0;
  /** Measured ride times once in, and their load. */
  private rideTimes: RideTimes | null = null;
  private rideTimesLoad: Promise<unknown> | null = null;
  /** A load came back empty or failed: asked for again at the next start, not at every plan or network() call. */
  private rideTimesMissed = false;
  /**
   * The published departures by service day (a plan for tomorrow and the live rows of now need two): those in so far, their load, and
   * whether to ask for the missing ones (at first, then at each start).
   */
  private readonly departures = new Map<string, { city: CityDays | null; load: Promise<unknown> | null; ask: boolean }>();
  /** The network timed for each time bucket and service day asked for, from one set of measurements (cleared when any of it changes). */
  private timed: {
    base: TransitNetwork;
    rt: RideTimes | null;
    paths: StaticIndex['routeIdByPath'];
    by: Map<string, { city: CityDays | null; net: TransitNetwork }>;
  } | null = null;
  /** The walking map: loading, loaded, or failed (null: not asked for yet). */
  private walkLoad: Promise<WalkProvider | null> | null = null;
  /** The network whose walking transfers are being prepared. */
  private walkPrep: TransitNetwork | null = null;
  /** Settles when the walking map's preparation for `walkPrep` is over, used or not. */
  private walkReady: Promise<void> | null = null;
  /** The plan screen already waited for the walking map once (WALK_WAIT_MS): later plans don't wait again until it is released. */
  private walkWaited = false;
  /**
   * The option the rider chose, missing from the timetable pass while the live pass is on its way: it may come back there, so the
   * choice is kept until the final pass says it is gone.
   */
  private wanted: string | null = null;
  /** The last plan's request and live waits (`live`: made with live times), to plan again once walks are ready. */
  private last: { run: number; req: PlanRequest; wait?: WaitProvider; live?: true; arrive?: true } | null = null;

  /** The waits for a later start tonight, once live times have come: the first departure named and the trip planned for it skip the same buses. */
  private tonight: WaitProvider | undefined;

  /**
   * The fare registry, once loaded, and when. It outlives the index: the fresh index that replaces the launch one must not take the
   * prices off the plan shown. A failed load is not kept, so the next plan tries again.
   */
  private fares: { at: number; reg: FareRegistry } | null = null;
  private faresLoading = false;
  /** For a night trip with no way to go now: the first departure of the morning, once looked for (null: none found). */
  private first: { run: number; ride: FirstRide | null } | null = null;
  /** The latest search for it. */
  private search = 0;
  /** The network the shown plan was made on: its rides are positions in that network's stop lists, which a later index may change. */
  private plannedOn: TransitNetwork | null = null;

  /** The city buses the live feed says do not run today, and the network with them marked. */
  private off: OffToday | null = null;
  /** Since when `off` was put together. */
  private offAt = 0;
  private marked: { from: TransitNetwork; off: OffToday | null; net: TransitNetwork } | null = null;
  /** The route directions this run asked the feed about, each with its answer's arrival. */
  private offAsked: { run: number; keys: Map<string, Promise<void>> } = { run: 0, keys: new Map() };

  constructor(private readonly d: PlanControllerDeps) {}

  /** The network for the current index, with the walking map's transfers once they are ready, timed for now. */
  network(): TransitNetwork {
    return this.planning(this.d.now()).net;
  }

  /** The walking map as the router takes it, once ready for the current index (undefined: straight-line walks). */
  walks(): PlannerWalks | undefined {
    return this.untimed().walks;
  }

  /** An option's fare: the given pricer (tests), else the loaded registry for an adult paying by card; null until fares load. */
  private readonly fareOf: FareOf = it => {
    if (this.d.fareOf) return this.d.fareOf(it);
    if (!this.fares || !this.plannedOn) return null;
    return fareQuote(itineraryFare(this.fares.reg, this.plannedOn, it, DEFAULT_RIDER));
  };

  /** Start loading fares if they are not in, or are a day old; when they arrive, the shown plan is priced. */
  private ensureFares(): void {
    const load = this.d.loadFares;
    const now = this.d.now();
    if (!load || this.faresLoading || (this.fares && now - this.fares.at < FARES_MAX_AGE_MS)) return;
    this.faresLoading = true;
    load().then(
      reg => {
        this.faresLoading = false;
        this.fares = { at: now, reg };
        const v = this.s.get();
        if (v.plan) this.apply(v.plan, v.status, v.liveNote);
      },
      () => {
        this.faresLoading = false;
      },
    );
  }

  /**
   * The network for the current index, built once per index (about 0.1 s and 3 MB for Taipei and New Taipei), and the walking map
   * once it is ready for it (asking for it starts preparing it).
   */
  private planning(at: number): Planning {
    const { net, walks } = this.untimed();
    const timed = this.timedFor(net, at);
    if (this.marked?.from !== timed || this.marked.off !== this.off)
      this.marked = { from: timed, off: this.off, net: markOff(timed, this.off) };
    return { net: this.marked.net, ...(walks ? { walks } : {}) };
  }

  /** Whether the feed says of the plan's buses, those not asked about yet, that one does not run today, which the plan did not know. */
  private async someOff(p: Plan): Promise<boolean> {
    const had = this.off;
    if (this.offAsked.run !== this.run) this.offAsked = { run: this.run, keys: new Map() };
    const { keys } = this.offAsked;
    const boards = this.d.online() ? boardsToday(p.itineraries, this.d.now()) : new Map<string, string>();
    const unasked = [...boards].filter(([key]) => !keys.has(key));
    if (unasked.length) {
      const answer = this.askOff(this.run, [...new Set(unasked.map(([, id]) => id))]);
      for (const [key] of unasked) keys.set(key, answer);
    }
    // One asked about for another plan of this run may still be on its way.
    await Promise.all([...boards.keys()].map(key => keys.get(key)));
    return this.off !== had && ridesOff(p.itineraries, this.off);
  }

  private async askOff(run: number, stops: string[]): Promise<void> {
    for (let i = 0; i < OFF_ASKS && run === this.run; i++) {
      if (i) await new Promise<void>(r => setTimeout(r, OFF_AGAIN_MS));
      try {
        const res = await this.d.arrivals(stops);
        this.learn(res);
        if (!res.sourcePending) return;
      } catch {
        return; // as without it: by what is published
      }
    }
  }

  private learn(res: ArrivalsResult): void {
    if (!this.off) this.offAt = this.d.now();
    this.off = learnOff(this.off, res, this.d.now());
  }

  /** `someOff` for a plan on screen: planned again without the buses that do not run. */
  private dropOff(p: Plan): void {
    const { run } = this;
    void this.someOff(p).then(off => off && run === this.run && this.replanWithWalks());
  }

  /**
   * `p`, or while the feed says in time that one of its buses does not run today, the plan made without it by `again`. `changed`: more of the
   * data came in since the plan was made, so it is made again too. Null: another trip or plan took over.
   */
  private async withoutOff(p: Plan, again: () => Promise<Plan | null> | Plan | null, changed = () => false): Promise<Plan | null> {
    const { run } = this;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<null>(r => (timer = setTimeout(() => r(null), OFF_WAIT_MS)));
    try {
      for (let round = 0; round < OFF_ROUNDS; round++) {
        const asked = this.someOff(p);
        const off = await Promise.race([asked, limit]);
        if (run !== this.run) return null;
        if (off === null) void asked.then(late => late && run === this.run && this.replanWithWalks());
        if (!off && !changed()) return p;
        const next = await again();
        if (!next || run !== this.run) return null;
        p = next;
        if (off === null) return p;
      }
      return p;
    } finally {
      clearTimeout(timer);
    }
  }

  /** The same for a plan by `planOn` for `at`. */
  private settled(p: Plan, at: number, req: PlanRequest, wait?: WaitProvider): Promise<Plan | null> {
    return this.withoutOff(
      p,
      () => this.planOn(this.planning(at), req, wait),
      () => this.planning(at).net !== this.plannedOn,
    );
  }

  /** Plan on this network, and remember it for pricing the plan. */
  private planOn({ net, walks }: Planning, req: PlanRequest, wait?: WaitProvider): Plan {
    const p = plan(net, req, { wait, walks });
    this.plannedOn = net;
    return p;
  }

  /** The network with each bus route's ride times as measured for `at`'s time of day, and its day's departures, once those are in. */
  private timedFor(net: TransitNetwork, at: number): TransitNetwork {
    const rt = this.rideTimes;
    if (!rt) this.loadRideTimes();
    const day = taipeiServiceDay(at);
    const city = this.departuresOf(day.date, at);
    if (!rt && !city) return net;
    const paths = this.d.index().routeIdByPath;
    if (this.timed?.base !== net || this.timed.rt !== rt || this.timed.paths !== paths)
      this.timed = { base: net, rt, paths, by: new Map() };
    const b = rideBucket(at);
    const key = `${b}|${day.date}`;
    const had = this.timed.by.get(key);
    if (had?.city === city) return had.net;
    let t = rt ? timedNetwork(net, rt, b) : net;
    if (city) t = withDepartures(t, this.d.index(), city, day);
    this.timed.by.set(key, { city, net: t });
    return t;
  }

  /**
   * The published departures for a service day, those in so far; the rest are loaded once (a city that failed is asked for again at the
   * next start). When some come in, a trip shown for that day is planned again.
   */
  private departuresOf(date: string, at: number): CityDays | null {
    const load = this.d.departures;
    if (!load) return null;
    let d = this.departures.get(date);
    if (!d) {
      this.departures.set(date, (d = { city: null, load: null, ask: true }));
      if (this.departures.size > MAX_DEPARTURE_DAYS) this.departures.delete(this.departures.keys().next().value!);
    }
    if (d.ask && !d.load) {
      const mine = d;
      mine.ask = false;
      mine.load = load({ at, have: mine.city ?? {} })
        .catch(() => null)
        .then(city => {
          mine.load = null;
          if (!city) return;
          mine.city = { ...mine.city, ...city };
          const asked = this.last && (taipeiServiceDay(this.last.req.departAt).date === date || this.first?.run === this.last.run);
          if (asked && this.s.get().plan) this.replanWithWalks();
        });
    }
    return d.city;
  }

  /** Loads the ride-time pack once (a failed load is asked for again at a later plan); once in, the trip shown is planned again. */
  private loadRideTimes(): void {
    const load = this.d.rideTimes;
    if (!load || this.rideTimesLoad || this.rideTimesMissed) return;
    this.rideTimesLoad = load()
      .catch(() => null)
      .then(rt => {
        if (!rt) {
          this.rideTimesLoad = null;
          this.rideTimesMissed = true;
          return;
        }
        this.rideTimes = rt;
        if (this.s.get().plan) this.replanWithWalks();
      });
  }

  private untimed(): Planning {
    const index = this.d.index();
    const metro = this.metro;
    if (this.net?.index !== index || this.net.metro !== metro) {
      const was = this.net;
      const net = buildTransitNetwork(index, metro);
      this.net = { index, metro, net, walked: null };
      // The MRT arrived after the walking map was prepared: the bus stops are the same stops, in the same order (stations come after
      // them), so their walking transfers and targets carry over; a station's walks go to its exits by the straight line anyway.
      if (was?.index === index && was.walked) {
        this.net.walked = { ...was.walked, net: withWalkTransfers(net, was.walked.transfers) };
        this.walkPrep = net;
      }
    }
    if (this.net.walked) return this.net.walked;
    this.prepareWalks(this.net.net);
    return { net: this.net.net };
  }

  /**
   * Waits (up to METRO_WAIT_MS) for the MRT network, loading it once. Arriving later, it plans the trip shown again with the MRT. A
   * failed or refused load is asked for again at the next plan.
   */
  private metroReady(): Promise<void> {
    const load = this.d.metro;
    if (!load || this.metro) return Promise.resolve();
    const p = (this.metroLoad ??= load()
      .catch(() => null)
      .then(m => {
        if (!m) {
          this.metroLoad = null;
          this.metroMissed = true;
          return null;
        }
        this.metro = m;
        if (this.net && this.net.metro !== m) this.replanWithWalks();
        return m;
      }));
    // After a miss, plan at once without the MRT; a later load that succeeds plans again with it.
    if (this.metroMissed) return Promise.resolve();
    return Promise.race([p.then(() => undefined), new Promise<void>(r => setTimeout(r, METRO_WAIT_MS))]);
  }

  /**
   * Loads the walking map once, then prepares this network's stops and walking transfers a slice at a time (about 1.5 s of work for
   * Taipei and New Taipei) and plans the trip shown again. Any failure leaves straight-line walks in place.
   */
  private prepareWalks(net: TransitNetwork): void {
    const load = this.d.walks;
    if (!load || this.walkPrep === net) return;
    this.walkPrep = net;
    this.walkLoad ??= load().catch(err => {
      console.warn('[tpbus] walking map failed to load; walks stay straight-line estimates', err);
      return null;
    });
    const pause = this.d.pause ?? (() => new Promise<void>(r => setTimeout(r, 0)));
    this.walkReady = (async () => {
      const provider = await this.walkLoad;
      if (!provider || this.net?.net !== net) return;
      const targets = await provider.targetsInSlices(net.lat, net.lon, pause);
      const n = net.ids.length;
      const served = new Uint8Array(n);
      for (let s = 0; s < n; s++) served[s] = net.patternsAt[s + 1]! > net.patternsAt[s]! ? 1 : 0;
      const t = await buildTransfersInSlices(provider, targets, WALK_TRANSFER_MAX_S, WALK_TRANSFER_MAX_M, pause, {
        from: served,
        to: served,
      });
      if (this.net?.net !== net) return;
      const net0 = this.net;
      net0.walked = { net: withWalkTransfers(net, t), walks: { provider, targets }, transfers: t };
      try {
        this.replanWithWalks();
      } catch (err) {
        // Planning with walks failed: back to straight-line walks for this network, for good (walkPrep stays set).
        net0.walked = null;
        throw err;
      }
    })().catch(err => console.warn('[tpbus] walking map not used for planning', err));
  }

  /** Walks (or the MRT) are ready: the plan on screen again, with them, keeping its status, note and the option shown. */
  private replanWithWalks(): void {
    const v = this.s.get();
    const last = this.last;
    if (!last || last.run !== this.run || (v.status !== 'ready' && v.status !== 'live')) return;
    if (last.arrive) {
      this.planArrival(last.run, last.req).catch(err => console.warn('[tpbus] arrival plan failed', err));
      return;
    }
    const p = this.planOn(this.planning(last.req.departAt), last.req, last.wait);
    if (!mayWait(p, last.req.departAt)) {
      this.search++; // one still running looked for a trip that had no way to go
      this.apply(p, v.status, v.liveNote);
      return this.dropOff(p);
    }
    void this.findFirst(p, last.req, last.run).then(found => {
      if (!found || this.last !== last) return;
      const now = this.s.get();
      // Planned again: more may have come in during the search.
      this.apply(this.planOn(this.planning(last.req.departAt), last.req, last.wait), now.status, now.liveNote);
    });
  }

  /**
   * Look for the first departure of the morning for a night plan without a way to go now, with that day's departures: each plan is a
   * slice of its own. False when another search or trip took over; the caller plans again after it, with what came in meanwhile.
   */
  private async findFirst(p: Plan, req: PlanRequest, run: number): Promise<boolean> {
    const mine = ++this.search;
    const pause = this.d.pause ?? (() => new Promise<void>(r => setTimeout(r, 0)));
    const waited = new Set<string>();
    const on = async (at: number) => {
      await pause();
      const day = taipeiServiceDay(at).date;
      this.departuresOf(day, at);
      const load = this.departures.get(day)?.load;
      if (load && !waited.has(day)) {
        waited.add(day);
        await Promise.race([load, new Promise<void>(r => setTimeout(r, WALK_WAIT_MS))]);
      }
      return this.planning(at);
    };
    const top = (q: Plan) =>
      presentPlan(q, this.d.index(), this.d.lang()).options.find(o => o.itinerary.legs.some(l => l.kind !== 'walk'))?.itinerary;
    const ride = await firstMorningRide(p, req, on, top, this.tonight).catch(err => {
      console.warn('[tpbus] first departure not found', err);
      return null;
    });
    if (run !== this.run || mine !== this.search) return false;
    this.first = { run, ride };
    return true;
  }

  /** Plan to be there by `req.departAt`, and show it. Planned again when more of the data came in meanwhile. */
  private async planArrival(run: number, req: PlanRequest): Promise<void> {
    const mine = ++this.search;
    const over = () => run !== this.run || mine !== this.search;
    const pause = this.d.pause ?? (() => new Promise<void>(r => setTimeout(r, 0)));
    const stamp = () => [this.untimed().net, this.off, this.rideTimes, this.departures.get(taipeiServiceDay(req.departAt).date)?.city];
    for (let round = 0; round < 3; round++) {
      let had = stamp();
      let net: TransitNetwork | null = null;
      const on = async (at: number) => {
        await pause();
        if (over()) return null;
        const planning = this.planning(at);
        net ??= planning.net;
        return planning;
      };
      let p: Plan | null;
      try {
        p = await planArriveBy(req, req.departAt, this.d.now(), on);
        if (!p || over()) return;
        p = await this.withoutOff(p, () => {
          net = null;
          had = stamp();
          return planArriveBy(req, req.departAt, this.d.now(), on);
        });
      } catch (err) {
        // With the walking map it failed: straight-line walks from here on, as in prepareWalks.
        if (over() || !this.net?.walked) throw err;
        console.warn('[tpbus] walking map not used for planning', err);
        this.net.walked = null;
        continue;
      }
      if (!p || over()) return;
      this.plannedOn = net ?? this.plannedOn;
      this.apply(p, 'ready', null);
      this.dropOff(p);
      if (stamp().every((x, i) => x === had[i])) return;
    }
  }

  /** Whether this run has a first departure that tonight's live times leave standing. */
  private firstHolds(run: number): boolean {
    const first = this.first?.run === run ? this.first.ride : null;
    if (!first) return false;
    const { routeId, direction, boarding, readyAt } = first.ride;
    const p = this.planning(readyAt).net.patterns.find(q => q.routeId === routeId && q.direction === direction);
    return !!p && !!this.tonight?.(p, boarding, readyAt);
  }

  /** "Your location" now, without waiting. */
  private resolveYou(here: Here, lang: Lang): ResolvedEnd | Here {
    const name = endpointName({ kind: 'you' }, lang);
    if (here.kind === 'fresh') return { lat: here.lat, lon: here.lon, name, you: true };
    if (here.kind === 'last' && this.d.now() - here.at <= LAST_FIX_MAX_MS)
      return { lat: here.lat, lon: here.lon, name: lastFixName(here.at, lang), you: true, lastAt: here.at };
    return here;
  }

  private resolve(e: PlanEndpoint, here: Here, lang: Lang): ResolvedEnd | Here {
    if (e.kind === 'you') return this.resolveYou(here, lang);
    return { lat: e.lat, lon: e.lon, name: endpointName(e, lang), you: false };
  }

  /**
   * Plan `trip`; `selectedKey` is an option the rider chose before (Back, a refresh), kept while the plan has it. Resolves when the live
   * pass is done. `notice` carries a notice to show with the new plan.
   */
  async start(trip: PlanTrip, selectedKey: string | null = null, notice: PlanNotice | null = null): Promise<void> {
    this.rideTimesMissed = false;
    if (this.d.now() - this.offAt > OFF_MAX_AGE_MS) this.off = null;
    for (const day of this.departures.values()) if (!day.load) day.ask = !day.city?.tpe || !day.city.ntpc;
    const run = ++this.run;
    this.wanted = null;
    const d = this.d;
    const lang = d.lang();
    const showAll = this.s.get().showAll && sameTrip(this.s.get().trip, trip);
    // A chosen time that has passed (the app was away) becomes now, once said.
    let departAt = trip.departAt;
    let arrive = trip.arrive && departAt !== null;
    if (departAt !== null && departAt - d.now() < (arrive ? 0 : LEAVE_NOW_SNAP_MS)) {
      if (departAt < d.now()) notice = { kind: 'timePassed' };
      departAt = null;
      arrive = false;
    }
    trip = { from: trip.from, to: trip.to, departAt, ...(arrive ? { arrive } : {}) };
    const base: PlanView = { ...IDLE, trip, showAll, selectedKey, selectedByUser: selectedKey !== null, notice };
    if (!trip.from) return this.s.set({ ...base, status: 'blocked', problem: 'noOrigin' });
    if (!trip.to) return this.s.set({ ...base, status: 'blocked', problem: 'noDestination' });

    const usesYou = trip.from.kind === 'you' || trip.to.kind === 'you';
    let here: Here = usesYou ? d.here() : { kind: 'none', denied: false };
    let from = this.resolve(trip.from, here, lang);
    let to = this.resolve(trip.to, here, lang);
    if (usesYou && here.kind === 'locating' && (!isEnd(from) || !isEnd(to))) {
      this.s.set({ ...base, status: 'locating' });
      here = await d.waitForFix(LOCATE_WAIT_MS);
      if (run !== this.run) return;
      from = this.resolve(trip.from, here, lang);
      to = this.resolve(trip.to, here, lang);
    }
    if (!isEnd(from) || !isEnd(to)) {
      const h = (isEnd(from) ? to : from) as Here;
      const denied = h.kind === 'none' && h.denied;
      return this.s.set({ ...base, status: 'blocked', problem: denied ? 'locationDenied' : 'noLocation' });
    }
    const lastAt = from.lastAt ?? to.lastAt;
    if (lastAt !== undefined && !notice) notice = { kind: 'lastFix', at: taipeiClock(lastAt) };
    const resolved: PlanView = { ...base, notice, from, to };

    const apart = distM(from.lat, from.lon, to.lat, to.lon);
    const sameKey = trip.from.kind !== 'you' && trip.to.kind !== 'you' && endpointKey(trip.from) === endpointKey(trip.to);
    if (apart < SAME_PLACE_M || sameKey) return this.s.set({ ...resolved, status: 'blocked', problem: 'same' });
    const close = apart < VERY_CLOSE_M;

    // The stop catalog is still loading (the planner opened in the first moments of a launch): "planning" until it is in.
    if (!d.index()) {
      this.s.set({ ...resolved, status: 'loading', close });
      while (!d.index()) {
        await new Promise<void>(r => setTimeout(r, INDEX_POLL_MS));
        if (run !== this.run) return;
      }
    }
    this.ensureFares();
    if (d.metro && !this.metro) {
      this.s.set({ ...resolved, status: 'loading', close });
      await this.metroReady();
      if (run !== this.run) return;
    }
    // Timed for the departure (measured ride times by time of day).
    const planAt = departAt ?? d.now();
    let planning = this.planning(planAt);
    // Straight-line walks and guessed waits would be shown as final and then change: wait a little for the walking map and the
    // published departures, which are on their way.
    const coming = [planning.walks ? null : this.walkReady, this.departures.get(taipeiServiceDay(planAt).date)?.load].filter(p => !!p);
    if (coming.length && !this.walkWaited) {
      this.walkWaited = true;
      this.s.set({ ...resolved, status: 'loading', close });
      await Promise.race([Promise.all(coming), new Promise<void>(r => setTimeout(r, WALK_WAIT_MS))]);
      if (run !== this.run) return;
      planning = this.planning(planAt);
    }
    const { net } = planning;
    const now = d.now();
    const req: PlanRequest = {
      from: { lat: from.lat, lon: from.lon, ...tripEnd(d.index(), trip.from) },
      to: { lat: to.lat, lon: to.lon, ...tripEnd(d.index(), trip.to) },
      departAt: departAt ?? now,
    };
    const leaveAt = departAt !== null;
    const online = d.online();
    this.s.set({ ...resolved, status: 'loading', close, plannedAt: now, lastStart: null });
    const later = leaveAt ? this.tonight : undefined;
    // To be there by a time: from what is published alone, whatever tonight's live times said.
    this.last = arrive ? { run, req, arrive } : { run, req, wait: later };
    if (arrive) return this.planArrival(run, req);
    let p = this.planOn(planning, req, later);
    // Nothing to go by now, late at night: still "planning" until the first departure of the morning is found.
    if (mayWait(p, req.departAt)) {
      await this.findFirst(p, req, run);
      if (run !== this.run) return;
      p = this.planOn(this.planning(planAt), req, later); // the walking map may have come in meanwhile
    }
    if (leaveAt) {
      const checked = await this.settled(p, planAt, req, later);
      if (!checked) return;
      this.apply(checked, 'ready', null);
      return this.dropOff(checked);
    }
    this.apply(p, 'ready', online ? 'updating' : 'offline');
    if (!online) return;
    const near = accessLocations(net, req.from, ACCESS_MAX_M);
    let city: LiveArrival[] | null = null;
    try {
      const res = await d.arrivals(near);
      if (run === this.run) this.learn(res);
      city = liveArrivals(res);
    } catch {
      // Below: the other sites may still answer.
    }
    if (run !== this.run) return;
    // The other cities' buses: the times already here, then, for the buses that could make a trip, their sites' own.
    const boards = new Set(near);
    const siteRows = () => d.sites?.rows([...boards]).filter(newsRow) ?? [];
    let rows = [...(city ?? []), ...siteRows()];
    const asked = new Set<string>();
    let ask = this.toAsk(req, rows, asked);
    // The city's times do not wait for the other sites'.
    if (rows.length && ask.length && !(await this.refine(run, req, rows, 'updating'))) return;
    const until = d.now() + ASK_WAIT_MS;
    for (let round = 0; ask.length && round < ASK_ROUNDS; round++) {
      for (const r of ask) {
        asked.add(r.key);
        boards.add(r.locationId);
      }
      await d.sites!.ask([...new Set(ask.map(r => r.key))], Math.max(0, until - d.now()));
      if (run !== this.run) return;
      rows = [...(city ?? []), ...siteRows()];
      await (d.pause?.() ?? new Promise<void>(r => setTimeout(r, 0))); // each plan is a slice of its own
      if (run !== this.run) return;
      ask = d.now() < until ? this.toAsk(req, rows, asked) : [];
    }
    if (!rows.length && !city) {
      // The timetable plan is the final one: an option held for the live pass is gone.
      const v = this.s.get();
      const gone = this.wanted !== null;
      this.wanted = null;
      this.s.set({ ...v, liveNote: 'failed', ...(gone ? { selectedByUser: false, optionGone: true } : {}) });
      return; // the headway plan stands, each wait labelled as such
    }
    // Every site asked, none with a word on any bus: said as when the city's feed fails.
    await this.refine(run, req, rows, asked.size && !rows.length ? 'failed' : 'updated');
  }

  /** The buses of the trips that could be made, for their sites to be asked about: those not `asked` yet, MAX_ASKED in all. */
  private toAsk(req: PlanRequest, rows: readonly LiveArrival[], asked: ReadonlySet<string>): RideToAsk[] {
    const sites = this.d.sites;
    const left = MAX_ASKED - asked.size;
    if (!sites || left <= 0) return [];
    const at = this.d.now();
    const { net, walks } = this.planning(at);
    const can = (key: string) => !asked.has(key) && sites.canAsk(key);
    if (!net.patterns.some(p => !p.rail && can(patternKey(p.routeId, p.direction)))) return [];
    const best = plan(net, { ...req, departAt: at }, { wait: hopeful(liveWait(rows, at), can), walks }).itineraries;
    const rides = ridesToAsk(net, [...this.s.get().itineraries, ...best], can);
    const keys = new Set([...new Set(rides.map(r => r.key))].slice(0, left));
    return rides.filter(r => keys.has(r.key));
  }

  /** Plan again, leaving now, with these live rows. False when another trip took over. */
  private async refine(run: number, req: PlanRequest, rows: readonly LiveArrival[], note: LiveNote): Promise<boolean> {
    const at = this.d.now();
    const liveReq = { ...req, departAt: at };
    const wait = liveWait(rows, at);
    this.last = { run, req: liveReq, wait, live: true };
    // The walking map may have come in while the arrivals were on their way.
    let refined = this.planOn(this.planning(at), liveReq, wait);
    this.tonight = tonightWait(rows, at);
    if (note !== 'updating') {
      // The buses further on too: the rows are those of the stops near the start.
      const checked = await this.settled(refined, at, liveReq, wait);
      if (!checked) return false;
      refined = checked;
    }
    // The first departure found before the live times may be one they rule out, and there may be none only for a way they took away.
    for (let found = false; !found && mayWait(refined, at) && !this.firstHolds(run);) {
      found = await this.findFirst(refined, liveReq, run);
      if (run !== this.run) return false;
      refined = this.planOn(this.planning(at), liveReq, wait);
    }
    this.apply(refined, 'live', note);
    if (note !== 'updating') this.dropOff(refined); // no more than a look, unless it changed after the check
    return true;
  }

  /** Counts the searches for the last start; the newest one's answer counts. */
  private lastSearch = 0;
  private lastTimer: ReturnType<typeof setTimeout> | undefined;

  /** Whether the plan shown is the night's last way there, by planning again for a few minutes later: each plan is a slice of its own. */
  private async findLastStart(p: Plan): Promise<void> {
    const last = this.last;
    const mine = ++this.lastSearch;
    clearTimeout(this.lastTimer);
    if (!last || last.arrive || !mayBeLast(p.itineraries)) return;
    const pause = this.d.pause ?? (() => new Promise<void>(r => setTimeout(r, 0)));
    const shown = () => mine === this.lastSearch && this.s.get().plan === p && this.last === last;
    const { net, walks } = this.planning(last.req.departAt);
    const at = await lastStart(last.req.departAt, async departAt => {
      await pause();
      return shown() ? plan(net, { ...last.req, departAt }, { wait: last.wait, walks }) : null;
    });
    if (!shown()) return;
    const left = at === null ? 0 : at - this.d.now();
    this.s.set({ ...this.s.get(), lastStart: at === null ? null : { at, now: left <= 0 } });
    // Once that time has come: "Leave now", until another plan takes its place.
    if (at !== null && left > 0)
      this.lastTimer = setTimeout(() => shown() && this.s.set({ ...this.s.get(), lastStart: { at, now: true } }), left);
  }

  private cityOf(end: ResolvedEnd | null): string | null {
    return end && cityAt(this.d.index().locations, end);
  }

  private apply(p: Plan, status: PlanView['status'], liveNote: LiveNote) {
    const v = this.s.get();
    const ride = this.first?.run === this.run ? this.first.ride : null;
    const first = ride && this.last && mayWait(p, this.last.req.departAt) && beats(ride, p) ? ride : null;
    if (first && p.itineraries.length) p = { itineraries: [], empty: 'noRoute' };
    const onFoot = v.close ? p.itineraries.find(it => it.legs.every(l => l.kind === 'walk')) : undefined;
    const shown = presentPlan(p, this.d.index(), this.d.lang(), v.showAll, this.fareOf, onFoot, this.d.now());
    const rows = shown.options.map(o => o.row);
    const was = this.wanted ?? v.selectedKey;
    const { key: selectedKey, gone } = pickOption(
      rows.map(r => r.key),
      was,
      v.selectedByUser,
      p === v.plan,
    );
    // The live pass may bring the rider's option back: until it is in, the choice is held, not given up.
    const hold = gone && liveNote === 'updating';
    // With live times still to come, a plan made with the first of them (or that one again, with the walking map) never takes a chosen
    // option off the screen, nor every option: the final plan does, if it must.
    if (liveNote === 'updating' && this.last?.live && (gone || (!rows.length && v.rows.length))) return;
    this.wanted = hold ? was : null;
    const itineraries = shown.options.map(o => o.itinerary);
    this.put({
      ...v,
      status,
      liveNote,
      plan: p,
      first: first && firstOption(first, this.d.index(), this.d.lang(), this.d.now()),
      rows,
      itineraries,
      hidden: shown.hidden,
      selectedKey,
      selectedByUser: v.selectedByUser && (!gone || hold),
      optionGone: v.optionGone || (gone && !hold),
      withMetro: !!this.net?.metro,
      gaps: planGaps(this.cityOf(v.from), this.cityOf(v.to)),
      // The first ride of the morning was found on its own day's departures.
      holiday: first ? holidayNote([first.itinerary], this.planning(first.leaveAt).net) : holidayNote(itineraries, this.plannedOn),
      // The one found for the plan before stays until this one's is in.
      lastStart: mayBeLast(p.itineraries) ? v.lastStart : null,
    });
    void this.findLastStart(p).catch(err => console.warn('[tpbus] last start not found', err));
  }

  /**
   * An itinerary's step timeline, named for this plan's ends (the started trip's detail uses it too). `fromYou`: the itinerary starts
   * at the rider's fix (a trip planned again from where the rider is), whatever the plan's start was.
   */
  stepsOf(it: Itinerary, lang: Lang, v: PlanView = this.s.get(), fromYou = false): PlanStep[] {
    const to = tripEnd(this.d.index(), v.trip.to);
    return optionSteps(it, this.d.index(), lang, {
      origin: fromYou ? tr(lang, '你的位置', 'Your location') : (v.from?.name ?? ''),
      originYou: fromYou || (!!v.from?.you && v.from.lastAt === undefined),
      destination: v.to?.name ?? '',
      destinationStop: !!to.station || !!to.transit || !!to.poles,
      later: l => this.laterThan(l, l.departAt, l.wait === 'live'),
    });
  }

  /** The departures after a ride's bus, which comes at `shown`, by its published timetable (the started trip's too). */
  laterThan(l: RideLeg, shown: number, live: boolean): Later | null {
    const rides = boardingsOf(this.network(), l);
    return rides && laterDepartures(rides, shown, live);
  }

  /** Set the view, with the selected option's timeline worked out. */
  private put(v: PlanView) {
    const i = v.rows.findIndex(r => r.key === v.selectedKey);
    const it = i >= 0 ? v.itineraries[i] : undefined;
    const lang = this.d.lang();
    const steps = it ? this.stepsOf(it, lang, v) : [];
    const hasBus = !!it?.legs.some(l => l.kind !== 'walk');
    this.s.set({ ...v, steps, fareSummary: it && hasBus ? fareLine(this.fareOf(it), lang) : null });
  }

  select(key: string): void {
    const v = this.s.get();
    if (!v.rows.some(r => r.key === key)) return;
    this.wanted = null;
    this.put({ ...v, selectedKey: key, selectedByUser: true, optionGone: false });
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
    if (v.plan) this.apply(v.plan, v.status, v.liveNote);
  }

  /**
   * The trip with its ends exchanged. "Your location" stays live wherever it lands, except an older fix, which becomes a fixed point so
   * a stale fix never poses as a live destination (design 2.2). Null when an end is empty.
   */
  swapped(): PlanTrip | null {
    const v = this.s.get();
    const { from, to, departAt, arrive } = v.trip;
    if (!from || !to) return null;
    const pin = (e: PlanEndpoint, r: ResolvedEnd | null): PlanEndpoint =>
      e.kind === 'you' && r?.lastAt !== undefined ? { kind: 'pin', name: '', lat: r.lat, lon: r.lon } : e;
    return { from: pin(to, v.to), to: pin(from, v.from), departAt, ...(arrive ? { arrive } : {}) };
  }

  /** Whether the rider, planned from "your location", is now far from where the plan started. */
  movedFrom(fix: { lat: number; lon: number }): boolean {
    const v = this.s.get();
    return !!v.from?.you && v.from.lastAt === undefined && distM(v.from.lat, v.from.lon, fix.lat, fix.lon) > MOVED_M;
  }

  /** Show a notice without planning again ("you have moved"). */
  notify(notice: PlanNotice | null): void {
    const v = this.s.get();
    if (v.status !== 'idle') this.s.set({ ...v, notice });
  }

  /**
   * The app came back (from the maps app, say): plan a depart-now trip again when its plan is old, keeping the option the rider chose;
   * if that option is gone, the new plan says so (design 2.6). Resolves false when nothing needed doing.
   */
  async refresh(): Promise<boolean> {
    const v = this.s.get();
    if (v.status === 'idle' || v.status === 'locating') return false;
    const passed = v.trip.departAt !== null && v.trip.departAt < this.d.now();
    // To be there by a time: an option the rider should have left for is no option.
    const left = !!v.trip.arrive && v.itineraries.some(it => it.departAt < this.d.now());
    const stale = (v.trip.departAt === null || left) && this.d.now() - v.plannedAt > RESUME_REPLAN_MS;
    if (!passed && !stale) return false;
    await this.start(v.trip, v.selectedByUser ? (this.wanted ?? v.selectedKey) : null, v.notice?.kind === 'lastFix' ? null : v.notice);
    return true;
  }

  /** The language changed: the same plan, reworded. */
  relabel(): void {
    const v = this.s.get();
    if (v.status === 'idle') return;
    this.s.set(this.renamed(v));
    if (v.plan) this.apply(v.plan, v.status, v.liveNote);
  }

  /** A plan with its ends named in the language now shown. */
  renamed(v: PlanView): PlanView {
    const lang = this.d.lang();
    const rename = (e: ResolvedEnd | null, t: PlanEndpoint | null): ResolvedEnd | null =>
      e && t ? { ...e, name: e.lastAt !== undefined ? lastFixName(e.lastAt, lang) : endpointName(t, lang) } : e;
    return { ...v, from: rename(v.from, v.trip.from), to: rename(v.to, v.trip.to) };
  }

  release(): void {
    this.run++;
    this.wanted = null;
    this.walkWaited = false;
    this.plannedOn = null;
    this.s.set(IDLE);
  }
}

const isEnd = (x: ResolvedEnd | Here): x is ResolvedEnd => 'name' in x;

function lastFixName(at: number, lang: Lang): string {
  const t = taipeiClock(at);
  return tr(lang, `你上次的位置（${t}）`, `Your last location (${t})`);
}

function sameTrip(a: PlanTrip, b: PlanTrip): boolean {
  return (
    endpointKey(a.from) === endpointKey(b.from) &&
    endpointKey(a.to) === endpointKey(b.to) &&
    a.departAt === b.departAt &&
    a.arrive === b.arrive
  );
}

/** The fare line under the timeline: hidden until fares are loaded, then it says so when none is known (the row's slot is just empty). */
function fareLine(q: FareQuote | null, lang: Lang): string | null {
  return q && fareSummaryText(q, lang);
}
