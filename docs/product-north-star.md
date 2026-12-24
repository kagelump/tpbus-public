# Product North Star

Canonical product direction for **Dabala! / 搭巴啦！** (`tpbus`), established 2026-11-29. This document supersedes earlier design drafts, prototype assumptions (`prototype/app/`), and pre-north-star feature specs where they conflict. The companion typed cross-renderer architecture contract lives in [app/docs/renderer-contract.md](../app/docs/renderer-contract.md); current shipped behaviour and data contracts live in [app/DESIGN.md](../app/DESIGN.md) and [app/README.md](../app/README.md).

## North star

TPBus is a **transportation utility first**, not a 3D city visualization or simulation experience. Its scope is Taipei and New Taipei, especially a rider's recurring commute. Show relevant, accurate transportation information with minimal user effort, latency and energy consumption. Visual sophistication is justified by its informational value.

## Hero CUJs

1. **Pre-boarding glance (ETA signboard replacement):** Get the rider as quickly as possible to their correct, intended boarding stop with trustworthy ETAs.
2. **Active Journey / In-transit alert (in scope):** End-to-end `Start` → `Stop` journey from X to Y (*when should I get off? how many more stops? how much longer?*), unifying in-app tracking (Smart Follow) with background get-off alerts and Live Activity.

## Product requirements

### 1. Camera and automatic framing
- **Functional, not cinematic:** Behave like a utility map (Google Maps-like), not a living-world simulation.
- **Context-aware framing:** Automatically frame relevant information when the user selects a stop, route or other context, and keep the camera stable when framing is already sufficient.
- **User control wins:** On the normal map, manual exploration overrides automatic framing indefinitely until an explicit user action changes context or recenters. Never recenter merely because of inactivity.
- **Explicit bus follow (Smart Follow):** Delete 3D chase and standardize on **Smart Follow** ([smart-follow-design.md](../app/docs/smart-follow-design.md)) — reframe only on meaningful events, with a bias toward user control. Default to **3D Smart Follow** (assuming battery/thermal stays within budget), automatically dropping to **2D** in Low Power Mode. Manual zoom adjustments are sticky across automatic reframes.
- **No GPS stop auto-facing (`userview`):** Do not auto-rotate a stop to face where the phone thinks the rider stands; urban GPS drift frequently places users on the wrong side of the street.
- **Independent camera axes:** Center, zoom, pitch and bearing are independently controllable so automatic framing does not erase unrelated user preferences.

### 2. Trust hierarchy, bus motion and data freshness
- **ETAs are load-bearing truth:** Missing or stale ETA numbers are product-breaking and must always be clearly and honestly messaged (never silently fall back to timetables or stale numbers). Every time carries its source's mark: green arcs for the Taipei and New Taipei feeds, grey arcs for a feed that can lag (Keelung eBus, for the Taipei–Keelung intercity buses), a clock for a published timetable. The intercity buses always show a time: live where the feed is fresh, else their timetable, marked as such and saying why.
- **No unnecessary visual clutter on spatial visuals:** Live bus GPS positions, traffic signals and your location are secondary visual context. They do **not** show GPS age labels, confidence bands, evidence-tier rings, pulsing indicators or faded buses (a silent bus is hidden) in the normal product experience. A minimal, conventional cue is fine where it earns its place, such as the greyed location dot when your own fix is stale. (Attribution and About/store copy still honestly state what data is official vs. inferred or estimated.)
- **Plausible bus motion:** Accuracy and physical plausibility beat cosmetic smoothness. For small prediction errors, slow or pause a bus to let the real position catch up; for large discrepancies, snap to the corrected position rather than animating a bus backward. Do not smooth misleading positions.
- **Per-city feed staleness (~90 s):** When many update cycles are missed (~90 seconds since the last good update for a city feed, `tpe` or `ntpc`), show no buses for that stale feed and show a small, unobtrusive error message **only when the failing feed affects what the user is currently viewing**. Recover automatically when valid data resumes.
- **Single silent bus (healthy feed):** Quietly hide a bus once it is silent past 1.5 × its own recent report interval, kept between 90 s and 150 s, so slow reporters stay steady instead of blinking. Never grey or fade it. During an **Active Journey** when the user is expected to be riding, never hide that bus: keep it where it was last seen, say plainly that it stopped reporting, and keep the **user's own device GPS** dot on the map.
- **Consistent policy across renderers:** Shared prediction and freshness rules produce consistent behaviour across backends.

