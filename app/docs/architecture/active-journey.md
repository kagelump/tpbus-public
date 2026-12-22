# Active Journey: journey, follow view, reminder and location

> **Status: approved by the owner 2026-12-04; proposed 2026-12-02 and revised the same day for owner decisions D1, D2 and D9 and the requirements of headless sessions and one location owner. Not yet approved.** Part of the [architecture plan](README.md). It models Hero CUJ #2 ([product north star](../../../docs/product-north-star.md)) with the owners named in [renderer contract §2 and §5](../renderer-contract.md#2-ownership-and-dependency-boundaries). It does **not** change the native reminder runtime, the C matcher or the wire contract v1 of [ride-reminder-design.md](../ride-reminder-design.md). Those are gated on physical-device validation.
>
> The location boundary in [Location](#location-the-boundary) is the concrete interface the ride work asked to agree before the ride code moves. The owner agreed it on 2026-12-04, with update frequency and foreground/background needs added.

## Today: two journeys that do not know about each other

| | Follow-a-bus (跟車視角) | Get-off reminder (下車提醒) |
| --- | --- | --- |
| State | `FollowController.ride: RideState \| null` in `features/follow` (about 25 fields; in `main.ts` until step 2.4b) | native `RideReminderRuntime` (source of truth), mirrored by `RideReminderUi` (738 lines: native sync, preflight with network fetches, and DOM in one class) |
| Bound to | a vehicle (the next bus for the *selected* stop) | a route snapshot and a destination occurrence |
| Position from | bus GPS (predictor `displayS` on a `SmoothPath`) | rider GPS through the C matcher |
| Lifetime | until it ends (Back, the FAB, another route or direction, closing to the map); leaving the route for a stop or search suspends it, and Back resumes it on the same bus (step 2.4) | durable; survives navigation and the WebView, but not process death |
| Tick | the renderer's: a rAF in `bus-layer`, or `RendererMapHost`'s 350 ms interval | native location callbacks |
| "Your stop" | `route.selectedOccurrence` (really the boarding stop) | `destinationOccurrence` (journey-window index ≠ displayed index) |

Where they collide:
- **Names.** `RideState` means two different things (`features/follow/controller.ts` and `core/ride-reminder.ts:69`). "Journey" means a service window, a renderer mode and the product CUJ.
- **Two "your stop" counts** can be on screen at once.
- **No rider-GPS fallback.** When the bus goes quiet the banner says so after 60 s and the view freezes. The north star asks to fall back to the rider's own GPS after 90 s.
- **The thresholds disagree** (since step 5.2 they are one table, `FRESHNESS` in `core/freshness.ts`, with these values):

  | Threshold | Value |
  | --- | --- |
  | `RIDE_STALE_S` | 60 s |
  | north-star silent bus | 90 s |
  | `ESTIMATED_JOURNEY_MAX_AGE_MS` | 90 s |
  | reminder progress and Live Activity freshness | 15 s |
  | grey "stale" dot | 60 s |
  | user and device fix | 10 min |
  | saved fix | 2 h |
  | any fix | 6 h |
- **`core/journey-position.ts` is half-built.** It defines `ridingConfident`, `disembarked` and an estimated position, but only `browsing` and `remoteFollow` are ever set, and only by `RendererMapHost`. Since step 5.2, `riderLocation` (`core/rider-estimate.ts`) produces `ridingConfident` and the estimated position from the rider estimate; since step 5.3 the journey runtime gives it (`JourneyRuntime.location`), and the host takes it once it has a rule for its two writers (the follow view's `remoteFollow` and the journey).
- **The follow view depends on the renderer.** Its tick and band verdicts live in the renderer, against invariant 1 (a disposable renderer must never interrupt an Active Journey). For a camera mode that is acceptable; for a journey it is not.
- **Location has no single stream.** There are seven fix shapes (`LocationFix`, `Fix`/`TrackedFix`, `UserFix`, `DeviceGpsFix`, `RideFix`, `LaunchFix`, `LatLon`). `main.ts` copied each fix into the `userFix`/`youFix` globals that ten consumers read; since step 1.4 they read `userFix()` over `services/location`'s store (`youFix` was always the same object and is gone).


## Owner decisions this design follows (2026-12-04)

| Decision | What it means here |
| --- | --- |
| **D1.** Watching, tapping or following a bus is a camera and browsing mode, not a journey start or boarding evidence. Arrival tracking and an active trip are distinct; sharing services does not merge their lifecycles. | Three lifecycles below, with no shared state. The earlier `watching` phase and the `follow` field inside `JourneyState` are gone. |
| **D2.** Freshness thresholds are purpose-specific and owned in one place. Rider GPS, the predicted bus position and optional motion evidence may be blended; modestly stale bus GPS stays useful when corroborated. Get-off alerts lean early rather than late, without false alerts or wrong-route matches. Exact numbers come from tuning, not from this decision. | The fixed-priority estimator (bus, then reminder, then device) is replaced by an evidence-based one with per-purpose freshness ([Estimator](#the-rider-estimate-evidence-not-a-fixed-order)). The native matcher stays the authority for the alert. |
| **D9.** One active rider journey. It tracks every top viable candidate route to the destination, not one chosen bus. Candidate watches share the underlying resources, are distinct from the active trip and from boarding, and are ranked by relevance and catchability. | `JourneyState.candidates`, with a separate commitment step ([Candidates](#candidate-watches-d9)). |
| **D7, D8.** Framework-independent controllers, state and actions; thin DOM bindings; embeddable feature views not coupled to navigation. | The journey, follow and arrival pieces are headless models with thin views; navigation never ends a journey ([app-shell.md](app-shell.md#anatomy-of-a-feature-module)). |

## Target

Three lifecycles that may share services (fleet, arrivals, location) but never state:

| Lifecycle | What it is | Starts | Ends | Owner |
| --- | --- | --- | --- | --- |
| **Follow view** (browsing) | A camera mode over one bus | Tapping or following a bus | A gesture that leaves it, the FAB or Back, another route or direction, closing to the map, or the bus going away. Leaving for a stop or search suspends it; Back resumes it on the same bus | `features/follow`, over the pure `FollowView` reducer |
| **Arrival tracking** (candidate watches) | Live arrivals and buses for the routes that could take the rider to a destination | A stop, the planner or a journey asking for it | When nothing asks any more | `services/journey`'s candidate set, over shared fleet and arrivals subscriptions |
| **Active journey** (at most one) | The rider's trip, possibly with a get-off reminder | An explicit start (the bell, or a later Start), or a separately approved auto-detection policy (#53) | An explicit end, the reminder's terminal state, arrival or expiry | `JourneyController` and its runtime |

Following a bus never creates a journey, never sets boarding, and is never rider evidence. An active journey may *offer* a follow view of the bus the rider committed to. Ending that view does not end the journey, and navigation never ends it.

```
LocationService ─DeviceFix (raw, never overwritten)──┐
FleetService ─bus predictions (own provenance)───────┼─► estimateRider (pure, per purpose) ─► RiderEstimate
ReminderSession ─matcher status──────────────────────┤                                          │
(optional) motion / proximity evidence ──────────────┘                                          ▼
user actions ─► JourneyController (pure reducer) ─► state + effects ─► JourneyRuntime (ports, clock)
                     │                                                    ├─ reminder.start/stop/update → ReminderRuntime port
                     └─ candidates ─► demand (shared subscriptions) ──────┼─ fleet / arrivals demand
                                                                          └─ MapIntent.journey, MapIntent.location (journey mode)
FollowView (pure, browsing) ─► CameraIntent ─► CameraDirector         (separate: never reads or writes JourneyState)
```

### Ports

`LocationService` is specified in [Location](#location-the-boundary). The reminder port is today's bridge:

```ts
// ports/reminder.ts: today's RideReminderBridge, unchanged (wire v1), renamed at the type level only.
export type ReminderRuntime = RideReminderBridge;
```

### Pure pieces in `core/journey/`

```ts
export interface Trip {
  routeId: Id; direction: Direction;
  boarding: number | null;              // displayed occurrence
  destination: number | null;           // displayed occurrence (journey-window mapping stays inside the snapshot builder)
  snapshot?: RideRouteSnapshot;
}

/** No `watching`: following a bus is not a journey (D1). */
export type JourneyPhase = 'idle' | 'planned' | 'onboard' | 'approaching' | 'arrived' | 'ended';

export interface JourneyState {
  phase: JourneyPhase;
  destination: PlaceRef | null;         // where the rider is going; set by an explicit start
  candidates: CandidateWatch[];         // D9: every top viable route to the destination, ranked
  trip: Trip | null;                    // the committed candidate, once the rider is on it (or said so)
  boarding: 'unknown' | 'assumed' | 'confirmed';   // #53's detector feeds this later; abstention is a valid outcome
  reminder: { sessionId: string; revision: number; status: RideStatus } | null;
  position: RiderEstimate;              // inferred, with provenance; never written back into location state
  ended?: 'user' | 'arrived' | 'reminderTerminal' | 'routeGone' | 'expired';
}

export type JourneyEvent =
  | { type: 'start'; destination: PlaceRef; trip?: Trip; remind: boolean }   // explicit only (D1)
  | { type: 'candidates'; list: CandidateWatch[] }                         // from the candidate service (D9)
  | { type: 'commit'; candidate: CandidateKey; evidence: 'user' | 'reminderMatch' | 'autoDetect' }
  | { type: 'evidence'; evidence: Evidence }
  | { type: 'reminderStatus'; status: RideStatus | null }
  | { type: 'setDestination'; occurrence: number }
  | { type: 'tick' }
  | { type: 'end' };

export type JourneyEffect =
  | { type: 'reminder.start'; config: RideSessionConfig }
  | { type: 'reminder.update'; occurrence: number; revision: number }
  | { type: 'reminder.stop'; sessionId: string }
  | { type: 'demand'; candidates: CandidateKey[] }      // what the shared subscriptions must cover
  | { type: 'announce'; text: I18nKey };

export function reduceJourney(s: JourneyState, e: JourneyEvent, now: number): { state: JourneyState; effects: JourneyEffect[] };
```

There is no `navigate` event and no camera effect: the journey neither knows nor cares which screen is mounted.

### Candidate watches (D9)

```ts
export interface CandidateKey { routeId: Id; direction: Direction; boarding: number; alighting: number }   // occurrences on that route
export interface CandidateWatch {
  key: CandidateKey;
  rank: number;                         // relevance first, then catchability
  catchability: 'likely' | 'tight' | 'missed' | 'unknown';
  nextVehicles: VehicleKey[];           // from the shared fleet and arrivals data; empty when unknown
  retired?: 'missed' | 'routeGone' | 'outranked' | 'committed';
}
```

- The candidate service computes the list from the catalog, arrivals and the rider's distance to each boarding stop. It holds **one** subscription per stop and route across every candidate and every screen: an arrival board embedded in the planner and the journey's own watch of the same stop share it.
- Committing to a candidate (the rider says so, or the reminder's matcher confirms the route) makes it the `trip`. The other candidates are retired, not deleted, so a missed bus can fall back to the next one.
- Ranking and replanning algorithms are separate work. This design fixes only the shape and the lifecycle.

### The rider estimate: evidence, not a fixed order

```ts
export type Purpose = 'display' | 'alert' | 'camera';
export interface Evidence {
  id: string;
  kind: 'busPrediction' | 'reminderMatch' | 'deviceFix' | 'motion';
  progressM?: number; coordinate?: LonLat; accuracyM?: number;
  observedAt: number;
  derivedFrom?: string[];               // ids of the evidence it was computed from; such pairs are not independent
}
export interface RiderEstimate {
  progressM: number | null;
  nextOccurrence: number | null;
  confidence: 'high' | 'medium' | 'low' | 'none';
  provenance: Evidence['kind'][];
  at: number;
}
export function estimateRider(i: {
  trip: Trip; evidence: readonly Evidence[]; boarding: JourneyState['boarding'];
  purpose: Purpose; now: number; freshness: FreshnessPolicy;
}): RiderEstimate;
```

- **One owner for thresholds.** `core/freshness.ts` holds every age limit by purpose: the banner, the grey bus, the estimate for display, the estimate for an alert, the Live Activity, the you-dot, the saved fix. The values in [Today](#today-two-journeys-that-do-not-know-about-each-other) become its starting table. Changing one is a reviewed change to one file, with replay evidence.
- **Corroboration, not priority.** Bus GPS within its display freshness counts alone. Bus GPS that is older, up to a separate corroborated limit, counts only when an *independent* source (the rider's GPS on the route, or the matcher) agrees with it within a tolerance. Evidence derived from another piece (`derivedFrom`) never corroborates it.
- **No estimate without a reason to think the rider is aboard.** With `boarding: 'unknown'` and no established matcher match, the estimate is `none`. A walking rider is never snapped to a passing bus.
- **Measured and inferred stay apart.** The raw `DeviceFix` stays in `LocationService`. The predicted bus position stays in the fleet service. Only the inferred rider progress lives here.
- **Alerts lean early, and native decides them.** The `alert` purpose uses tighter freshness and asks for higher confidence. It informs the page's own copy ("get ready"); it never raises the get-off alert. The native runtime and the C matcher remain the authority for the alert, and any change to their timing is evidence-driven ([ride-reminder-design.md](../ride-reminder-design.md)).
- It never invents a position. Its output feeds the banner model (`core/ride-banner.ts`), the renderer's `LocationPresentation` (which can finally use `ridingConfident` and `estimatedJourney`), and the journey bar.

Step 5.2 landed this as `core/freshness.ts` (`FRESHNESS`, `FreshnessPolicy`) and `core/rider-estimate.ts` (`estimateRider`, `reminderEvidence`, `riderLocation`), with today's values and no behaviour change; the journey bar's progress rule (`freshJourneyProgress`) already goes through it. Its additive deviations and the values still open for tuning are listed in [migration-plan.md](migration-plan.md) step 5.2.

### The follow view (browsing)

**`FollowView` (`core/follow/follow-view.ts`)** carries the camera mode that is implicit in today's `ride` flags. It belongs to `features/follow`, not to the journey:

```ts
export interface FollowViewState {
  mode: 'flying' | 'following' | 'looking' | 'paused';
  vehicle: VehicleKey;
  // the sticky manual zoom (north star §1) is the camera director's: CameraDirector.sticky.followZoomOffset (step 3.5e)
  lookUntil: number | null;
  leg: SmartLeg | null; lastCut: number | null;
  profile: RideProfile;                 // normal or low power, taken on entry
}
export function stepFollowView(s: FollowViewState, input: { bus: BusSample | null; watch?: FramingWatchState; gesture?: GestureEnd; now: number }):
  { state: FollowViewState; camera?: CameraIntent };
```

Only the native leg model is kept: `planSmartLeg` plus framing watches. The GL JS per-frame path (`smartRideCamera`, `smartRideViewport`) was deleted in step 3.6d. On GL JS, the backend answers watches the same way native does. The follow view ticks on its own `Scheduler` (1 s while following), not the renderer's, and it may keep depending on the renderer's framing verdicts: a disposable renderer may interrupt a camera mode, never a journey.

### `services/journey`: the runtime

```ts
export interface JourneyRuntime {
  readonly state: ReadStore<JourneyState>;
  dispatch(e: Extract<JourneyEvent, { type: 'start' | 'commit' | 'setDestination' | 'end' }>): void;
}
export function createJourneyRuntime(d: {
  clock: Clock; scheduler: Scheduler; fleet: FleetService; arrivals: ArrivalsService; location: LocationService;
  candidates: CandidateService; reminder: ReminderSession | null; mapIntent: MapIntentWriter<'journey' | 'location'>;
}): JourneyRuntime;
```

The runtime:
- subscribes to fleet, arrivals, location and reminder status, and turns them into `evidence` and `candidates` events;
- ticks on its own `Scheduler` while a journey is active, and not at all while idle;
- runs the effects; `demand` effects set the shared subscriptions, never per-screen pollers;
- writes `MapIntent.journey` (ride-ahead, destination) and the journey mode into `MapIntent.location`;
- exposes read-only projections that need no map, no WebView view and no DOM, for the journey bar, a widget, a Live Activity mirror or a test. A second projection consumer can attach and detach without touching the journey.

Step 5.3 landed this as `core/journey-controller.ts` (`reduceJourney`, `JourneyState`, `JourneyStage`) and `services/journey.ts` (`JourneyRuntime`), with no user-visible change. The runtime builds the `ReminderSession` and also runs the bell's start flow (its preflight, the stop starting, the problem under it), which the UI draws. Its additive deviations, and what is not wired yet (a candidate service, fleet and location evidence, the renderer host's location input), are listed in [migration-plan.md](migration-plan.md) step 5.3.

### The reminder, split three ways

| Piece | Where | From |
| --- | --- | --- |
| `ReminderSession` (non-DOM): connect, reconcile on start/visibility/pageshow/`sessionOpened`, receive with the revision and generation guards, start/stop/update, Undo, the bus plate | `services/reminder-session.ts` (step 5.1; the page's visibility events stay in the UI, which calls `reconcile` and `pageHidden`) | `RideReminderUi.connect`, `reconcile`, `receive` |
| `planReminder(detail, direction, occurrence, evidence, caps, language)`: draft, service choice or reason; `reminderNeeds` (which evidence to fetch), `reminderOutcome` (start at once or the problem) and `reminderSessionConfig`, without the DOM or the network | `core/plan-reminder.ts` (step 5.1) | `RideReminderUi`'s preflight, bell and start; can also serve the device validation and `scripts/audit-ride-reminders.mjs` |
| Service-order evidence fetch and cache | `services/ride-service-orders.ts` (step 5.1): `RideServiceOrders` over `KvStore`, `Clock`, `Scheduler` and its downloads (`platform/ride-service-orders.ts` live) | `ui/ride-service-orders.ts` |
| Start dialog, indicator, route-row affordance | `features/journey/reminder-ui.ts` (`RideReminderUi`: the DOM, drawing `JourneyRuntime.state`; step 5.3). The bell's preflight state is the journey's (`starting`, `problem`), its cache and fetch the runtime's | `ui/ride-reminder.ts` |
| Simulated runtime: `ReminderRuntime` on the TypeScript reference matcher with the native shells' decisions, plus test controls (a refused permission, a notification tap, an old fix, a session kept across a reload) | `sim/ride-reminder.ts` (step 5.1) | `fixtureRideReminder()` (`src/app/dev-ride-reminder.ts`) with `?fixture&ridesim`; both reminder flows run on it, and its scenario `tests/fixtures/ride-reminder-sequence.json` is the acceptance test the headless controller must pass (`tests/reminder-session.test.ts` runs it through `ReminderSession`) |

### Measurement: the three lifecycles and the reminder

The catalog's journey events ([analytics-and-observability.md](analytics-and-observability.md#product-catalog-v1)) map one to one onto the lifecycles above. Each event is emitted by the lifecycle's owner, never by a screen, so navigation, remounts and restores cannot count it twice:

| Events | Owner and transition | Reasons |
| --- | --- | --- |
| `bus_watch_started` / `bus_watch_ended` | `features/follow`: entering and leaving a follow view. `looking` and `paused` are modes inside it and do not end it | `user` (a gesture or navigation away), `unavailable` (the bus went away), `replaced` (another bus), `failed` (the view could not continue) |
| `arrival_tracking_started` / `arrival_tracking_ended` | The candidate service: its set of user-facing requesters (a stop, the planner, a journey) goes from empty to non-empty, and back. Shared subscription counts and embedded boards joining an open set do not count | `user`, `unavailable` (no candidate left), `replaced`, `failed` |
| `journey_started` / `journey_ended` | `JourneyController`'s runtime: the reducer's transition out of `idle` on an explicit `start`, and into `ended` | `user` → `cancelled`, `arrived` → `arrived`, `expired` → `expired`, `routeGone` → `unavailable`; `reminderTerminal` by the reminder's end: `triggered` → `arrived`, `missed` → `missed`, `failed` → `failed`, `expired` → `expired`. Step 5.3 adds this as a `Record` over `JourneyState['ended']` in `measurement/outcomes.ts`, so a new end reason fails typecheck |
| `reminder_armed`, `reminder_cancelled`, `reminder_ended` | `ReminderSession`: an accepted `start` (once per `sessionId`); a refused or failed `start` as `reminder_start_failed` with its cause; a `cancelled` status, whether from the app or the notification's Stop action; and the first other terminal status it reconciles for a session, through `REMINDER_END` (`alerted` → `triggered`, `expired`, `missed`, `failed`). A state the bundle does not know is `unrecognized`: reported as `bridge_mismatch` / `reminder_state`, not as an end | deduplicated by `sessionId` across native and JS, so a snapshot replay, a resume or a `sessionOpened` re-read never repeats one |

A silent replacement (a new reminder session naming the old one) is one `reminder_armed` and no `reminder_cancelled`, matching the native shells. Following a bus never emits a journey event (D1), and committing a candidate is not a second `journey_started`.

The runtime pieces also report to `Observability`: a failed reminder as `reminder_failed` with its cause (`REMINDER_CAUSE`, which maps every `RideReason`), a refused bridge operation once each, and a location request that finds no fix as `location_failed` (never a refused permission). No position, route, stop or bus id leaves the device.

## Location: the boundary

This is the interface the ride work asked to agree before the ride code moves. The owner agreed it on 2026-12-04, adding update frequency and foreground/background needs to each lease. It follows the location-owner decision: one logical owner of device location, multiplexed by consumer needs, with measured, inferred and camera positions kept apart.

```ts
// ports/location.ts
export interface DeviceFix {
  lon: number; lat: number; accuracyM: number | null; speedMps?: number; courseDeg?: number;
  takenAt: number;                     // Clock time
  source: 'watch' | 'request' | 'saved';
}
export type LocationPurpose = 'you-dot' | 'nearby' | 'locate' | 'heading-follow' | 'arrival-camera' | 'search-context' | 'journey';
export interface LocationNeed {
  purpose: LocationPurpose;
  accuracy: 'coarse' | 'fine';
  maxAgeMs: number;                    // the oldest fix this consumer accepts (from core/freshness.ts)
  intervalMs: number;                  // the desired update frequency: at most one fix per interval reaches this consumer
  runs: 'foreground' | 'background';   // whether the lease must keep delivering while the app is in the background
  heading?: boolean;
}
export interface LocationState {
  fix: DeviceFix | null;               // the newest measured fix; never an inferred position
  heading: number | null;
  permission: 'granted' | 'prompt' | 'denied' | 'unknown';
  watching: boolean;
  problem?: 'denied' | 'unavailable' | 'timeout' | 'invalid';
}
export interface LocationService {
  readonly state: ReadStore<LocationState>;
  /** Reference-counted: the service runs one watch that satisfies every live lease, and stops it when the last one is released. */
  lease(need: LocationNeed): { release(): void };
  /** One-shot. Reuses a fix within `maxAgeMs`; otherwise waits up to `timeoutMs`. Rejects promptly with the problem, never by watchdog. */
  request(need: LocationNeed & { timeoutMs: number }): Promise<DeviceFix>;
}
```

Rules:

1. **One logical owner per layer.**
   - In the page, `services/location` (wrapping today's `LocationTracker`) is the only code that calls `watchLocation`, `navigator.geolocation` or the `TPBusLocation` plugin.
   - On native, the process-scoped device adapters (`LocationService.swift`; `LocationService.kt` over `LocationLeases`) already multiplex leases: the page's watch, the renderer's you-dot and the reminder runtime each hold one.
   - These are layers, not competing authorities. The native leases serve consumers that must run without the page (the reminder in the background, the renderer's dot). The page reconciles with native state on resume.
2. **Consumers lease and read; they never watch.** A consumer states its purpose, accuracy, age limit, update frequency and foreground/background need, and reads `state`. Two consumers with different needs get one watch at the stricter need, and one leaving relaxes it (the multi-consumer tests from the location adapters are the regression suite):
   - **Frequency.** The watch runs at the shortest `intervalMs` among live leases. Each consumer is throttled to its own interval, as the native lease book already does (`LocationLeases.kt`: a fix is due at 80% of the client's interval).
   - **Foreground and background.** A `foreground` lease is suspended, not released, while the app is hidden, and resumes on visibility. A `background` lease keeps delivering while hidden. Only a native lease can do that, because the page does not run in the background. So in the page, `runs: 'background'` is a request the native layer serves (iOS `allowsBackgroundLocationUpdates`, the Android foreground service). It is allowed only for a running journey's get-off reminder, which is the one purpose that justifies background permission. Any other purpose asking for it is a programming error, rejected in development.
   - **Permission.** A background lease needs background permission ("Always" on iOS). Asking for it is the reminder's start flow (`openSettings`), never a side effect of leasing. A background lease without that permission degrades to foreground and sets `problem`.
3. **The ride module owns no location state.** The follow view, the ride chrome and the route sheet read `location.state` through one read-only `riderFix()` (the arrival camera fit is the only read today; [ride-section-state.md](../ride-section-state.md#location-the-boundary-to-agree-with-375)). They never start, stop or fuse location.
4. **The get-off reminder keeps its native lease.** The native runtime's GPS-only lease stays the source of its fixes and works without the page. `ReminderSession` reads `location.state` only for page-side decisions, such as inferring the boarding stop (`inferredBoarding`).
5. **The 3D heading follow belongs to the locate feature** (`features/location`), which leases `{ purpose: 'heading-follow', heading: true }`. It is not ride code.
6. **Inferred positions and camera targets never enter `LocationState`.** The rider estimate lives in `JourneyState.position`; camera targets live in the camera director.
7. **Future evidence is additive.** Motion and BLE boarding-side evidence (#53) arrive as optional extra read-only stores from `services/location`. They need no new mandatory permissions, and their consumers are the estimator and the #53 detector, not features.
8. **Order of work.** Migration step 1.4 (the location store over the tracker, with `userFix`/`youFix`/`userHeading`/`courseAt` as getters) lands **before** the ride extraction (steps 2.3–2.4). That is the ride precondition.

Step 1.4 landed this as `ports/location.ts` and `services/location.ts` (`PageLocationService` over `LocationTracker`). Its additive deviations (`prompt` and `fallbackMaxAgeMs` on `request`, a `lease` that only records the need, a `start()` for the composition root, `permission` without `prompt`) are listed in [migration-plan.md](migration-plan.md) step 1.4; throttling, suspension and the stop on the last release come when the first consumer leases.

What this leaves for the location owner's follow-up, not for the refactor: the fusion algorithm, the sensor integrations and field validation.

Each consumer reads the stream as follows:

| Consumer | Lease | Frequency | Runs | Reads |
| --- | --- | --- | --- | --- |
| you-dot and cone | `you-dot`, fine | about 1 s | foreground | `features/location` → `MapIntent.location` (native draws from its own lease and gets only the journey mode, as today) |
| launch centring, ◎ cycle, nearby | `locate`, `nearby` | one-shot, then a few seconds | foreground | `features/location` |
| 3D heading follow | `heading-follow` with heading | about 1 s, heading continuous | foreground | `features/location` |
| zero-state ranking | none (reads only) | – | – | `features/home` subscribes; ranking origin rules unchanged |
| keypad nearby, walk minutes | none (reads once) | – | – | `features/search` reads `state.fix` once when search opens (context frozen, as today) |
| arrival camera | none (reads once) | – | – | `features/route` via `riderFix()` |
| journey | `journey`, fine, while a journey is active | about 1 s | foreground | the runtime, as `deviceFix` evidence for the estimator |
| get-off reminder | native GPS-only lease, held by the reminder runtime | the runtime's own cadence | **background** | the native matcher; the page only reconciles its status |

The frequencies are the targets each consumer asks for, not tuned values; the implementation keeps today's cadences until measured otherwise.

The fake (`sim/fake-location.ts`, exported from today's test-local fake in `tests/location-tracker.test.ts`) and `SimRider` (below) implement `LocationProvider`.

## Simulation: Start → alert, headless

With the pieces above, one vitest scenario can run a whole Active Journey at any speed:

1. Use a `VirtualClock` (the clock and the scheduler).
2. Feed `FleetService` from `ReplayFeeds` over `tests/fixtures/busdata/replay-a2-R810.json.gz`, or from a synthetic plan built with `core/synthetic-fleet.ts`.
3. Let `SimRider` (a `LocationProvider`) produce the rider's path:
   - walk to the boarding stop;
   - board when the bus arrives;
   - ride along the bus trajectory with noise and dropouts;
   - get off.
4. Run the reminder through the simulated runtime with the reference matcher.
5. Assert:
   - following a bus before the start creates no journey and no boarding (D1);
   - with two eligible routes, both are candidates, one shared subscription per stop, and committing retires the other (D9);
   - the phase sequence `planned → onboard → approaching → arrived`;
   - the alert fires after the preceding stop, and only once;
   - when bus GPS goes stale, the estimate keeps a corroborated value or drops its confidence; it never invents one (D2);
   - an embedded arrival board and a second projection attach and detach without changing the journey.

The same scenario runs in the browser with `?replay=…` for visual review ([testing-and-simulation.md](testing-and-simulation.md)). The reminder part already runs both ways today: `tests/ride-reminder-sim.test.ts` and the `ride-reminder-sequence` flow share one scenario.

Step 5.4 landed the scenario as `tests/kernel-journey.test.ts` on `sim/journey-scenario.ts`'s session, and in the browser as `?replay=journey&ridesim` (the `journey-replay` flow): the boarding stop, two candidate routes, the commitment, the bell, `planned → onboard → approaching → arrived` with one alert, and an embedded arrival board with a second projection. In place of `SimRider` and `FleetService`, the session's device track rides the simulated reminder and the ETAs come from the session; following a bus, stale bus GPS and a shared subscription per stop are not in it yet ([migration-plan.md](migration-plan.md) step 5.4).

## What moves out of `main.ts`

- **The ride section (3525–4304).** Moved by step 2.4b into `features/follow` (`FollowController`, `RideSearchPanel`), bodies unchanged; what follows is the target beyond that move. `RideState` flags → `FollowViewState` in `features/follow`. `startRide`, `stopRide`, `pauseRide`, `resumeRide`, `returnToRideBus` and `rideGestureEnd` → follow-view actions, not journey events (D1). `rideStep` and `nativeRideStep` → `stepFollowView` on the follow feature's scheduler. `drawRideAhead`, `rideAheadSource` and `syncRideLine` → `MapIntent.journey` (no more MapLibre layers in `main.ts`). The banner, FAB and ride search panel stay with `features/follow` (D1; they moved there in 2.4b).
- **Reminder wiring** (L6655–6676, `presentRideRoute`, `mapReminderDestination`) → a runtime subscription.
- **The ~20 touchpoints** in boot gestures, `layout`, `syncCurrentFrame`, `goBack`, `selectPlace`, `clearRouteMapChrome`, search, the arrival camera and route open/switch collapse into follow-view actions (suspend on leaving the route screen) plus read-only getters. None of them reaches the journey.
- **Location** (L6093–6283) and the `userFix()` getter (once the `userFix`/`youFix` globals) → `features/location` over `LocationService`.

## Constraints

- Leave the native runtime, the C matcher and wire v1 alone. The simulated runtime must not become a second source of truth in production; it is in dev builds only.
- Keep the "send location only on a change of kind".
- The `smart-follow`, `low-power-ride` and `ride-off-route` flows read `__tpbus.ride()` internals. Port them to `diagnostics.follow()` (and `diagnostics.journey()` where they read reminder state) in the same PR that moves the state.
- Update `smart-follow-design.md`, `ride-reminder-design.md`, `low-power-ride-design.md`, `app/README.md` and `DESIGN.md` in the commits that change described behaviour (the first steps change none).
