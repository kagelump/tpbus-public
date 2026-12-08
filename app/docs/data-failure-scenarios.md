# Data update and failure scenarios

**Living doc.** What the app does when an ETA or static-data update fails, stalls, is malformed, is old, or races with navigation; how it recovers; and what the screen says. Change this doc in the same commit as any change to freshness, backoff, polling or failure wording. Reference for #15 (freshness/status codes against real service) and #18 (provider load, timeout and backoff values, `Retry-After`). Origin: issue #35 (follow-up to #7 / PR #25).

Honesty rule ([AGENTS.md](../../AGENTS.md), [north star](../../docs/product-north-star.md) section 2): a failure, a partial failure or a stuck feed must never make old data look fresh. Kept rows always age on their **own source clock** and turn into 資料過舊 after 300 s; a missing clock reads 時間未知; failures are named on screen.

## How it fits together

- `DataClient` (main thread, `src/data/client.ts`) → one data Worker (`src/data/worker.ts`). An `arrivals()` call rejects after `ARRIVALS_TIMEOUT_MS` (60 s) if the worker never answers; `onerror` rejects every pending call. A call left unanswered restarts the worker (`StaticCatalog.restart`, `src/services/static-catalog.ts`): every call still waiting is rejected at once, a fresh worker loads its index again (cache → seed → live) and the calls made meanwhile wait for it. Restarts are at least 60 s apart and at most three per session.
- ETA: `TaipeiProvider` has one `EtaGate` per city (`src/data/eta-gate.ts`): one shared in-flight download, 12 s reuse, shared backoff `10 s·2^n` capped at 5 min (or a longer `retryAfterMs` hint). `combineEta` (`src/data/eta-sources.ts`) runs both and gives New Taipei 750 ms grace once Taipei has a result.
- Transport `fetchJsonGzTimed` (`src/data/gunzip.ts`): 20 s timeout covering the body, non-2xx → `Error('HTTP n')`, gzip sniff → `DecompressionStream`, else UTF-8, then `JSON.parse`. A caller signal is combined with the timeout by `anySignal` (native `AbortSignal.any` or a fallback for iOS 16.4–17.3).
- Payload acceptance: Taipei through `TaipeiEtaGuard` (`src/data/taipei-eta.ts`), New Taipei through `NtpcEtaSnapshots.ingest` (`src/data/ntpc-eta.ts`). What each does with a missing or future source clock is one table, `FEED_CLOCK_POLICY` in `src/core/eta-clock.ts`, over the same rule display freshness uses (`judgeFeedClock`); the prediction history both feed is `src/core/eta-history.ts`.
- `Poller` (`src/data/poller.ts`): never overlaps; a generation counter drops results of stopped lifecycles; own backoff `max(min(300 s, 10 s·2^n), hint)`; pauses while hidden; `refresh()` never bypasses a backoff; `retryNow()` (reconnect only) clears its own deadline but keeps the failure count.
- Presentation: `presentLocation` (`src/core/present.ts`) and `refreshStatusText` (`src/core/refresh.ts`) for the stop; `src/ui/route-detail.ts` for the route sheet.

## Request-count rules

- One download per city per attempt, shared by every screen (gate coalescing). Navigation and refresh taps never add downloads: inside the 12 s reuse window they get the last download; during a backoff they get the gate's `BackoffError` without touching the network.
- After failures the next download is at 20 s, 40 s, 80 s, 160 s, 300 s, 300 s… (or later if a hint says so). Proven by "five minutes of a dead feed produces a handful of requests" (`tests/eta-gate.test.ts`).
- Exception: the `online` event clears both gates' backoff deadlines (`DataClient.connectionRestored`) and asks the stop and route pollers to `retryNow()`, so reconnecting makes **one** request per applicable city at once. Failure counts are kept, so a feed that is still down backs off longer, not from scratch.
- A city that failed at a stop both cities serve costs nothing extra while its backoff runs (`tests/eta-sources.test.ts`, `tests/taipei-eta.test.ts`).

## Scenario matrix