### 3. Gestures and 3D
- **Responsiveness over fidelity:** Adaptive degradation is preferred; simpler, more aggressive degradation is acceptable to keep gestures responsive.
- **No accidental triggers:** Map and sheet gestures must work cleanly without unintentionally triggering actions the user did not intend.
- **Always allow rotation; constrain pitch:** 2-finger map rotation is always allowed; pitch stays app-controlled rather than unrestricted 3D exploration. Pan and zoom are available where useful.
- **Stop Detail 3D is under UX review:** Whether Stop Detail uses a fixed map, zoom/rotate, pan/zoom/rotate, or simply inherits the normal map view will be decided in the Stop Detail UX workshop (below). Do not hardcode bespoke stop-3D assumptions into the renderer contract.

### 4. Transitions
- **Spatial clarity without delay:** Slow transitions relative to earlier builds so context changes read clearly, without delaying arrival information or adding decorative motion.
- **No continuous sheet-to-map scrubbing or 180° spin:** Drop continuous frame-by-frame sheet-to-map scrubbing (`p ∈ [0, 1]`) and the 180° stop-entry spin as requirements (disorienting in practice and costly in dropped frames).
- **Evaluation target:** Test roughly 500–800 ms coordinated transitions with immediately available arrival information, full interruptibility and OS reduced-motion handling.

### 5. Information hierarchy and feature defaults
- **Contextual hierarchy:** Keep other buses and major orienting landmarks in view, visually subordinated to primary transit information: bus stops, stop names, relevant labels, selected/current bus and relevant routes/ETAs.
- **Live buses:** On by default.
- **Traffic signals (TSDM):** Ship the signal model, but make it **more subtle** and context-gated (e.g. appearing only in specific contexts such as route/follow mode). Use a binary display with no uncertainty UI: **shown** (all timed signals with data, including unverified/weak) vs. **not shown** (no data, or known unscheduled/contradicted).
- **Semantic contracts:** Express semantic importance rather than requiring identical pixel geometry, opacity or colours on every renderer.

### 6. Spatial realism: Release A vs. long-term direction
- **Initial release (schematic A + native 3D buses):** Simplified road/route geometry and buildings as orientation aids, paired with **simple native 3D buses** at close zoom on a **decoupled native overlay without building occlusion** (eliminating overlay-to-map lag and keeping bus ticks independent of full-map redraws). Drop 3D buses to flat schematic buses in Low Power Mode.
- **Long-term goal (functional realism B):** Accurate side of road/lane, direction, stop placement and richer traffic-signal integration where possible. Design renderer contracts to allow lane-level geometry later without paying its cost now.
- **Dropped complexity:** Detailed buildings, shadows, elevation and **building occlusion** (`BuildingOccluders` and native building-outline queries) are not release requirements and should be removed.

