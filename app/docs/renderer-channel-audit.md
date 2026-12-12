# Renderer channel audit

Living. What each channel of the renderer bridge (`TPBusRenderer`, [contract](renderer-contract.md)) carries, how big it gets, how often it is sent and what makes it send again. Its numbers are enforced per interaction by [`tests/renderer-budget.test.ts`](../tests/renderer-budget.test.ts) (kagelump/tpbus#271, #275); `npm run perf:bridge` prints them. Update this page with the budget table when a channel changes.

**Who uses the bridge.** iOS draws with the native renderer (`NativeIOSRenderer`), which reports `stopCatalog` and `routeShapes`, so it holds the city's stops and road shapes itself. Android's default map is GL JS (`GlJsRenderer`, step 3.6d): no bridge, no serialisation, the same host and channel builders, and its own stop layer built from the app's place list (it also reports `stopCatalog`). The native Android renderer reports the same capabilities. The inline catalog (every side on every context send) is only for a native build without `stopCatalog`; no shipping build is one.

**How it was measured.** Two cities, each driven through `RendererMapHost` → `ScenePresenter` → `NativeRendererClient` by [`tests/support/renderer-scale.ts`](../tests/support/renderer-scale.ts), with `BridgeMeter` counting the UTF-8 bytes of the real transport messages:

- *synthetic 12k* ([`production-city.ts`](../tests/fixtures/scale/production-city.ts)): 12,000 boarding sides in Taipei and New Taipei, calibrated to the full catalog; routes of 12-70 stops.
- *bundled Taipei* ([`bundled-city.ts`](../tests/fixtures/scale/bundled-city.ts)): the bundled `seed-static.json.gz` and `geo/route-shapes.json` as shipped (5,377 sides in 3,035 places, 821 route directions of up to 92 stops, their real road shapes). Read, never rebuilt.

Not measured here: native decode and apply, source writes inside the renderer, input-to-present and frame gaps. Those need a device (`NATIVE WINDOW`, `MAPDRAW`, [perf README](../scripts/perf/README.md)); no device timing is claimed.

## Channels

Sizes are UTF-8 bytes on the wire, synthetic / bundled where they differ. "Steady state" is after launch and before a recovery.

| Channel | What it holds | Cardinality (typical / worst) | Bytes (typical / worst) | Sent when | Invalidation (what makes it change) |
| --- | --- | --- | --- | --- | --- |
| `context.stops`, `context.routeStops` | The open place's sides; else the zero-state sheet's starred sides and card in view. `routeStops` (its own part since protocol 2): the open route's stop occurrences | 2 sides / 7 sides; 12 marked sides; route 30 / 131 occurrences | 0.3 KiB a place; 2.2 KiB for 12 marks; 16-18 KiB a route, 24 KiB on a 92-stop route | Stop open, switch, close; side switch; carousel swipe; route open and close; when they change (protocol 2; before it, every context send) | The selection (`sides`, `marks`, `route`, `routeFocusVisible`), and the language for the open sides' names. Never the city: with `stopCatalog`, no neutral side crosses (gated: `catalog sides` = 0 in every row) |
| `context.routes` | The open route's lines, by reference to the renderer's road shape | 1 route, 1-3 lines | 10-16 KiB (the stop ids the reference slices by) | Route open and close | The route and its selected occurrence |
| `context.highlights` | The open place's lanes, islands and crossings; the card in view's lanes; the ride-ahead line; the next-bus line | 2-4 lanes, 2 islands, 2 crossings; 1 ride line | 2.4 KiB a place; 0.9 KiB a card; 0.3 KiB a ride step | With the selection; each ride-ahead step (~every 6-9 s) | Per part: lanes on `sides`/`lanes`/`laneFocus`, islands, crossings, ride-ahead, next-bus (`SceneChannelBuilder` memo) |
| `context.callouts` | The open place's side pills; the selected route stop's pill | 2 / 7 pills | 0.5 KiB | With the selection | `sides` labels, route occurrence, language |
| `fleet.tracks` | Bus tracks: motion knots, look, validity | uncapped: the fleet view's shown buses (120 in the drive) | about 310 B a bus: 37 KiB for 120 | At most once a second, resent every 10 s, held during sheet motion (`fleet-coordinator.ts`) | The fleet view's buses, and the selection: the selected side (`setSelected`) and the route direction (`showDirection`) filter and style the shown buses (`fleetShows`, `busLook`), so each stop open, side switch, close or direction change wakes one whole push of the shown buses (not the catalog). Replaced whole: unchanged tracks ride along |
| `fleet.paths` | Each track's path, by reference to a road shape | one per pattern in view | about 130 B a path by reference | When a track names a path the renderer does not have (`FleetPathSync`) | A new pattern in view; never resent on a tick (gated) |
| `signals` | Signal heads near you, with phase windows | up to 60 in view (`SIGNAL_MAX_IN_VIEW`); 6 in the drive | about 250 B a head | At each phase flip, 3-30 s apart (`signal-channel.ts`) | The heads in view and their phases; replaced whole |
| `location` | Your location's kind (device or journey estimate) and visibility | 1 | 0.1 KiB | Native: only when its kind or visibility changes (the renderer reads fixes from its own location service); GL: every fix | Journey mode, tracked bus, fix kind |
| `viewport` | Insets and size | 1 | 0.1 KiB | Sheet and layout changes | The sheet's detent, the window |
| `basemap` | Theme, label language, POI and route-mode state | 1 | 0.1-0.2 KiB | Language or theme switch, route mode | Language, theme, route mode. A language switch sends only this: the catalog carries both languages |
| `interaction` | Gesture policy | 1 | 0.1 KiB | Route mode, ride gestures | Route mode, ride |
| `profile` | Render profile (power, obscured) | 1 | 0.1 KiB | Low power or visibility change | Power and visibility |
| watches | Framing watches of the ridden bus | 0-1 | under 0.1 KiB | Ride start and end | The ride |
| camera | Camera commands (not a scene part) | one per command | under 0.3 KiB | Camera director moves | Not state: each is a command |

Replay and recovery: a replacement renderer gets the whole desired scene in its `initialize` payload (0.8 KiB with nothing open), then the fleet. A launch sends the initial scene (1.1 KiB): with `stopCatalog`, the city's stops never cross.

## Per-interaction budget

The ceilings live in `BUDGET` in [`renderer-budget.test.ts`](../tests/renderer-budget.test.ts); a row also names the only channels the interaction may touch, its most messages and context commits (1 per tap), and requires no catalog side and no walk of the place list after launch. Summary (KiB ceiling, measured synthetic / bundled):

| Interaction | Ceiling | Measured | Channels |
| --- | --- | --- | --- |
| Stop open (cold, warm, switch to another place) | 5 | 3.4 / 3.5 | context |
| Same stop again | 0 | 0 | none |
| Side switch | 5 | 3.4 / 3.4 | context |
| Stop close | 1 | 0.2 | context |
| Home marks, carousel swipe | 5 | 3.3 / 3.3 | context |
| Route open (typical; longest route) | 48 | 27.0 / 29.5; 29.9 / 40.5 | context, interaction, basemap |
| Route close | 5 | 0.9 / 0.9 | context, interaction, basemap |
| Ride start, ride-ahead step | 1, 1 | 0.5 / 0.5, 0.4 / 0.4 (were 18.3 / 24.9: protocol 2 sends only the changed parts) | context |
| Buses on, tick, off | 48, 40, 1 | 41.8 / 42.2, 36.7 / 36.9, 0.1 | fleet |
| Language switch | 1 | 0.2 | basemap |
| Location fix (first; again) | 1; 0 | 0.2; 0 | location |
| Signals on, tick, off | 2, 2, 1 | 1.6, 1.6, 0.1 | signals |
| Renderer recovery | 6 | 0.8 | all (initialize payload) |

## Findings

1. **No channel resends citywide data on a selection-only change** on any shipping renderer. With `stopCatalog`, every stop open, side switch, close, carousel swipe and language switch carries the selection only in its context transaction, and builds it from the place index without walking the city (`placesScanned` 0 after launch, on native and gl). The inline fallback resends every side (1.9 MiB at 12k sides) on each of those; the budget's last test proves the table fails it.
   One stream does follow the selection: the fleet coordinator wakes on a new selected side or route direction and sends one whole push of the shown buses (about 37 KiB for 120), at least 1 s after the last push and after the sheet settles. It is bounded by the buses in the fleet view, not the city, and the selection genuinely changes which buses show and how; but unchanged tracks ride along, as on every fleet push. The drive attaches no fleet view, so the stop rows' budgets cover the context transaction only (see Open measurements).
2. **Fixed by protocol 2 (2026-12-12): no unchanged part is sent.** The finding as measured before it follows. **Unchanged parts ride along with every context send** (v1 wire replaces the context whole). Per tap this is the empty route list (0 bytes of work: both native renderers skip an equal part). The one recurring cost is the ride: each ride-ahead step resends the route's stops and callouts unchanged, 17.9 KiB on the longest synthetic route and **24.4 KiB on the longest bundled Taipei route (92 stops)**, every 6-9 s. The synthetic fixture's routes (at most 70 stops) understate this; the full catalog's longest route (131 stops, not in the public bundle) extrapolates to about 35 KiB, past step 3.8's reopen line (about 30 KiB of unchanged parts every 10 s). Left as decided in 3.8 (no protocol change now); this is the measurement to reopen it with. `renderer-scale.test.ts` keeps its 24 KiB gate on the synthetic city; this budget holds the bundled city at 28 KiB.
3. **The fleet is the largest steady stream** (37 KiB a push for 120 buses, at most once a second, resent every 10 s). Its size does not depend on the selection (finding 1 covers when a selection wakes it), and paths go by reference once. Its size is the tracks' knots; any reduction is a fleet-channel change, not a selection one.
4. **Highlights rebuild with the selection, not with the city.** A side switch resends the open place's lanes, islands and crossings (2.4 KiB) to move `selected`; bounded by the place, so within budget.

## Open measurements

- Native decode, apply and source writes per interaction on a device (iOS `InteractionProbe`, Android `transitSourceWrites`), and frame gaps p50/p95/p99 (#271, #276).
- The New Taipei catalog's longest routes on the ride-ahead resend (finding 2): needs the private bundle.
- The fleet push a selection wakes (finding 1): drive `NativeFleetCoordinator` with a fleet view at scale and give that push its own budget row. A per-track fleet diff would need a protocol change (the fleet is replaced whole).
- The drive writes a carousel swipe's marks, lane focus and lanes in one task; in the app the card's lanes follow when `geo.lanesFor` resolves, so a real swipe can be two context commits of the same total size.