Test column: **V** vitest (file), **E** browser flow `e2e/data-failures.mjs` (step), **D** physical device (see the device QA record; not run yet). The fixture (`?fixture`) has one feed with always-now clocks, so city-level and source-clock rows are vitest-only.

### Transport and payload (ETA feed)

| Scenario | Behaviour | Test |
| --- | --- | --- |
| Offline at first stop open (no prior data) | fetch fails → gate backoff 20 s; stop says "無法取得到站資料，將自動重試" and "更新失敗，約 N 秒後自動重試"; route sheet "離線中" (route poller paused). No rows, no fabricated times | V `poller`, `eta-gate`; E step 6 (route) |
| Offline with prior data | rows kept; age counts from the source clock; after 300 s 資料過舊 on the 10 s display tick, without a poll; banner "更新失敗，顯示 N 秒前取得的資料" | V `present`, `display-refresh`; E step 2 |
| Reconnect (`online`) | one immediate request per applicable city (stop and route pollers), gate and poller backoff deadlines cleared, failure counts kept | V `eta-gate` (reconnect), `poller` (`retryNow`), `client`; E steps 4, 6 |
| DNS failure, connection refused, TLS error | `TypeError` → failure path, as offline | V `gunzip` |
| Timeout before headers | 20 s transport timeout → failure | V `gunzip` |
| Stalled body (headers, then nothing) | the same timeout aborts the body read; no hang | V `gunzip` |
| HTTP 429 / 5xx | `Error('HTTP n')` without a hint → exponential backoff. A `retryAfterMs` hint already on an error is honoured; `Retry-After` header parsing is #18 (the blob does not expose it through CORS; only the proxy could) | V `gunzip`, `eta-gate` |
| 200 with HTML (captive portal) | not gzip → `JSON.parse` throws → failure. `navigator.onLine` stays true, so only the error path reports it | V `gunzip`; D step 8 |
| Corrupt or truncated gzip | `DecompressionStream` throws → failure | V `gunzip` |
| Malformed JSON | `JSON.parse` throws → failure | V `gunzip` |
| Valid JSON, wrong shape (`{}`, no `BusInfo`, empty `BusInfo`, no usable row), Taipei | rejected as a failure: last rows kept with the error, never "已更新" over 無資料 rows | V `taipei-eta` |
| Same, New Taipei | `ingest` returns null → failure | V `ntpc-eta` |
| Missing source clock, rows present | Taipei: accepted; rows 時間未知; notice "來源未提供更新時間，暫不顯示到站時間" (no device-clock advice). New Taipei: rejected as a failure | V `present`, `taipei-eta`, `i18n` |
| Unchanged source clock | "來源時間未更新"; retry in 15–20 s | V `poller`, `present` |
| Stale source clock (feed stuck while polls succeed) | rows 資料過舊, notice "資料已過舊，暫不顯示到站時間" | V `present` |
| Future source clock (> 30 s ahead of the device) | Taipei: accepted, 時間未知 + "無法確認資料時間…（請檢查裝置時間）". New Taipei: rejected as a failure. Asymmetry left for #15 (follow-up U4) | V `present` |
| Clock regression (an older copy served) | Taipei: the newer feed is kept and the poll reads as unchanged, no error. A Taipei clock more than 30 s ahead of receipt is shown as is (時間未知) but never remembered or compared against, so one bad future stamp cannot hide the real feeds after it. New Taipei: rejected as a failure | V `taipei-eta`, `ntpc-eta` |
| Device clock ahead of real time | reads 資料過舊 (there is no trusted time source; follow-up U3) | record only |
| One city fails at a stop both cities serve | the failed city falls back to its last good download (its own receipt time and older source clock, so its rows age honestly) or, with none, reads unavailable. Notice names the city: "臺北市/新北市到站資料更新失敗，顯示較早的資料" or "…到站資料暫時無法取得". Refresh line "部分來源更新失敗", never "已更新". No device-clock advice for it | V `eta-sources`, `taipei-eta`, `present`, `source-refresh` |
| Recently departed (#39) during a one-city failure | The failed city's rows never create or retract a 剛離站 entry: a kept download repeats its clock (no new evidence) and a missing one has no clock; an active entry keeps its own expiry. The combined result's `fetchedAt` is the older receipt time, so while the failed city holds an old download the healthy city's new clock reads as ahead of receipt and its departures are suppressed (never invented) until both update; with no download at all for the failed city the healthy city behaves as normal. A per-city receipt time would lift the suppression (not done) | V `departures` |
| Both cities fail at a mixed stop | poll fails → failure path | V `eta-sources` |
| New Taipei slow (past the 750 ms grace) | `sourcePending`; rows from the last snapshot or "到站時間未確認"; asks again in ~2 s | V `eta-sources`, `poller` |

Route sheets request one route, so one city: a partial failure cannot happen there.

| Route sheet scenario | Behaviour | Test |
| --- | --- | --- |
| Route poll fails with prior rows | rows kept and aging from their source clocks; note "更新失敗，顯示 N 秒前取得的資料 · 約 N 秒後自動重試 · 重試" (fetch age, not source age), counting down on the 10 s display tick; without rows "無法更新到站時間 · 約 N 秒後自動重試" | V `route-detail`, `source-refresh`; E step 6, `route-fallbacks` (first fetch fails, no rows) |
| 重試 tapped during the backoff | no request; the note keeps the countdown and drops the button | V `route-detail`; E step 6, `route-fallbacks` |
| Only the loop request fails (loop after the last stop) | the previous loop rows are kept with their own clocks and fetch time (so they go 資料過舊 on their own) and the sheet says "繞行段到站時間更新失敗，顯示 N 秒前取得的資料"; with none, "繞行段到站時間暫時無法取得". Never silently dropped | V `route-loop` |

### Lifecycle, navigation and concurrency

| Scenario | Behaviour | Test |
| --- | --- | --- |
| Manual refresh while idle / in flight / in backoff / hidden | started / busy (loading) / "更新暫停，約 N 秒後自動重試" / inactive. Never bypasses a backoff (only `online` does) | V `poller`; E step 3 |
| Rapid stop A → B → C with a slow response | one shared download; stopped pollers' results dropped (generation and place id); only C's rows shown | V `eta-gate`; E step 5 |
| A → B → A | a new lifecycle for A; the old one is dropped | V `eta-gate` (A → B → A) |
| Route direction switch or index refresh | a new poller per (index, route, direction); an old-direction reply never repaints | E `direction-switch`, `route-arrivals` |
| Background → resume inside the reuse window | no requests while hidden; one (or reuse) on return | V `poller` |
| Background 10 min → resume | old rows render with the current time → 資料過舊 until the new reply; one request | V `present` (resume), `poller`; D steps 2–3 |
| A request frozen by iOS suspension | the 20 s transport timeout ends it after resume; the poller must not stay "loading" more than ~25 s | D step 4 only |
| Sheet peeked | poller paused, data kept | V `poller` |
| Worker reply lost / worker dead | `arrivals()` rejects after 60 s → error with retry countdown; rows kept. The worker is restarted: the other waiting calls fail at once (their pollers retry on their backoff), and the next calls go to the fresh worker once it has loaded its index. The screen keeps its stop data; a reloaded index built at another time is adopted like a refresh | V `client`, `static-catalog`; E step 7 |
| Worker script error (`onerror`) | pending calls rejected (a worker can throw and live on, so this alone does not restart it); a dead worker's next call times out and restarts it as above. After three restarts in a session later calls time out instead of hanging | V `client`, `static-catalog` |

### Static data

| Scenario | Behaviour | Test |
| --- | --- | --- |
| IndexedDB unavailable (private mode) | reads return nothing, writes are swallowed → the bundled seed every launch | V `cache` (fake-indexeddb) |
| Stored index unreadable (corrupt, unsupported version) | the previous pack (the index the last refresh replaced) loads, else the bundled seed (step 4.4a) | V `data-core` (packs), `static-packs` |
| Published pack check (once a host serves packs) | at most one per 24 h; offline or a timeout does not use the window and is retried after an hour; a pack whose hash, region, ids or counts are wrong is rejected and the index kept; failures show as a refresh problem (#453) | V `static-packs`, `data-core` (packs) |
| Seed missing at `.gz` (Android asset merger) | retried without `.gz` | V `worker` |
| Static refresh fails (offline, 5xx, 120 s timeout) | `refresh-failed`; retried at 1 min doubling to 1 h; index kept | V `cache`, `worker` |
| Static refresh on iOS 16.4–17.3 | works: `anySignal` fallback when `AbortSignal.any` is missing (it used to throw on every refresh) | V `gunzip`; D step 1 |
| Refresh too small / count shift > 20 % / too many dropped visits | rejected; retried in 6 h (persisted across launches); index kept | V `cache`, `ntpc`, `worker` |
| Refresh missing New Taipei because the proxy failed | a failed attempt (1 min doubling), not a 6 h rejection; index kept | V `cache`, `worker` |
| Old cache (before the bilingual parser or New Taipei) | served at once (`cache-migrated` for an old generation; a marked cache with no English or no New Taipei is `cache`), Chinese names kept and no English invented; refreshed at once, a failed refresh retried on the backoff; the refreshed bilingual two-city index is persisted and serves an offline relaunch | V `worker`, `i18n`; E `cache-upgrade` |
| Refreshed index arrives with a stop open | held until the stop closes | existing code |
| Cold start with no seed and no network | verified (#262): the worker's `init()` rejects (no cache, seed fetch fails, live feeds fail). A full-screen panel says 無法載入站牌資料，請連線後重試 / Couldn't load stop data; connect and try again, above the splash, with 重試 / Retry that runs `init()` again (cache → seed → live); going `online` retries too. A failed retry shows it again; a good one removes it and the launch carries on | V `startup-error`, `worker` (init again after a failure); E `cold-start-no-data` |
| Live bus GPS feeds (map) | out of scope here (#240 / north star 90 s rule) | none |

### Bus stop events (A2, route view)

`GetBusEvent` from the route's city (`src/data/busfeeds/events.ts`, log and verdict in `src/core/stop-events.ts`), polled every 15 s only in the route view while a bus is within 3 stops or 1.5 km of the selected stop. It can only drop a bus that reported leaving the stop from the next-bus highlight, or hold the pick while the ETA still predates that departure; it never adds or moves a bus and never changes an ETA label. Every failure below therefore ends in exactly the GPS + ETA behaviour without the feed, with nothing on screen.

| Scenario | Behaviour | Test |
| --- | --- | --- |
| Fetch fails (offline, non-2xx, 20 s timeout, bad gzip/JSON) | `BusFeedPoller` backoff 15 s·2^n ≤ 120 s; the log ages out, so the pick is GPS + ETA | V `poller` |
| Snapshot clock unchanged, older than the last accepted (stale CDN copy) or missing | snapshot ignored; a missing clock is never aged by the device | V `stop-events` |
| City's feed clock not moved for > 90 s | no opinion for the whole city | V `stop-events` |
| Event stamped > 30 s after the snapshot clock / after the source clock | row dropped (`future`) / no opinion | V `bus-events`, `stop-events` |
| Event older than 300 s | no opinion; evicted on the next snapshot | V `stop-events` |
| Unknown stop id, stop id listed twice in the index, unmapped or mismatched branch, direction mismatch, `GoBack` not 0/1 | row dropped by reason (counted) | V `bus-events` |
| `BusStatus` ≥ 90 (off route, not in service) or a bad row | row dropped (`status`, `badRow`); ending duty (`DutyStatus` 2) is kept | V `bus-events` |
| One `BusID` twice in a snapshot | all its rows dropped (`duplicateVehicle`) | V `bus-events` |
| Older event than the stored one (out of order) | ignored | V `stop-events` |
| Two events of one bus at the same time that disagree | the bus's event is dropped until a strictly newer one arrives | V `stop-events` |
| A bus missing from a snapshot | keeps its event until it is 300 s old (absence is not evidence) | V `stop-events` |
| A GPS report > 20 s newer than the event puts the bus > 30 m before the stop | GPS wins (no opinion) | V `stop-events`, `predictor` |
| GPS stale while the events are fresh | the bus leaves the route's buses once silent past its hide limit (90–150 s, renderer contract §7); events cannot keep or add it | V `predictor` |
| No GPS heard from the city yet (no source clock) | no opinion | code (`main.ts currentNextBus`) |
| Static index refreshed | log dropped (occurrences are index-relative); a snapshot parsed against the old index is discarded | code (`main.ts`) |
| Leaving the route view, buses off, riding, city change | poller stopped at once; the near gate stops it 60 s after no bus is near | V `bus-events` |
| App hidden / resumed | poller paused; on resume one poll at once, old events ignored by age | V `poller` |

## Device QA checklist

Cannot be run in CI or a sandbox. Device: a physical iPhone on the oldest supported iOS available (ideally 16.4–17.3) and a current iOS; one Android phone. Build: the store/TestFlight build, plus a `VITE_DEBUG=1` build for the Debug tab log (⋯ → Experiments → Debug). Record device, OS, build, date, steps, screenshots or screen recording, Debug-tab log excerpt, outcome and defects in the table below.

1. Static refresh on iOS < 17.4: fresh install, open with network, wait for "refresh done (index posted)" in the Debug log; there must be no `refresh-failed … AbortSignal.any`.
2. Background/resume short: open a stop, background 30 s, return; one request, rows never shown as fresher than their clock.
3. Background/resume long: background 10 min (once with the screen locked); on return rows read 資料過舊 at once, then fresh rows within ~5 s; no stuck "正在更新…".
4. Background mid-request: tap refresh, background at once, return after 60 s; the poller recovers within ~25 s and does not stay loading.
5. Airplane mode on with a stop open for 6 min: rows age to 資料過舊, error notice and countdown visible, no crash; airplane mode off: fresh rows within a few seconds.
6. Same with the route sheet open (離線中 → recovery).
7. Degraded network: Developer → Network Link Conditioner "Very Bad Network" and "100% Loss"; open stops and a route; timeouts surface as errors within ~20–25 s, retry countdowns, no double requests in the Debug log, recovery when the profile is removed.
8. Captive portal or Wi-Fi without internet (if available): `navigator.onLine` stays true; errors must still surface.
9. Rapid navigation: switch between three stops in < 2 s on a slow profile; the final screen shows only the last stop's rows.
10. App killed by iOS in the background (open several heavy apps), return: cold start from cache, the stop reopens and polls.
11. Android: repeat 3, 5 and 7 (WebView `visibilitychange` and `online` behaviour differ).
12. Device clock set 10 min ahead and 10 min behind: record what the stop shows (input for U3).

## Device QA record

Release-blocking: this pass has not been run (follow-up U6).

| # | Device | OS | Build | Date | Steps / evidence | Outcome |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | | | | | | Not run |
| 2 | | | | | | Not run |
| 3 | | | | | | Not run |
| 4 | | | | | | Not run |
| 5 | | | | | | Not run |
| 6 | | | | | | Not run |
| 7 | | | | | | Not run |
| 8 | | | | | | Not run |
| 9 | | | | | | Not run |
| 10 | | | | | | Not run |
| 11 | | | | | | Not run |
| 12 | | | | | | Not run |

## Open follow-ups

- **U1** ~~Restart the data worker after it dies (re-init from cache/seed, keep the screen).~~ Done in refactor step 4.4 (`services/static-catalog.ts`, `DataClient.restart`).
- **U2** ~~Cold start with no seed and no network: show an explicit error state instead of an unhandled rejection (verify first).~~ Done in #262 (`ui/startup-error.ts`).
- **U3** Device clock ahead of real time reads as 資料過舊: get a trusted time (e.g. expose `Date` from the proxy with `Access-Control-Expose-Headers`) and treat large skew as unverifiable. With #15.
- **U4** Future source clock: Taipei is accepted as 時間未知, New Taipei rejected as a failure. Decide with #15 evidence. The choice is one row of `FEED_CLOCK_POLICY` (`src/core/eta-clock.ts`), whose test pins today's asymmetry.
- **U5** ~~Route sheet: retry countdown and the age of kept rows in the error note; a failed loop request silently drops the loop rows.~~ Done in #265 (route sheet table above).
- **U6** Physical-device QA pass (checklist above). **Release-blocking.**
