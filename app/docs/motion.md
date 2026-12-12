# Motion

Living: the app's motion system. Every transition and animation uses these tokens; a new one picks from them rather than adding a
duration or curve of its own.

## Principles

1. **The ETA comes first.** Content is in place and tappable from the first frame. Motion moves containers; it never waits to show data,
   and new data never animates in place.
2. **What you touched stays put.** The search box never moves when search opens or closes; the panel forms around it.
3. **Surfaces come from the edge they live on and leave the way they came.** An exit is the enter reversed, one duration step shorter.
4. **One spring family.** Arrivals use a light spring (1.5% overshoot); settling and leaving are critically damped (no overshoot). The map
   camera uses the same critically damped curve, so a sheet and the map moved with it arrive together.
5. **Interruptible.** A touch grabs a moving sheet and the search panel reverses in place if the box is tapped mid-exit. An overlay
   (menu, page, toast, card) shown again while it leaves stays, and plays its entrance again rather than reversing.

## Tokens

CSS (`src/style.css` `:root`) and script (`src/ui/motion.ts`, `src/core/spring.ts`) carry the same values.

| Token | Value | Use |
|---|---|---|
| `--dur-xs` | 120 ms | State changes, crossfades, the reduced-motion fade, tiny exits |
| `--dur-s` | 180 ms | Small exits (menu, toast, card, results), opacity legs |
| `--dur-m` | 260 ms | Standard exits, small enters (menu, toast, card) |
| `--dur-l` | 360 ms | Standard enters (search keys, results, pages, zero-state sheet) |
| `--ease-spring` | spring ζ 0.8, response 0.28 s, as `linear()`; fallback `cubic-bezier(0.42, 0.8, 0.02, 1)` | Arrivals |
| `--ease-settle` | critically damped, as `linear()`; fallback `cubic-bezier(0.25, 0.26, 0.12, 1)` | Settles, exits, opacity, the camera |
| `--m` | 1 (0 under reduced motion) | Multiplies every travel distance |
| `--fade` | 0 (1 under reduced motion) | Pages fade instead of sliding |

Opacity always uses `--ease-settle`: an overshooting opacity clips at 1 and reads as a pop.

**Sheets** (stop, route, plan, zero-state) settle on a critically damped spring in closed form (`core/spring`): `SHEET_SPRING` (response
0.32 s, about 380 ms from rest) for every detent change and a stop opening, `EXIT_SPRING` (0.22 s, about 260 ms) for a stop closing and the
zero-state sheet put away. The finger's release speed carries over (capped at 4000 px/s); at full or the lowest detent it stops instead of
passing it. A spring takes as long over a short way as a long one, so nothing scales durations by distance.

**Camera** (`CAMERA_MS`): nudge 260 ms (north up, a stop anchor moving), standard 400 ms (route fit, ◎, reveal, ride legs), far 800 ms
(launch centring, a ride's first flight). A move paired with a sheet settle takes the spring's own length. GL JS eases on `settleEase`;
iOS native uses `CAMediaTimingFunction(controlPoints: 0.25, 0.26, 0.12, 1)`. The heading follow stays linear and chained. Android's
native map still uses MapLibre's default ease (a custom interpolator needs a `ValueAnimator` driving `moveCamera`; not done yet).

## Choreography

| Surface | Enter | Exit |
|---|---|---|
| Search panel (phone) | Ground fades in under the box `--dur-m`; keys spring up `--dur-l`; results drop 10 px out of the box at +40 ms | Results (a copy of the last list) and keys leave first, `--dur-s`/`--dur-m`; the ground fades `--dur-s` at +40 ms (`body.search-leaving`). The keys go straight off, never via their bar |
| Zero-state sheet | Rises 24 px `--dur-l` spring at +60 ms as a stop sinks | Sinks 24 px and fades `--dur-s` as a stop or search opens over it |
| Stop sheet | Rises on `SHEET_SPRING` (one compositor slide on open) | Sinks on `EXIT_SPRING`; its fade (`--dur-s`) follows at +60 ms |
| ⋯ menu | Grows from ⋯ (scale 0.94 → 1) `--dur-m` spring | Shrinks to 0.97 and fades `--dur-s` |
| Settings, About, Developer options | Push in from the trailing edge `--dur-l` spring; backdrop fades | Slide back out `--dur-m`; backdrop fades |
| Toasts, map card, pin card | Rise 16 px `--dur-m` spring | Sink 8 px and fade `--dur-s` |
| Dropped pin | Drops 12 px on the spring | Shrinks into its tip `--dur-xs` |
| Busy (refresh, locating) | One 2 s pulse | Under reduced motion: held dim, no pulse |

A leave is the class `is-leaving` for the element's `--leave-ms` (`ui/motion` `playLeave`; `animateDialog` for the pages, whose `close()`
plays it first and stays `open` meanwhile), then the element is hidden.

## Reduced motion

Read live, when each motion starts (`ui/motion` `reduced()`); the map renderers hear of a change through their profile. Under it the
tokens turn slides into short fades (`--m` 0, `--fade` 1, every duration 120 ms, no overshoot), sheets and the camera jump, and loops
stop where they are declared. There is no blanket `transition: none` rule: it also removed those fades and missed animations.