### 7. Power and responsiveness
- **Aggressively adaptive rendering by default:** High responsiveness during interaction, lower cadence during passive observation, render on demand when static, and no unnecessary rendering in background.
- **Low Power Mode:** Activates automatically when the OS reports battery saver mode or when enabled manually in app settings; lowers geometry (2D Smart Follow, flat buses), frame cadence and nonessential detail while preserving transit utility and responsive interactions.
- **Decoupled cadences and zero overlay lag:** Keep basemap, vehicle, camera and overlay update cadences independent (avoid full-map repaints to animate a bus), targeting **zero overlay-to-map lag** during pan/zoom.
- **Static data lives in the renderer (North Star, 2026-11-30):** the map renderer holds more and more of the static transit data itself (stops and route lines so far, possibly more stop-side geometry and traffic-signal sites later), shipped with the app. What crosses to it on a tap scales with what changed, not with the city. Rules and status: [renderer contract §18](../app/docs/renderer-contract.md#18-north-star-the-renderer-owns-static-transit-data-2026-11-30).
- **Hardware floor:** iPhone 11 Pro for iOS. Specific FPS, CPU, thermal, memory and power budgets are engineering targets to validate against physical devices.

### 8. Loading, offline and recovery
- **Offline-first warm basemap; progressive live data:** Taipei/New Taipei commutes are a bounded, repeat-use workload. Persist tiles in an LRU cache alongside bundled/persisted map assets (styles, fonts, sprites) and cached static stop/route geometry so familiar cached areas open immediately even with poor reception.
- **Cold offline is an error state:** First launch with an empty cache and no network is treated as an error state and is not explicitly supported; no promise of full uncached offline regional coverage.
- **Resilient recovery:** Never block usable content while waiting for live data; recover automatically from connectivity and renderer failures.

### 9. Platforms, cutover, i18n and accessibility
- **Functional and experiential parity, not pixel-perfect parity** across mobile backends.
- **Platform priority:** **Native mobile is primary** — **Native iOS first**, then **Native Android next** against the same typed renderer contract (sequencing is a staffing/prioritization choice). **Web is 2nd-class** ("happens to work" and convenient for dev/testing/prototyping, not a consumer parity driver).
- **Hard cutover:** Plan around a store release / `minNativeVersion` cutover rather than carrying backward-compatibility shims for older native binaries.
- **i18n and accessibility:** Full bilingual i18n (Traditional Chinese and English) is required. Full accessibility mode is deferred for now, though architecture should stay clean for adding full a11y support later.

## Open UX workshops

These product flows are being workshopped separately and should not be frozen as rigid special cases in the renderer contract:

1. **Zero-state launch and boarding-side disambiguation:** Replace "auto-open nearest favorite" and GPS `userview` auto-facing with a **zero-state bottom sheet of top stop candidates** (nearby stops, starred prioritized) plus clear cues so riders pick their intended boarding side without relying on precise urban GPS. v0.1 is shipped (carousel at peek, nearby list at mid, 附近 | 收藏 | 最近 at full; search stays in the top bar).
2. **Stop Detail map presentation:** Compare fixed map, zoom/rotate only, pan/zoom/rotate, and inheriting the normal map view with clean framing (no special-cased 3D stop view).
3. **End-to-end Active Journey (`Start` → `Stop`) CUJ:** Unify stop/route selection, Smart Follow, rider-GPS fallback, get-off alerts and Live Activity ([ride-reminder-design.md](../app/docs/ride-reminder-design.md)) into one cohesive journey flow. **Designed 2026-12-24** as one trip from search to getting off; its first build has a started trip set the get-off alert for its bus rides by itself ([ride-reminder-design.md](../app/docs/ride-reminder-design.md)). Alerts on the MRT, for a later bus set from a locked phone, and a reminder when it is time to leave need a store version and stay open.

## Superseded directions and complexity slated for removal

This North Star replaces earlier product assumptions from the 2026-11-15 design draft, `prototype/app/`, and early feature prototypes. The following complexity is slated for removal rather than preservation:

- **3D chase camera** ([bus-follow-view-design.md](../app/docs/bus-follow-view-design.md)) — replaced by Smart Follow.
- **Building occlusion (`BuildingOccluders`)** and native building-outline bridge queries.
- **Continuous `p ∈ [0, 1]` sheet-to-map finger scrubbing** and the 180° stop-entry spin.
- **GPS-based stop auto-facing (`userview`)**.
- **Spatial clutter** on buses and traffic signals (faded stale buses, GPS-age captions, signal evidence-tier rings, pulsing edge animations, `~N` countdown clutter).
- **Multi-version native bridge compatibility shims** (replaced by hard `minNativeVersion` cutover).
