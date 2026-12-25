# Data: ports, feeds and services

> **Status: approved by the owner 2026-12-04; proposed 2026-12-02 and revised the same day for owner decisions D4, D5 and D10 ([README](README.md#decisions)) and the provider registry.** Part of the [architecture plan](README.md). The freshness and failure rules themselves stay as specified in [DESIGN.md](../../DESIGN.md) and [data-failure-scenarios.md](../data-failure-scenarios.md); this doc changes who owns them, not what they say.

## Today

The layering is already sound:
- `core/` imports nothing from `data/` or `ui/`, and `data/` imports nothing from `ui/`.
- The predictor takes an injected `Clock`, has no timers or fetches, and replays headless in vitest.
- Bugs in this layer were fixed locally with unit tests.

### Ports: missing

Pollers, the data worker, the geo loaders and `main.ts` reach for globals directly. In `data/`:

| Global | Files using it |
| --- | --- |
| `fetch` | 15 |
| `Date.now` | 13 |
| timers | 8 |
| `document` | 3 |
| IndexedDB | 3 |
| `localStorage` | 2 |

`main.ts` adds 25 `Date.now()` calls and 24 timer calls.

Workarounds in use:
- Tests use `vi.stubGlobal`, fake timers and a fake `document` (15 test files).
- Perf builds replace `globalThis.Date` with a fixed-offset `Proxy` (`perf-clock.ts`), which can pin time but not speed it up.

### Lifecycles: in `main.ts`

The pollers own their mechanics: backoff, single-flight, abort, source-clock cadence. Every decision about *whether* to poll is made at about 8 sites in `main.ts`, plus one in `features/home/view.ts`:

| What | Where |
| --- | --- |
| stop poller | `features/stop/screen` since step 6.1 (`apply` starts the session's watch, `release` ends it), paused at sheet progress > 0.72 |
| route poller | paused offline, unless the timetable is on the phone |
| zero-state poller | `HomePanel` (`features/home/view`), a `home` watch since step 6.2: started when the sheet shows a new set of sides, stopped when it hides |
| bus pollers | `startBuses` reads `screen`, `route`, `settings`, `cardRouteMotionEpoch`; the period comes from the purpose (`GPS_POLL_MS`, step 4.6) |
| A2 | `StopEventFeed.want`, re-judged on each predictor change |
| online/offline | `connectionChanged` |

"Poll only while it is on screen" is therefore an emergent property, not a rule anyone can read or test.

### `?fixture`: partial

`?fixture` swaps only the worker's static index and ETA feed. It also re-bases every source clock to `Date.now()`, so clock and freshness scenarios can only be tested in vitest. GPS (`BUS_FEEDS`), A2, geo bundles, signals and location still use the real network or device.

### Smaller problems

- **The data worker is a module, not a component.** Its state lives in module variables. `DataClient` creates the `Worker` in a field initialiser, so a dead worker cannot be restarted. `main` awaits `dataInit` without a failure state. (Steps 4.3 and 4.4: `DataCore`, `WorkerHost` and `StaticCatalog`.)
- **Geo loaders are memoised module promises** that are never reset (crossings, islands, dwell, signals, sim priors, bus colours, progress, route shapes, lanes).
- **Misplaced code:**
  - ~~`ui/ride-service-orders.ts` runs a full fetch/cache/parse pipeline~~ (step 5.1: `services/ride-service-orders.ts`, its downloads through `Deps`).
  - `data/base-style.ts` and `data/tile-cache.ts` are map-backend concerns.
  - `BUS_FEEDS` lives in `main.ts`.
  - The busfeeds imported URL constants from `providers.ts` (step 4.2: they read `FEED_HOSTS` from the feeds registry now).
- **Types:**
  - The city is spelled five ways (`SourceId`, `City`, `CityFeedId`, `'tpe' | 'ntpc'`, `BusSource`).
  - `Fix` means a device fix in one place and a bus GPS report in another.
  - `ArrivalsResult` mixes payload and transport metadata.
  - `StaticIndex` is mutated in place by `main.ts` (`routeIdByPath`).

## Ports

Interfaces live in `ports/`. Live implementations live in `platform/`, and fakes and replay implementations in `sim/`.

```ts
export type City = 'tpe' | 'ntpc';                         // the one spelling; SourceId/CityFeedId/BusSource alias it

export interface Clock { now(): number }                   // device epoch ms; virtual in tests and replay
export interface Scheduler {
  after(ms: number, fn: () => void): Cancel;               // setTimeout
  frame(fn: (t: number) => void): Cancel;                  // requestAnimationFrame (UI and runtimes only)
}
export type Cancel = () => void;

export interface Presence {                                // visibility + connectivity
  hidden(): boolean;
  online(): boolean;
  subscribe(fn: (e: 'hidden' | 'visible' | 'online' | 'offline') => void): Cancel;
}

export interface Http {
  /** Gzip JSON without Content-Encoding (Taipei blob), or plain JSON; `receivedAt` is Clock time at receipt. */
  json<T>(url: string, o?: { gz?: boolean; signal?: AbortSignal; timeoutMs?: number }): Promise<{ body: T; receivedAt: number }>;
}
export interface KvStore {                                 // IndexedDB and localStorage behind one async + one sync face
  get<T>(key: string): Promise<T | undefined>;
  put(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
  sync: { getItem(key: string): string | null; setItem(key: string, v: string): void; removeItem(key: string): void }; // StorageLike, already used by core/home-store
}
export interface Assets { json<T>(path: string, o?: { signal?: AbortSignal }): Promise<T | null> }   // public/geo/*, with BASE_URL
export interface WorkerHost { start(): DataWorkerPort; }   // so a dead worker can be replaced or run in-process

export interface Ports {
  clock: Clock; scheduler: Scheduler; presence: Presence; http: Http; kv: KvStore; assets: Assets;
  worker: WorkerHost; location: LocationProvider; reminder: ReminderRuntime | null; haptics: Haptics; log: Log;
}
```

`perf.ts`'s logger becomes the `Log` port, so `data/` stops importing the `perf` singleton.

## Feed sources

Each upstream feed becomes a `FeedSource`. The composition root picks the live, fixture or replay implementation per feed and per source.

Sources are registered, not enumerated. A source is a provider's feed set, identified by a `SourceId` (today `tpe` and `ntpc`; a Taoyuan fixture next). Its identity is separate from the geography it covers (D10), from the authority and the operator, and from route and service identity. Nothing outside the registry branches on a city.

```ts
export type SourceId = string;          // namespaced; ids from a source keep its prefix (`ntpc:`), never joined by number
export interface SourceCapabilities { static: boolean; eta: boolean; gps: boolean; events: boolean; shapes: boolean; schedule: boolean }
export interface FeedSnapshot<T> { source: SourceId; body: T; receivedAt: number }
export interface FeedSource<T> { fetch(signal?: AbortSignal): Promise<FeedSnapshot<T>> }

export interface TransitSource {
  id: SourceId;
  capabilities: SourceCapabilities;
  attribution: Bilingual;
  eta?: FeedSource<RawEta>;
  gps?: FeedSource<RawBusData>;
  events?: FeedSource<RawBusEvents>;    // A2
}
export interface SourceRegistry { all(): readonly TransitSource[]; get(id: SourceId): TransitSource | undefined }
```

- Aggregation, coverage, attribution, health, cache versions, retry, freshness and failed or pending status work for N sources. A slow or failing source never blocks the healthy ones, and never erases coverage that is cached.
- A missing capability is data, with an explicit unknown or unsupported state, not a branch. A source without GPS or shapes still serves arrivals.
- Static data no longer comes from each source's live feed on the device in the normal path; it comes from the published packs below. The live static feeds remain the input of the pipeline that publishes them.

- **Live** (`platform/feeds.ts`): today's URLs in one registry, with `BUS_FEEDS` moved out of `main.ts`.
- **Fixture** (`sim/fixture-feeds.ts`): the `app/fixtures/` samples. Clocks are re-based **only when asked**, so failure and clock scenarios can also run in the browser.
- **Replay** (`sim/replay-feeds.ts`): a recorded session; `fetch()` returns the latest snapshot with `receivedAt <= clock.now()` ([testing-and-simulation.md](testing-and-simulation.md)).
- **Synthetic** (`sim/synthetic-feeds.ts`): `core/synthetic-fleet.ts` rows for perf and ride scenarios. This replaces the `BUS_FEEDS.tpe` override in perf builds.

Parsing stays pure and shared with the pipelines (`scripts/build-seed.mjs` imports it today): `taipei-parse`, `ntpc` folding, `busfeeds/parse`. Index building is split from fetching, so changes of that kind are pure builder changes.

Step 4.2 landed the static and ETA half of this ([migration plan](migration-plan.md#phase-4-data-core-and-services)). What differs from the sketch above, for now:
- **One module, `data/transit-feeds.ts`.** It holds the types (`FeedSnapshot`, `FeedSource`, `SourceFeeds { id, static, eta }`, `TransitFeeds { simulated, all(), get(id) }`), `createTransitFeeds`, `FEED_HOSTS` (each city's blob container, the app's one place for the URLs; the busfeeds, A2 and the ride's route paths read it), `liveFeeds(hosts?)` and `fixtureFeeds(baseUrl)`. The fixture registry stays out of `sim/` while the worker picks it itself (`data/` may not import `sim/`); both move when the worker's composition does (4.3). A source's `static` feed returns its tables as published (`StaticTables`); `eta` returns the body unjudged with its receipt time.
- **Index building is `data/static-index.ts`** (`sourceIndex(source, tables)`, `mergeSources(required, additive)`), over `parseStatic` and `data/ntpc.ts`'s builders. `mergeSources` also repairs the feeds' faulty English names (`data/english-names.ts`: words run together, placeholders, names cut short), so no screen does. `ntpc.ts` no longer fetches; `scripts/build-seed.mjs` builds both cities with the same builder as the app, and New Taipei through the same feed (its Taipei download is still its own).
- **The providers stay** (`TransitProvider` goes with `DataCore`, 4.3). `TaipeiProvider` takes a `TransitFeeds` (live by default; without a New Taipei source it serves Taipei alone) and keeps its per-city gates, guard and history; `FixtureProvider` takes the fixture registry and still re-bases each ETA download to its receipt time, as before. The worker still branches on the provider.
- **GPS and A2 joined the registry in step 4.7:** each source's `gps` and `events` (`gpsFeed`, `eventsFeed`; `liveFeeds` has both), and the busfeeds download through them (`gpsBatch`, `eventBatch`). `main.ts` still picks the page's GPS and stop-event feeds (`BUS_FEEDS`: live, `?fixture`'s bundled empty ones, perf's synthetic fleet, or under `?replay=` and `?record` the dev registry's), until the fleet's composition moves.
- **Replay** is `sim/replay-feeds.ts` and the session format `sim/session.ts` (step 4.7, [testing-and-simulation.md](testing-and-simulation.md#recorded-sessions)). The fixture registry stays in `data/`; `src/app/session-feeds.ts` builds the replayed and recording registries, since `sim/` may not import `data/`. The feed shapes `FeedSnapshot` and `FeedSource` (and `FeedKind`) are ports now, so `sim/` implements them.

## Data core: the worker's logic, runnable anywhere

```ts
// services/data-core.ts: today's worker.ts module state as a class over ports.
export class DataCore {
  constructor(ports: Pick<Ports, 'clock' | 'scheduler' | 'kv' | 'log'>, feeds: TransitFeeds, seed: () => Promise<StaticIndex | null>);
  init(): Promise<InitResult>;                 // IDB → migrate, else seed, else live; schedules refresh (24 h TTL, retry ladder, 6 h rejection)
  onIndex(fn: (index: StaticIndex, meta: IndexMeta) => void): Cancel;
  arrivals(req: ArrivalsRequest, signal?: AbortSignal): Promise<ArrivalsResult>;   // EtaGate per city + combineEta + parse + history
  connectionRestored(): void;
  dispose(): void;
}
```

In production it runs behind `postMessage`: `platform/data-worker.ts` is a ~30-line shim that builds a `DataCore`. Tests and replay construct it in-process with fake ports. The `provider instanceof TaipeiProvider` branch and the fixture's separate gate go away, because fixtures are just another `TransitFeeds`.

Step 4.3 landed this ([migration plan](migration-plan.md#phase-4-data-core-and-services)). What differs from the sketch above, for now:
- **Where it lives.** `DataCore` is `data/data-core.ts`, not `services/` (services may not import `data/`, and the core needs the providers, the cache rules and the parsers). The shim is still `data/worker.ts` (about 20 lines: the live ports, `enablePerf`, the relay), because the page and the browser flows find the worker by that path. Both answer through `data/worker-protocol.ts` (`DataRequest`, `serveDataCore`), so the shim and the in-process worker reply alike.
- **Its shape.** `new DataCore({ clock, scheduler, kv, log, feeds?, fixtureFeeds?, seed? })`; `init({ fixture, seedUrl })` keeps today's `?fixture` and `?fixture=long` choice (the page still sends it), `arrivals(locationIds, scope)`, `prefetch`, `connectionRestored`, `onEvent` (a refreshed index, a refresh failed or rejected) and `dispose`. The seed is a dependency (default: download it, then without ".gz").
- **How an index reaches the page (tpbus#148).** Never as one structured clone: the page deserializes a message on its main thread, in one task, so the whole index was the launch's longest task. `serveDataCore` shares each visit object between its stop's list and its route direction's sequence again (`core/shared-visits.ts`; an index read from the JSON seed has two copies), groups the places (`groupPlaces`, so the page does not), and posts the index in parts (`data/index-transfer.ts`): locations and visit lists a few thousand at a time, each its own message, then a head with the routes, the places by location id and the sequences as positions into the visits. `DataClient` collects the parts and builds the index from the head (`IndexAssembler`), with the same object sharing; the catalog takes the worker's places (`buildCatalog`'s `grouped`). An index handed over without places (a browser flow's) is grouped on the page as before. The parts are paced: the page answers each index message (part or head) with `index-ack` once it has read it, and the worker posts the next only then (or after `INDEX_ACK_TIMEOUT_MS`, 2 s), one index at a time, so the page's timers and frames run between them; posted back to back, the 13 messages of one index (5.8 MB) held a mid-range Android phone's main thread for 250-400 ms. An `ensure-regions` reply waits for the index before it. A pushed index is handed to `onIndex` on a task of its own (a `catalog_build` work span), not inside the message that completed it, and the launch's `init` reply reaches the boot on a task of its own too (`onOwnTask`), because the boot builds the catalog as soon as it has it. On GL JS the stop layer then writes the city's stops to its source in one more task (`StopLayer.setPlaces`), because MapLibre copies them for its worker in the task that wrote them.
- **The providers and their branch stay** for now: the live one keeps a gate per city, the fixture one its shared gate. Folding them into the core is a behaviour-preserving follow-up.
- **`InProcessWorker`** (`data/in-process-worker.ts`, also in `data/` while the core is) is a `DataWorkerPort` that `DataClient` takes in place of a `Worker` (`new DataClient(port)`; the default still starts the real worker). Messages are cloned and delivered on a microtask; `terminate()` is a dead worker. The `WorkerHost` port and restarting a dead worker came with `StaticCatalog` (4.4, below).
- **On the virtual clock (step 4.8).** `DataClient` takes its ports as a second argument (`clock`, `scheduler` for the call timeouts and the worker-lost report, `seedUrl`; the page's by default), and the core's ETA gates (the fixture one and `TaipeiProvider`'s per city, which takes a `now`) read the core's `clock`, so the L3 kernel (`src/app/kernel.ts`) runs the client and the core on one `VirtualClock`, a replayed session included, without moving `Date`. New Taipei's grace wait (`combineEta`, 750 ms) runs on the core's `scheduler` (`TaipeiProvider`'s `after`), the providers judge which held estimates have expired on the core's `clock`, and the `?fixture` downloads are stamped with it (`fixtureFeeds(url, now)`).

## Services

All services are constructed in `src/app/` with ports, hold their own state, and expose read-only stores. None of them touch the DOM.

### Static data: regional, versioned packs (D4, D5, D10)

The owner's decisions fix the shape of static data:

- **Published, versioned artifacts from one canonical pipeline** (D4). Stops, routes, road shapes and the other static geography are built once by the same scripts the app uses today (`build-seed`, `build-stop-catalog`, `build-route-shapes`), published with a content version, and read by the page and the renderer alike. The renderer gets a version reference, never the bytes over the bridge ([renderer contract §19.3](../renderer-contract.md)).
- **Regional packs, on demand** (D10). Static data is split by region. A pack is loaded and cached when the rider's area, a favourite or a route needs it. One baseline pack (the default region) can be baked into the app for an offline first start. There is no mandatory nationwide pack.
- **Provider identity is not geography** (D10). A pack covers a region; a route or a stop belongs to a source. A route that crosses regions references stops in other packs by their stable ids, and a transfer can join stops of different packs. A region whose pack is not loaded is "not loaded", never "no service".
- **Day-stable** (D5). Within a day, static geography is treated as unchanged. Nothing on an interaction (a tap, a route change, a language change, a renderer recreation, a resume) polls, rebuilds, invalidates or resends it. Each pack refreshes at most once per rolling 24 h; the exact schedule, offline and failure accounting, and safe activation are engineering's ([§19.3](../renderer-contract.md)). A failed refresh keeps the last good version; a missing or corrupt pack is repaired from a local copy first.
- **Sessions hold a version.** An open stop, an active journey and a reminder snapshot refer to the version they started with, and a refresh activates only at a safe moment (no open stop, no card motion), as the adoption gate already does.

```ts
export interface PackRef { region: RegionId; version: string; builtAt: string }
export interface StaticPacks {
  readonly loaded: ReadStore<readonly PackRef[]>;
  /** Loads (from the cache, the baked baseline or the network) the packs covering these regions; never on an interaction. */
  ensure(regions: readonly RegionId[]): Promise<void>;
  /** The once-a-day check per pack; one attempt at a time, shared with the renderer's datasets. */
  refreshDue(now: number): readonly RegionId[];
}
```

Live ETAs, GPS, A2 events and disruptions stay live and are not affected by any of this.

Step 4.4a landed the device half of this ([migration plan](migration-plan.md#phase-4-data-core-and-services)). What differs from the sketch above, for now:
- **Who runs it.** `services/static-packs.ts`'s `StaticPacks` runs in the data worker, owned by `DataCore`, so the index the page's catalog is built from and the one ETAs are matched against stay one. The page sees the refs: each init reply and refreshed index carries `packs`, and `StaticCatalog` keeps them (`CatalogView.packs`), for the renderer's datasets to match.
- **One region.** `core/packs.ts` has the regions (`taipei`: Taipei and New Taipei) and the pure rules: `packCheckIn` (R4: 24 h, an hour after an unreachable attempt, a future attempt time is expired), `packProblem` (R7: hash, region, format, ids, the `ntpc:` prefix; the ±20 % and lost-source check is the index refresh's `refreshOutcome`). With one region the index is its pack; merging packs comes with the second region.
- **Loading** (`ensure`) is the active pack, else the previous one, else the baseline (the bundled seed); never a download. The default region's bodies keep the index cache's key (`static-v1`, plus `static-prev-v1` and the record `static-packs-v1`), so an older bundle (an OTA rollback) still finds its cache. After an app update (`appVersion` differs from the record's), the baseline is read once, off the launch path, and replaces an older pack if it passes the refresh check (R8).
- **The publisher is a seam.** `data/pack-publisher.ts` reads `<PACKS_BASE>/manifest.json` and gzip packs named by their sha256; `scripts/build-packs.mjs` writes them from the seed. No host serves them yet (`PACKS_BASE` is empty): the worker then runs no check, and the live-feed refresh (unchanged: 24 h TTL, retry ladder, six-hour rejection) produces the region's pack, activated like a published one (`local-<builtAt>` versions). With a host, the daily check, at least 10 s after init and on the worker's timer, replaces the live refresh; a check's failure or rejection shows as the refresh problem.
- **Not yet:** the renderer's local datasets (§19.3 R3, R9–R11: the native file store, `datasets` in the scene, `missingDataset`) and on-demand regions. Those land with step 3.8 and a second region.

#### Scheduled regions on demand

The rest of Taiwan's buses (other counties' city buses and the Highway Bureau coaches, all from TDX, all timetable only) come as **scheduled regions**, not as `StaticPacks` regions. `StaticPacks` is the refreshable, validated index of the city feeds (one region, `taipei`); the scheduled layer is a read-only overlay the data core lays over each index it posts, as the Taipei–Keelung intercity bundle already was. We deliberately generalised that overlay to N bundles loaded on demand instead of extending `StaticPacks` now. Follow-up: fold the scheduled regions into `StaticPacks` (versioned, cached, refreshed per region) once packs are published.

- **Region = bundle.** `geo/sched/regions.json` (`sched-regions/1`, next to the seed; a missing file is no regions, silently) lists each region's `id`, names, `bbox`, `file` and the id `sources` it owns. Each file is an `intercity/1` bundle (`core/intercity.ts`) with a required `region` equal to its manifest row; a file without it, or naming another region, is rejected. The boot bundle `geo/intercity.json.gz` has no `region` and is always laid, as region `kl`.
- **Provider identity is not geography.** Ids carry their source (`kee:R…`, `thb:R…`); a bundle may reference another source's location (a `thb:` coach at `kee:L5`, a `kee:` route at `tpe:L123`) and then carries a copy of that record; the pipeline keeps one canonical record per id, and the overlay adds a copy only where the index lacks it. Each county's bundle carries a copy of every Highway Bureau route that stops there, so the same `thb:` route can be in several loaded bundles: the overlay (`withScheduled`) lays each route and pattern key once, from the first bundle that has it.
- **Which ids are scheduled.** `isScheduledId`: an id whose source is not a city feed (`tpe`, `ntpc`). Those rows carry their own tier and clock and stay out of the city ETA logic. Get-off alerts serve them too, along their own source's road shapes.
- **Loading.** The page (`services/sched-regions.ts`, rules in `core/sched-regions.ts`) asks the worker (`ensureRegions`) for a set of regions; every ask names the **pinned** regions, those serving the favourites, the open route and the open stop, so they are never dropped from under the screen, plus the **view's** regions when the map comes to rest (debounced 400 ms, from zoom 8 up): the one whose box holds the view's centre, then those covering at least a fifth of the view, at most 3 and at most `MAX_REGIONS` with the pinned ones (but at least one), and in the same way those whose box holds the **place the zero-state sheet ranks from** (`near`), which the map need not show: a rider already using the map when their real position arrives from another city keeps the map, and the sheet still lists the stops there. A deep link's region is asked with them, and the link waits up to 5 s for it to reach the catalog before it is resolved. The worker shares downloads in flight, forgets a failed one, keeps at most `MAX_REGIONS` (6) besides `kl`, dropping the least recently asked (never one asked in the same call), and posts an `index` event (`region`) whenever what is laid changed; the page adopts it through the catalog adoption gate like a refresh. If a scheduled stop is open then, the gate uses the region's other stops at once and keeps the open stop as it was until it closes (`core/catalog-beside.ts`), so the map around the rider does not stay empty. Every posted index is laid from the bare index, so a dropped region is gone from the next one. An ask may take minutes on a slow link: its timeout (3 min) never counts as a lost worker. A restarted worker has no regions: the page asks for its last set again when the catalog in use lacks it (also after an ask failed).
- **While stops may still arrive.** `SchedRegions.arriving` is true from boot until the first ask is answered, while an ask waits out the debounce for a region not yet laid (the view's or the sheet's place's), and while an ask is in flight; a failed ask ends it. An empty zero-state sheet then says stop data is loading instead of that there are no stops. With cards already up (a coach stop of the boot bundle), it says more stops are loading while the county around its place is not all there (`arrivingNear`). Launch centres on a fix anywhere in Taiwan (`core/nearby` `inTaiwan`) and asks for that county at once, before the map gets there. Until the map reports its bounds, or while those it reports are still another place's (the web map's `moveend` is heard before the new bounds are), the region under its centre is asked for.
- **When a region does not load.** `SchedRegions` asks again after 5 s, doubling up to 5 minutes, at once when the connection is back (`app/connectivity`) and when the rider taps Retry; an unreadable manifest is treated the same. Until then `failedAt(place)` is true inside that region's box, and the zero-state sheet says some stops could not be loaded, never that there are none. It stays quiet where most of the stops listed are Taipei's or New Taipei's own, since a neighbouring county's box reaches in there.
- **Shared sources by id.** A source several regions list (`thb`) is found through the manifest's `shared` map: `"shared": { "thb": { "R<name>": ["tao", "hsz"], "T<StopID>": ["tao"], "L<id>": […] } }`, keyed by the id without its source (`thb:R1818` → `R1818`; a stop id `thb:T123.0` is looked up as `T123.0`, then `T123`). Of the regions listed, one already loaded serves, else the first.
- **Not loaded is not "no service".** Search and nearby cover what is loaded; the scope notes (`core/scope.ts`) say other cities' data loads when the map shows them.

### StaticCatalog

```ts
export interface StaticCatalog {
  readonly state: ReadStore<CatalogState>;       // { status: 'loading'|'ready'|'failed', generation, index, places, placeById, locToPlace, … }
  /** A newer index is ready but not yet adopted (the app adopts when the router is idle; see app-shell.md). */
  readonly latest: ReadStore<CatalogSnapshot | null>;
  adopt(generation: number): void;
  retry(): void;                                 // cold start with no seed and no network shows an error with Retry
  /** Restarts a dead worker and re-inits; pollers waiting on arrivals fail fast instead of timing out one by one. */
  restart(reason: string): void;
}
```

The catalog is built from the loaded packs (it merges them; stops shared by two sources keep one physical boarding side) and owns:
- `groupPlaces` and the derived lookups;
- the search index and route keys;
- the pack versions it was built from, which the renderer's local datasets must match (one shared daily refresh owner, never across the bridge);
- the adoption policy hook.

Snapshots are frozen: nothing mutates an index after publication. An earlier bug (an old index kept alive by the search cache and the predictor) disappears, because consumers hold a generation and re-read on change.

Step 4.4 landed the service ([migration plan](migration-plan.md#phase-4-data-core-and-services)). What differs from the sketch above, for now:
- **`services/static-catalog.ts`'s `StaticCatalog`** takes the worker client by shape (`init`, `onIndex`, `restartWorker`, an optional `build`, `clock`, `log`). `state` is `{ status, generation, catalog, source, error }` with `catalog` the frozen `core/catalog` value (the index, places, `placeById`, `locToPlace`); the search index and route keys are still the app root's lazy caches, dropped on each change. The search index is pre-warmed when idle in steps of 250 places or routes, one task each (`core/search-index-steps`), so no single task builds it whole; a search typed mid-build finishes it at once. `load(started?)` takes the init boot started beside the map, so the catalog is built when the map is up, as before; `retry()` is the Retry of `ui/startup-error`'s panel, which is unchanged.
- **`latest` and `adopt(generation)`.** An index the worker pushes (a refresh, or a browser flow calling `data.onIndex`) gets a new generation and waits as `latest`; a newer one supersedes it. Nothing is adopted before the first load is ready.
- **The adoption gate** is `src/app/catalog-adoption.ts` over `router.whenIdle` (the synchronous face of `router.idle()`; [app-shell.md](app-shell.md#app-level-stores)). While it waits, each arrival is handed to `held`, where `main.ts` still takes the purely additive `routeIdByPath` under an open stop (the in-place patch stays until consumers hold generations).
- **Restart.** `DataClient` takes a `WorkerHost` (`ports/`; `liveWorkerHost` starts data/worker.ts) or a bare port, and calls `onWorkerLost` when a call is left unanswered for 60 s (an error event alone still only rejects the waiting calls: a worker can throw and live on). The page hands that to `StaticCatalog.restart`, which asks `DataClient.restart`: every waiting call is rejected at once, the old worker is terminated, a fresh one gets the last init that answered, and calls made meanwhile wait for it. An index the fresh worker loads is offered like a refresh only when it is newer than the one in use and the one waiting (a fresh worker may load an older seed). The re-init has the same 60 s timeout. At most three restarts a session, 60 s apart, so a worker that dies at once is not looped.

### Arrivals

```ts
export interface ArrivalsService {
  /** One watch per on-screen need. The service merges watches into gate requests and owns cadence, backoff and pausing. */
  watch(req: { key: string; locationIds: readonly Id[]; scope?: ArrivalScope; purpose: 'stop' | 'route' | 'home' }):
    ArrivalsWatch;
}
export interface ArrivalsWatch {
  readonly state: ReadStore<ArrivalsView>;       // rows, per-city FeedClock, failure, next retry, unchanged flag
  refresh(): RefreshResult;                      // user pull / Retry
  close(): void;
}
export interface FeedClock { city: City; sourceUpdatedAt: number | null; receivedAt: number; verdict: 'ok' | 'missing' | 'ahead' }
```

- Pausing for a hidden page, offline or a peeked sheet becomes the service's job, fed by `Presence` and the demand reducer (below). Screens stop calling `setPaused`.
- `ArrivalsView` keeps payload and transport metadata apart, and makes per-city clocks first-class (`FeedClock`) instead of rebuilding them with `cityClocks()`.
- One ingest policy covers both cities' future and missing clocks, and the unmatched-row diagnostic covers both cities.
- The near-term/frozen-estimate history (`data/eta-history.ts`, `taipei-eta.ts`, `ntpc-eta.ts`) becomes one pure module in `core/`.
- `observeDepartures` stays a pure reducer. The stop feature keeps the `DepartureLog` in its model, because it is stop-view state.

Step 4.5 landed the first half of this (`services/arrivals.ts`, `core/eta-clock.ts`, `core/eta-history.ts`; [migration plan](migration-plan.md#phase-4-data-core-and-services)). What differs from the sketch above, for now:
- `watch` takes the loop's callbacks beside the `state` store, and a composite `fetch` in place of `locationIds` (the route's own and loop rows, asked together). The watch has `start`, `stop`, `setPaused` and `retryNow`, because the screens still decide when it runs; since 4.6 the pause is the demand reducer's verdict (`stopEtaNeed`, `routeEtaNeed`), and a watch that is started and stopped by the app root's demand, leaving `close`, comes later.
- `ArrivalsResult` is not split yet: `FeedClock`s are derived from it (`feedClocksOf`), received at the result's `fetchedAt`, the older receipt of the cities it combines.
- A result with no rows has one clock, dated by one city: a watch's scope's route city, or for a stop the one city whose routes serve the whole stop (`cityOfLocations`), else Taipei's. The watch's view clocks and the poll loop's cadence and "unchanged" verdict (`data/poller`'s `city`, taken when the watch starts) use the watch's city; the stop sheet's freshness and clock notices (`presentLocation`'s `city`) use the selected side's, read from the index at each render. So an empty New Taipei side is never dated by Taipei's clock, nor an empty Taipei side by New Taipei's: a clock the result does not carry reads as missing, and a failed download there is named.
- The ingest policy is one table (`FEED_CLOCK_POLICY`) over one rule (`judgeFeedClock`), but its rows still differ by city as before: which behaviour both cities should share is a product decision the table now makes a one-line change.

### Fleet

```ts
export interface FleetService {
  /** What the app needs to see; the service decides which feeds to poll and how often. */
  setDemand(d: FleetDemand | null): void;
  readonly ready: boolean;                       // a predictor on the current index (predictor split P.4: done)
  shapeFor(pattern: PatternKey): RouteShape | null;        // the shape a pattern's s values refer to (done)
  nextBusToStop(q: NextBusQuery): NextBusResult | null;   // ETA veto and A2 'reported-past' applied inside (done)
  readonly view: ReadStore<FleetViewHandle>;     // the FleetView for the current scope (core/prediction/contract; the presenter samples it)
  readonly health: ReadStore<Record<City, FeedHealth>>;   // last good update; > 90 s = stale city, buses hidden (north star §2)
}
export interface FleetDemand {
  purpose: 'follow' | 'route' | 'stop' | 'map';
  cities: readonly City[];
  scope: ScopeSpec;                               // route pattern(s), stop neighbourhood or visible bounds
  a2?: { route: PatternKey; stopOccurrence: number } | null;
}
```

The service owns:
- the GPS pollers and the A2 feed;
- the predictor and its model loads (road shapes, progress model, dwell, signals, sim priors, through `GeoBundles`);
- liveries;
- per-city feed health.

The "single silent bus > 90 s" and "stale city feed" rules from the north star live here, once, for every backend.

### Signals, geo bundles, location, prefs

- **`SignalsService`** loads `signal-state`, `signal-direction` and `signal-phase` through `GeoBundles` and evaluates heads for a scope at a `Clock` time. Today `backends/gl-js/signal-layer.ts` evaluates on its own clock and the predictor on another. The display gate is a presentation rule ([map-presentation.md](map-presentation.md)).
- **`GeoBundles`** (`services/geo-bundles.ts`, step 4.1: done) is one instance holding every memoised bundle promise: stop lane shards (the 8 most recently used), road shapes per city and their GPS-refined overlay, crossings, bus platforms, signal state and signal directions. Each keeps its loader's cache and failure rule (road shapes, lanes and signals forget a failure so the next call retries; crossings and platforms remember it). It fetches through `Deps` (`fetch(path, init)`, `log`), so a test makes a fresh instance instead of resetting modules, and a recorded session can answer the fetches. The composition root makes the page's one instance and hands it to the route view, the stop view, the signal layer, the ride reminder and, through `PredictorEnv.geo`, the predictor, which shares the signal directions with the signal layer. The predictor's own model bundles (progress, dwell, signal phases, sim priors) keep their loaders for now. It also gives the renderer's bundled copies (§17–§18) one place to agree on versions.
- **`LocationService`** wraps today's `LocationTracker` (already port-based; `LocationProvider`), publishes one `DeviceFix` type, and exports its fake. See [active-journey.md](active-journey.md#location).
- **`Prefs`** brings together `SettingsStore`, `HomeStore` (favourites), `RecentsStore`, language and `launch-view`. It is all over `KvStore.sync`, with `subscribe`.

## The demand reducer

```ts
// core/live-demand.ts: pure.
export function liveDemand(s: {
  mounted: ScreenKind; frame: NavigationFrame; sheet: LayoutState['sheet']; settings: Settings; journey: JourneyPhase | null;
  presence: { hidden: boolean; online: boolean }; dataMode: 'normal' | 'low';
}): {
  eta: { stop?: EtaNeed; route?: EtaNeed; home?: EtaNeed };      // which watches should be live, which paused
  fleet: FleetDemand | null;
  tiles: 'normal' | 'reduced';
};
```

The demand reducer replaces the eight scattered lifecycle sites with one table-tested function. It is where the 15 s GPS period, the 0.72 sheet pause and the "A2 only within three stops" rule become readable policy. The low-data mode is one more input here.

The app root recomputes demand when the router, layout, settings, journey or presence change. The services apply the result.

Step 4.6 landed the reducer's functions ([migration plan](migration-plan.md#phase-4-data-core-and-services)). What differs from the sketch above, for now:
- **One function per need, and `liveDemand` for all of them.** `core/live-demand.ts` holds `fleetDemand` (the live buses, step 2.2b's rules, moved from `core/fleet-demand.ts`), `stopEtaNeed` (the 0.72 peek pause, `STOP_PEEK_PAUSE`), `routeEtaNeed` (paused offline), `journeyGps` (the journey bar's city) and `stopEventNeed` (the A2 near gate, over core/stop-events' `wantsStopEvents`); `liveDemand(state)` returns them together, and its table test covers screen × sheet × presence (online) × journey. An `EtaNeed` is `off`, `live` or `paused`.
- **GPS cadence by purpose.** `GPS_POLL_MS` gives each purpose (`route`, `stop`, `map`, `journey`) its period, today 15 s for all; a `FleetDemand` carries its `purpose` and `periodMs`, and the journey need its own. `FleetService` polls each city at the demanded period (a city polled at another period restarts), primes a route at the route period, and takes the journey need through `FleetDeps.journey` in place of `journeyCity`.
- **The trigger sites stay.** Each site asks for the need it triggers and the service applies it: `startBuses` the fleet demand, the sheet's frame the stop watch's pause, `features/route/arrivals` the route watch's pause, the follow controller the A2 need, the fleet the journey need after each batch and whenever the map's pollers change (a shared poller that stops hands the journey its own). The app root does not recompute one demand on every change yet; the screens still create and close their watches; `connectionChanged`'s poll-now on reconnect is an event, not demand. A hidden page is still data/poller's and the bus layer's own pause (no `Presence` input), and there is no low-data input or `tiles` need yet.

## Contract types: where they live

| Type | Home | Change |
| --- | --- | --- |
| `StopLocation`, `RouteVisit`, `Place`, `Route`, `StaticIndex`, `Arrival`, `ArrivalStatus`, `Freshness` | `core/types.ts` (as today) | `StaticIndex` becomes `Readonly` deep; the legacy-optional fields (`sources`, `i18nVersion`, `headway`) get migrated defaults at load so consumers stop writing `?? ['tpe']` |
| `ArrivalsResult` | split into `ArrivalsPayload` (`core/types.ts`) + `FeedClock[]` + transport meta (`services/arrivals`) | `fetchedAt` typed as nullable where it can be |
| `TransitProvider` | removed (replaced by `TransitFeeds` + `DataCore`) | |
| bus `Fix` vs device fix | `BusFix` (predictor) and `DeviceFix` (location) | `BusFix` done (Phase 0); `DeviceFix` with step 1.4 |
| `City` | `ports/` (re-exported by `core/types.ts`) | one spelling (done, Phase 0) |

## Tests that come with this

- Each service is tested with `VirtualClock` (the clock and the scheduler), `FakePresence`, `FakeHttp`/`ReplayFeeds` and `MemoryKv`. No `vi.stubGlobal`, no fake `document`.
- `DataCore` tests construct a fresh core per test. Today the worker's module state persists between tests that import it with a stubbed `self`.
- `liveDemand` gets a table test that covers each screen × sheet × presence (online) × journey combination.
- The existing pure tests (`eta-gate`, `departures`, `taipei-eta`, `ntpc-eta`, `poller`, `bus-replay*`) keep passing unchanged. They are the regression net for the extraction.
