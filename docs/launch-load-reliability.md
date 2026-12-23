# Launch load and feed / tile reliability

Living doc for #18: what the app downloads, how often, from whom, on what terms, what it
costs at launch scale, how reliable the providers have been, and how we notice and respond when that changes. What the **UI** does when a
feed fails (stale, missing, offline states) is the client failure-scenario matrix in
[`app/docs/data-failure-scenarios.md`](../app/docs/data-failure-scenarios.md) (#35); this doc refers to it instead of repeating it.

Measured 2026-11-30 against `main` at `aac5059b`, from one vantage point (a home connection in Taipei). Rerun the commands in
[Method](#method) and update the numbers; the model's inputs are in [`app/scripts/load-assumptions.json`](../app/scripts/load-assumptions.json).

## Summary

- **The city blob feeds are reliable from where we measure.** 0 HTTP errors in ~289k fetches over 12.5 days; ETA p99 latency ~1.4 s;
  3 empty New Taipei `GetStop` bodies and 1 timeout in total. They are rewritten every **4–6 s** with a source clock that steps every
  **5 s** (the ledger's 30 s sampling hid this).
- **New Taipei's open-data platform is not.** On 2026-11-30 its stops dataset returned **2,173 of ~33,317 rows** (directly and through our
  proxy). Installed clients refuse the refresh and keep their index; new installs use the shipped seed. The seed builder now refuses it too
  ([C1](#changes-made-in-18)), and moving off that source is follow-up F1. Side effect measured in M6: while the refresh is rejected,
  **every launch re-downloads ~1.75 MB of Taipei static files**, because the 6 h back-off after a rejection is not kept across launches.
- **The shared Cloudflare Workers Free quota (100,000 requests/day) is the first hard limit**: about **25,000 DAU** at ~4 Worker calls per
  user per day (static refresh + OTA check).
- **Per-client data is high** because every poll downloads the whole city file: ~9 MB per foreground hour at a Taipei stop, ~20 MB/h at a
  stop both cities serve, ~42 MB/h there with live buses on. At 50k DAU that is ~170 GB/day from Taipei's blob and ~50 GB/day from New
  Taipei's, on the cities' bill.
- **OpenFreeMap is free and unlimited but has no SLA** and may stop without notice; a cold session downloads several MB of tiles.
- Client timeouts, backoff and stale handling are in place and verified ([Verified client behaviour](#verified-client-behaviour)); no client
  changes were needed. Battery and real cellular bytes are **not measured** (needs a phone: F7).

## Request paths at runtime

| What | URL | Called from | Cadence | Timeout / backoff |
| --- | --- | --- | --- | --- |
| Taipei ETA | `tcgbusfs.blob.core.windows.net/blobbus/GetEstimateTime.gz` | `data/providers.ts` via `EtaGate` | `data/poller.ts nextDelay`: every 30 s (`POLL_PERIOD_MS`), never before a slower feed's next expected clock + 5 s (`FeedCadence`); 15–20 s if no clock moved, once a minute once the clock is over 2 minutes old (stalled); 2 s while a feed is pending; paused when hidden | 20 s (`data/gunzip.ts`); gate reuse 12 s, coalescing, shared backoff 10 s × 2ⁿ ≤ 5 min |
| New Taipei ETA | `…/ntpcbus/GetEstimateTime.gz` | same, only for stops/routes New Taipei serves | same | same |
| Bus GPS (each city) | `…/{blobbus,ntpcbus}/GetBusData.gz` | `data/busfeeds/poller.ts` (`services/fleet.ts`, cadence `core/feed-cadence.ts` `GpsCadence`) | per serving city while buses are shown, at the rate its buses report (learned from each snapshot, ~20 s; within 15–30 s; 20 s until learned); 15 s retry when the clock did not move, once a minute once it has stood still 2 min; stops when hidden | 20 s; backoff 20 s × 2ⁿ ≤ 120 s |
| Bus stop events (A2, route's city) | `…/{blobbus,ntpcbus}/GetBusEvent.gz` | `data/busfeeds/events.ts` (`StopEventFeed`, `features/follow` `FollowController.highlight`) | route view with a selected stop only, the route's city only, every 15 s (`A2_POLL_MS`) while a bus is within 3 stops or 1.5 km of the stop (held 60 s after); not while riding; stops when hidden | same as GPS |
| Service alerts (each city) | `…/{blobbus,ntpcbus}/GetBusAlertList.gz` (XML) | `data/alert-feed.ts` via `services/service-alerts.ts` | not at launch; when a stop or route sheet shows, if the city's copy is missing or 15 min old (`ALERTS_FRESH_MS`) | 20 s; a failure keeps the last good copy, retried no sooner than 2 min (`ALERTS_RETRY_MS`) |
| Taipei static | `blobbus/GetStop.gz`, `GetStopLocation.gz`, `GetRoute.gz` | data worker `loadStatic` | IndexedDB index, 24 h TTL, stale-while-revalidate; failed refresh 1 min doubling ≤ 1 h; rejected refresh 6 h; seed on first launch | 2 min (`REFRESH_TIMEOUT_MS`) |
| New Taipei static | `ntpcbus/GetRoute.gz`, `GetStop.gz` (since the blob switch; the `tpbus.hinoka.org/ntpc` proxy serves older builds only) | `data/transit-feeds.ts`, `data/ntpc.ts` | with the static refresh | 2 min; 5xx/429 → retry hint 30 s |
| OTA manifest | `tpbus.hinoka.org/ota/{channel}/manifest.json` (**Worker**) | `ota.ts` | per launch, at most every 6 h (`CHECK_EVERY_MS`) | 10 s |
| Map tiles | `tiles.openfreemap.org/planet` (TileJSON, kept ≤ 2 days), `/planet/<release>/{z}/{x}/{y}.pbf`; sprites and Latin glyphs bundled, CJK drawn locally | GL JS through `tpbus-tile://` + IndexedDB (`data/tile-cache.ts`, ≤ 1200 tiles, LRU); iOS MapLibre Native uses its SDK cache | per view | in-app retry; an unreachable release refetches the index once |

## Method

```bash
# M1, M2: feed health from the observatory ledger (read-only; safe while the collector runs)
cd observatory && OBS_DATA_DIR=/path/to/observatory/data python -m obs.feed_health --since 14d [--json > health.json]
# M3, M4, M5: short live probe (HEAD every 2 s per dynamic feed, GET on change; proxy once; 9 OpenFreeMap tiles). Exit 1 if
# the proxy's New Taipei stops are < 80 % of the blob's.
cd app && node scripts/probe-feeds.mjs --minutes 10 --out probe.json
# M6: per-session load of the real app, cold then warm cache (dev server, headless Chromium, live data)
npm run dev -- --host 127.0.0.1 --port 5180 --strictPort &
node scripts/measure-session-load.mjs http://127.0.0.1:5180/ --out session.json
# M7: the model (pure arithmetic; each input optional, falling back to load-assumptions.json)
node scripts/load-model.mjs --health health.json --probe probe.json --session session.json
```

Never commit the JSON outputs. The probe identifies itself (`User-Agent: tpbus-probe (+https://tpbus.hinoka.org/support)`) and is capped
at 10 minutes; OpenFreeMap's terms forbid automated tile collection, so it fetches 9 tiles and must not be looped.

## Results

### M1, M2: feed health (observatory ledger)

`python -m obs.feed_health --since 14d`: 2026-11-17 11:37Z → 2026-11-30 01:41Z, one collector (ETA and GPS every 30 s, `GetBusEvent`
every 15 s, static every 6 h, 20 s timeout). One collector outage (2026-11-17 16:11Z, 19 min, every feed silent at once) is excluded.
Sizes are compressed bytes as served (the blob serves gzip files without `Content-Encoding`). KB = 1024 bytes.

| Feed | attempts | non-ok | availability | latency p50 / p95 / p99 / max (ms) | gz p50 / p95 / max (KB) | inflated p50 | rows p50 | server lag p50 / p99 / max (s) |
| --- | ---: | --- | ---: | --- | --- | ---: | ---: | --- |
| Taipei ETA | 36,214 | 0 | 100 % | 234 / 1,013 / 1,383 / 4,115 | 153 / 165 / 168 | 1.88 MB | 29,397 | 3 / 6 / 34 |
| New Taipei ETA | 36,209 | 0 | 100 % | 251 / 1,038 / 1,401 / 1,920 | 177 / 193 / 198 | 2.22 MB | 34,281 | 3 / 6 / 57 |
| Taipei GPS | 36,203 | 0 | 100 % | 83 / 837 / 1,212 / 1,827 | 33 / 53 / 55 | 0.33 MB | 1,334 | 2 / 5 / 39 |
| New Taipei GPS | 36,197 | 0 | 100 % | 79 / 833 / 1,207 / 5,596 | 28 / 46 / 48 | 0.26 MB | 1,072 | 2 / 5 / 57 |
| Taipei GetBusEvent | 72,422 | 1 timeout | 99.999 % | 79 / 930 / 1,213 / 2,508 | 18 / 31 / 33 | 0.24 MB | 1,134 | 2 / 5 / 55 |
| New Taipei GetBusEvent | 72,418 | 0 | 100 % | 76 / 902 / 1,204 / 1,756 | 16 / 27 / 29 | 0.19 MB | 901 | 2 / 6 / 55 |
| Taipei GetStop / GetStopLocation / GetRoute | 54 / 54 / 53 | 0 | 100 % | p50 650 / 220 / 123 | 1,387 / 182 / 76 | 8.97 / 0.88 / 0.92 MB | 28,826 / 5,377 / 802 | |
| New Taipei GetStop / GetStopLocation / GetRoute | 54 / 53 / 54 | 3 invalid (empty body, 2026-11-18/19) | 94.4 % / 100 % / 100 % | p50 700 / 281 / 144 | 1,451 / 308 / 95 | 10.0 / 1.41 / 1.20 MB | 33,317 / 8,734 / 1,115 | |

- No frozen-clock episodes (source clock unchanged > 150 s while the feed answered 200), no size/row drift (> 20 % vs the trailing 7-day
  median at the same time of day and kind of day), no normalizer errors.
- GPS sizes follow the service day (night files are a third of the morning's); the drift check compares like with like for that reason.
- The ledger cannot see cadence below its 30 s sampling (every sample had a new clock): see M3.
- `data.ntpc.gov.tw` (the proxy's upstream) is not in the ledger: the probe's row check (M4) is its monitor.

### M3: update cadence and conditional GET (probe, 10 min, 2026-11-30 01:18–01:28Z)

| Feed | blob rewritten every (s) p50 / p95 | source clock step (s) | rewrites with the same clock or rows | server lag p50 / max (s) | gz p50 |
| --- | --- | --- | ---: | --- | ---: |
| Taipei ETA | 4.0 / 6.0 | 5 | 0 / 119 | 2.2 / 3.2 | 158 KB |
| New Taipei ETA | 4.2 / 6.0 | 5 | 0 / 119 | 2.1 / 3.1 | 187 KB |
| Taipei GPS | 4.1 / 6.0 | 5 | 0 / 119 | 1.6 / 2.6 | 52 KB |
| New Taipei GPS | 4.2 / 6.0 | 5 | 0 / 120 | 1.3 / 3.1 | 45 KB |

- Every rewrite carried a new `EssentialInfo.UpdateTime` and new content. `If-None-Match` does return **304** (verified), but because the
  file changes every ~5 s, a client polling every 15 s or more never gets one: **every poll is a full download**.
- Buses report their position only about every **20 s** (#293): the age of a bus's newest fix at publish time runs from ~2 s to ~20 s,
  a little denser at the young end (some buses report faster) (p10 / p50 / p90 / p95 = 2 / 8 / 18 / 19 s on the 2026-11-18 Taipei capture, every hour from 06:00 to 24:00 Taipei; the same on
  the New Taipei fixture). The file is rewritten every 5 s, but a 15 s poll found no new position for a quarter of the buses.
- The ETA poller's "each feed updates about once a minute" assumption is out of date: the clock moves every 5 s, so `nextDelay` always
  sees a moved clock and settles at **~62 s** between polls (65 s after the clock, minus the ~3 s lag and half a step, plus mean jitter).
  The 15 s "unchanged" retry never fires in normal operation. This is a fine cadence for ETAs (minutes-resolution), not a defect.

### M4: New Taipei proxy

| Path | status | rows | decoded | latency | cache headers |
| --- | --- | ---: | ---: | ---: | --- |
| `/ntpc/routes` | 200 (br) | 1,115 | 1.07 MB | 1.6 s | `public, max-age=86400`, no `cf-cache-status` |
| `/ntpc/stops` | 200 (br) | **2,173** | 0.67 MB | 1.7 s | same |
| `ntpcbus/GetStop.gz` (for comparison) | 200 | 33,317 | | | |

- Row ratio 0.065: **flagged** (< 0.8). The truncation is upstream (`data.ntpc.gov.tw/api/datasets/34b402a8-…/json` returns the same
  2,173 rows directly). `parseNtpcStatic` throws on it ("New Taipei data incomplete"), so the client's refresh produces a Taipei-only index,
  `validateRefresh` rejects it ("lost source ntpc"), the app keeps the previous index and retries in 6 h (seen in the M6 run).
- A Worker on a route runs for every request: each client call is one Worker invocation against the quota, even though the upstream
  subrequest is edge-cached (`cf.cacheTtl`).

### M5: OpenFreeMap

| Resource | status | size | latency | cache |
| --- | --- | ---: | ---: | --- |
| TileJSON `/planet` | 200 (gzip) | 19 KB | 2.4 s (edge HIT) | `max-age=3600` |
| Sprite json / png / @2x png | 200 | 27 / 48 / 116 KB | 15–981 ms | `max-age=315360000` |
| 9 z14 tiles around Taipei Main Station | 200 × 9 | 282 KB – 1.04 MB decoded, p50 604 KB | p50 43 ms, max 75 ms | `max-age=315360000` |

Release in use: `planet/20261122_124456_pt`. Dense central-Taipei z14 tiles are large; the app's tile cache comment ("~50–600 KB") is
about right for its z14 cap.

### M6: one session in the real app

`node scripts/measure-session-load.mjs` (finished 2026-11-30 02:10Z): headless Chromium + GL JS at 390×844 @3×, live data, dev
server. The script opens 臺北車站(鄭州) (`place:tpe:L1895`, the stop nearest Taipei Main Station that both cities serve), stays 5 min,
opens Taipei route `tpe:R10893` for 2 min, turns live buses on for 3 min, then makes 10 pan/zoom moves over central Taipei. The warm run
reuses the cold run's profile (IndexedDB index and tiles, HTTP cache). Wire bytes = response headers + compressed body; app/dev-server
module requests are excluded (in the native app they are local files).

| Phase (cold run) | Taipei ETA | New Taipei ETA | Taipei GPS | New Taipei GPS | static (blob + proxy) | tiles | total |
| --- | --- | --- | --- | --- | --- | --- | ---: |
| launch | | | | | 4 blob (1.71 MB) + 2 proxy (178 KB) | 2 (1.19 MB) + TileJSON | 3.1 MB |
| stop view, 5 min | 5 (789 KB) | 5 (933 KB) | | | | | 1.7 MB |
| route, 2 min | 2 (315 KB) | | 8 (411 KB) | | | | 0.7 MB |
| buses on, 3 min | 3 (473 KB) | | 12 (613 KB) | 12 (522 KB) | | | 1.6 MB |
| 10 pan/zoom moves | | | | | | 25 (4.84 MB; 2 failed and retried) | 4.8 MB |
| **session (cold)** | 10 (1.54 MB) | 5 (0.91 MB) | 20 (1.0 MB) | 12 (0.51 MB) | 1.9 MB | 27 (6.0 MB) | **≈ 11.9 MB** |
| **session (warm)** | 11 (1.69 MB) | 6 (1.09 MB) | 20 (0.99 MB) | 12 (0.51 MB) | 1.7 MB blob; proxy from HTTP cache | 0 | **≈ 6.0 MB** |

- ETA polls ran ~60 s apart, as M3 predicts. **An open route polls its city's GPS every 15 s even with live buses off** (route-mode next-bus
  framing), and with buses on the whole-viewport fleet polls both cities.
- **The static index was downloaded again on the warm launch.** Today's New Taipei refresh is rejected (M4), the 6 h "rejected" back-off
  lives only in the data worker's memory, and the kept index (the seed) is older than 24 h, so **every launch re-downloads the Taipei static
  files (~1.75 MB)** until New Taipei's dataset is whole again or F1 (which also persists the rejection time) lands. The proxy answers came from the HTTP cache (`max-age=86400`) on
  the warm launch, so the Worker was not called again. The model below assumes the normal one refresh a day.
- Warm tiles were all served from IndexedDB because the warm run revisited the same views: treat the warm tile figure as a lower bound.
- Cold first-render (`readyMs`): 3.5 s; warm: 3.1 s (desktop, fast network).

### M7: load model

`node scripts/load-model.mjs --health … --probe … --session …` with the assumptions below.

Inputs: feed_health (14 d), probe (10 min) and the session above. Source clock 5 s, lag 2.2 s → ETA poll every **62.8 s** (57.4/h); no
304s (the blob is always newer than the last poll).

**Since the poll-target change** the ETA poller targets 30 s instead of ~65 s after the clock: on the default inputs the model gives an ETA poll every
**32.5 s** (111/h; Taipei-only stop 111 requests / 17.2 MB per hour, two-city stop 222 / 37.4 MB), per DAU per day 73 requests / 8.8 MB,
and at 50k DAU ~211 GB/day Taipei and ~78 GB/day New Taipei blob egress, ~94 peak blob requests/s. Worker requests are unchanged (both ETA
feeds are read from the blob directly). The tables below are the M7 run before that change.

| Foreground hour | requests/h | MB/h | radio wakes/h |
| --- | ---: | ---: | ---: |
| Stop or route, Taipei only (ETA) | 57 | 8.9 | 57 |
| Stop or route both cities serve (ETA) | 115 | 19.4 | 57 |
| + live buses (or an open route), Taipei | +240 | +12.4 | 240 |
| + live buses, both cities | +480 | +23.0 | 240 |
| + stop events while a bus is near the selected stop, Taipei (route view) | +240 | +6.2 | 0 (same tick as GPS) |

The stop-event row is from the default sizes (`tpeA2` 26.7 KB, `ntpcA2` 21.5 KB gz p50, ledger 2026-11-25 08–22 Taipei), not the M7
inputs; New Taipei is ~5.2 MB/h. With `a2Share` 15 % of bus-on time, stop events add ~0.9 requests and ~0.02 MB per DAU per day to each
blob (+~900 requests/day per 1,000 DAU on each; peak blob requests at 50k DAU ~73 → ~77/s).

So a two-city stop with live buses on costs ~42 MB and ~300 radio wake-ups per foreground hour.

**Since the GPS cadence change (#293)** the GPS poller polls at the buses' ~20 s report period instead of every 15 s (`gpsReportPeriodS`):
live buses cost 180 requests / 9.3 MB per city-hour in Taipei (was 240 / 12.4), 360 / 17.2 MB for both cities (was 480 / 23.0). With the
30 s ETA target, per DAU per day: 68 requests / 8.6 MB (was 73 / 8.8); at 50k DAU ~204 GB/day Taipei and ~75 GB/day New Taipei blob egress
(was 211 / 78), ~84 peak blob requests/s (was 94). Worker requests are unchanged: both GPS feeds are read from the blob. Stop events keep
their own 15 s timer, so the model now counts their radio wakes (240/h) instead of folding them into the GPS tick.

Per DAU per day (2 sessions × 3 min, 50 % two-city, 50 % buses on, 80 % warm tiles): **~50 requests, ~7 MB** (Taipei blob 3.5 MB / 24
requests, New Taipei blob 1.1 MB / 11, Worker 4 requests / 0.17 MB, tiles 2.4 MB / 11).

| DAU | Taipei blob req/day | GB/day | New Taipei blob req/day | GB/day | peak blob req/s | Worker req/day (of the Free quota) | tile req/day | tile GB/day | peak tile req/s |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1,000 | 23,736 | 3.4 | 11,368 | 1.1 | 1.5 | 4,000 (4 %) | 10,800 | 2.4 | 0.4 |
| 10,000 | 237,355 | 34.0 | 113,678 | 10.6 | 14.6 | 40,000 (40 %) | 108,000 | 23.5 | 4.5 |
| 50,000 | 1,186,776 | 169.8 | 568,388 | 53.1 | 73.1 | 200,000 (200 %) | 540,000 | 117.7 | 22.5 |

- **The Workers Free quota is reached at ~25,000 DAU** (2 proxy calls for the daily static refresh + up to 2 OTA checks per DAU). The "~4 Worker calls per DAU" figure (quota at ~25k DAU) assumes 2 OTA checks a day, while the model's default test case gives 3 calls (~33k DAU). Without
  OTA checks on the web app, or after F1 removes the proxy from the client path, the proxy share disappears.
- The blob figures are the cities' egress for our users. At 50k DAU: ~220 GB/day and ~73 requests/s at the peak hour (F3).
- Tile figures are bounded below by the warm-tile assumption; OpenFreeMap states no request limit.

## Launch assumptions

From [`app/scripts/load-assumptions.json`](../app/scripts/load-assumptions.json) (edit there, rerun the model, update this table):

| Assumption | Value | Why |
| --- | --- | --- |
| Sessions per DAU per day | 2 | a commute out and back |
| Foreground minutes per session | 3 | check the next bus, close the app |
| Share of time the New Taipei feed is also polled | 50 % | stops and routes New Taipei serves (much of central Taipei is served by both) |
| Share with live buses on | 50 % | Experiments today; the north star turns them on by default |
| Sessions with a warm tile cache | 80 % | daily users at familiar stops |
| Static refreshes per DAU per day | 1 | 24 h TTL caps it |
| OTA checks | ≤ 1 per 6 h per launch | `CHECK_EVERY_MS` |
| Other Worker requests per DAU | 0 | web app and the watch spike are not launch traffic |
| Busiest hour share of a day | 15 % | commute peak |
| Share of bus-on time polling stop events (`a2Share`) | 15 % | route view with a bus within 3 stops / 1.5 km of the selected stop: ~35 % of route-view time (10 min headway, 3–4 min approach), route view ~40 % of bus-on time |
| HTTP overhead per response | 600 B (304: 400 B) | headers; uplink ignored |

The client constants in the same file (`MIN_DELAY_MS`, `POLL_PERIOD_MS`, `PUBLISH_MARGIN_MS`, `MAX_SOURCE_PERIOD_MS`, `UNCHANGED_RETRY_MS`, `STALLED_RETRY_MS`, `REUSE_MS`, `BUS_POLL_MS`, `GPS_MIN_POLL_MS`, `GPS_MAX_POLL_MS`, `A2_POLL_MS`,
`TTL_MS`, `CHECK_EVERY_MS`) are asserted equal to the app's exports by `app/tests/load-model.test.ts`, so a cadence change fails the test until the
model is updated.

## Provider terms (fetched 2026-11-30)

| Provider | Terms | What matters for launch |
| --- | --- | --- |
| Taipei open data (`blobbus`) | [data.taipei/rule](https://data.taipei/rule): 政府資料開放授權條款 v1 (Open Government Data License, CC BY 4.0-compatible) | any use incl. commercial; **attribution mandatory**; no stated rate limit; the provider may stop all or part of a dataset; no accuracy or availability guarantee |
| New Taipei open data (`data.ntpc.gov.tw`, `ntpcbus`) | The platform has **no terms page** (`/terms` was a 404 on 2026-11-30, FAQ empty; it now returns a soft-404 error page (HTTP 200) on 2026-12-03). The About and site state OGDL v1 for Taipei only and say the New Taipei terms are unconfirmed | **unconfirmed**: confirm with the operator (follow-up note); no stated rate limit; the stops dataset is truncated today |
| Cloudflare Workers | [limits](https://developers.cloudflare.com/workers/platform/limits/), [pricing](https://developers.cloudflare.com/workers/platform/pricing/) | Free: **100,000 requests/day per account** (reset 00:00 UTC), 10 ms CPU per request, 50 subrequests; over quota → error **1027** (route *fail closed*) or the Worker is bypassed (*fail open*, requests reach the Pages site). Paid: **$5/month minimum**, 10 M requests/month included then $0.30 per million, 30 M CPU-ms included then $0.02 per million CPU-ms; subrequests not billed. The limits page names no usage notification (only a spending limit) |
| OpenFreeMap | [openfreemap.org](https://openfreemap.org/), [ToS](https://openfreemap.org/tos/) (updated 2026-11-24) | free, "no limits on the number of map views or requests"; **as-is, no SLA, may be discontinued at any time without notice** (announced on X/Bluesky when possible); attribution required (MapLibre shows it); no automated collection except user-started offline downloads ≤ 3,000 tiles / 50 MB, ≤ 4 parallel, unique User-Agent; fully self-hostable (MIT) |
| TDX (tdx.transportdata.tw) | member quota | **not used by the app**; only `observatory/obs/backfill_a2.py` |

## Costs

| Item | Launch cost | Limit / risk |
| --- | --- | --- |
| Cloudflare Workers (proxy + ota + watch, one account) | $0 on Free | quota reached at ~25k DAU (M7); Paid from $5/month: at 50k DAU ≈ 200k requests/day ≈ 6 M/month, inside the 10 M included |
| City blob feeds | $0 to us | the cities pay Azure egress; ~4.5 GB/day at 1k DAU, ~220 GB/day at 50k DAU (both cities, M7); no agreement or stated limit (F3) |
| OpenFreeMap tiles | $0 (donation-funded) | no SLA (F5) |
| Cloudflare Pages (site, web app) | $0 | static |
| TDX | not used by the app | |

## Verified client behaviour

Read from code on 2026-11-30 (`app/src`); unit-tested where noted.

- **Timeouts:** feed fetches 20 s (`data/gunzip.ts`), OTA manifest 10 s (`ota.ts`), static refresh abandoned after 2 min
  (`REFRESH_TIMEOUT_MS`).
- **Coalescing and backoff:** one `EtaGate` per city in the data worker: concurrent callers share one download, results reused 12 s, one
  shared failure backoff 10 s × 2ⁿ ≤ 5 min honouring transport hints (`tests/eta-gate.test.ts`). The poller backs off with the gate and
  pauses when the page is hidden or the sheet collapsed (`tests/poller.test.ts`; static refresh in `tests/cache.test.ts`). Bus pollers back off their period × 2ⁿ ≤ 120 s and stop when
  hidden. The worker call itself times out after 60 s (`ARRIVALS_TIMEOUT_MS`), and the `online` event clears the gate and poller backoff deadlines for one immediate request per applicable city (failure counts start again; a rider's press on Retry or ↻ does the same, at most once in 3 s per screen; `tests/client.test.ts`).
- **Static refresh:** stale-while-revalidate from IndexedDB or the shipped seed; a refresh replaces the index only if `validateRefresh`
  accepts it (counts within ±20 %, no source lost); failures retry 1 min doubling ≤ 1 h, rejections after 6 h. Verified live: today's
  truncated New Taipei stops are rejected and the previous index kept. Gap: the failure/rejection back-off is in the data worker's memory
  only, so a relaunch with an index older than 24 h refreshes again (M6).
- **Stale and missing data:** what the user sees in each failure is #35's matrix ([`app/docs/data-failure-scenarios.md`](../app/docs/data-failure-scenarios.md)).

## Changes made in #18

- **C1 seed guard.** `app/scripts/build-seed.mjs` now runs `seedGuard` (`app/scripts/seed-guard.mjs`, reusing the app's
  `validateRefresh`) against the committed seed and writes nothing if it fails (`--force` overrides); it prints locations and visits per
  city. (Today `parseNtpcStatic` would already throw on the truncated stops; the guard also catches a partial truncation that still covers
  90 % of routes.)
- **C2 proxy upstream failures keep CORS.** `proxy/src/index.ts`: 30 s upstream timeout → 504, network error → 502, JSON `{error, detail}`
  with CORS headers and `no-store`. Before, a thrown fetch became Cloudflare's 1101 page without CORS headers (an opaque CORS failure in
  the browser).
- **C3 observability.** Workers observability enabled in `proxy/cloudflare.config.ts` and `ota/wrangler.toml` (as `watch` has), so
  invocation logs show status, errors and CPU time. **Not deployed**: deploying both Workers is an owner step (F2).
- Not changed: polling cadence (product/battery decision, F4/F6); the proxy still reads the whole upstream body as text (10 ms CPU budget
  on Free; the CPU time is now visible once C3 is deployed).

## Monitoring and response

**Routine checks** (also in [release.md](release.md#pre-release-feed-checks)):

1. Weekly and before every release: `python -m obs.feed_health --since 7d` (the observatory collector is our 30 s synthetic monitor of all
   six blob feeds). Look at availability, frozen episodes and drift flags.
2. Before every release: `node scripts/probe-feeds.mjs --minutes 2`. Exit 1 means New Taipei's stops are truncated at the source.
3. Rebuilding the seed runs C1 automatically.
4. Cloudflare dashboard (after C3 is deployed): Workers requests per day vs 100,000 across proxy + ota + watch, error rate, CPU time p99.
   Record each route's fail mode (F2). The limits page names no usage notification: check the account for one.

**Runbook** (user-visible effect per row: see #35's [matrix](../app/docs/data-failure-scenarios.md)):

| Event | Detected by | Operator action | Needs |
| --- | --- | --- | --- |
| Taipei or New Taipei blob down or slow | feed_health availability/latency; user reports | none on our side beyond confirming; the app backs off and shows stale/offline states; tell users via the site/socials if long | nothing |
| Blob answers 200 with a frozen clock | feed_health frozen episodes | as above; the app ages ETAs from the source clock and marks them stale | nothing |
| Schema or size drift (fields renamed, rows halved) | feed_health drift flag, normalizer errors, parser tests against a fresh sample | fix the parser; for static data the refresh guard keeps the old index meanwhile | OTA |
| New Taipei platform truncated or WAF "Request Rejected" | probe row ratio (exit 1); proxy 502s in Worker logs | do not rebuild the seed (C1 refuses); installed clients keep their index; pursue F1 | OTA (F1) |
| Workers quota hit (1027) or route failing open | Cloudflare analytics; New Taipei static and OTA failing at once | upgrade to Paid (F2); both paths fail safe (static keeps the old index, OTA skips the update) | dashboard |
| Worker CPU errors (1102) | Worker logs (C3) | stream or trim the upstream body; or move off the proxy (F1) | deploy |
| Azure throttling (403/429/503) on the blob | feed_health `http_error`; probe | contact the city; consider the cached mirror (F3); the client honours retry hints | infra (F3) |
| OpenFreeMap outage or release withdrawn | user reports; map blank beyond the tile cache | the app refetches the index once; with a fallback host configured (`app/src/data/tile-hosts.ts`), GL JS moves to it after 3 failed tiles in a row and the native renderers at their next style compile after a failed index download (F5) | automatic once a fallback is set by OTA (F5) |
| OpenFreeMap shut down | their X/Bluesky announcement | make the fallback host primary in `tile-hosts.ts` (F5) | OTA, GL JS and native (the native style names the host from the web bundle); bundled glyph interception on iOS needs a store build |

## Residual risks

- One vantage point: the ledger and probe see our connection, not mobile networks or other regions.
- Session numbers come from desktop Chromium + GL JS; WKWebView and MapLibre Native cache differently; radio energy and real
  cellular bytes are not measured (F7).
- The model's usage assumptions are guesses until there is usage data; the 50k DAU numbers are an order of magnitude, not a forecast.
- The city blobs have no stated rate limit or SLA, and our traffic at scale would be a visible share of their egress (F3).
- New Taipei's licence is asserted, not confirmed on the platform.

## Follow-ups filed

- **F1** Read New Taipei static data from the `ntpcbus` blob instead of data.ntpc.gov.tw. This also covers persisting the 6 h refresh-rejection time, so launches stop re-downloading ~1.75 MB of Taipei static files (M6).
- **F2** Cloudflare plan, route fail modes and deploying the #18 Worker changes.
- **F3** Upstream load on the cities' Azure blob at scale (cached mirror, notify data owners).
- **F4** Bus GPS poll period vs the measured 5 s source cadence. Done (#293): polled at the buses' learned ~20 s report period.
- **F5** OpenFreeMap fallback before launch (self-hosted or PMTiles on R2, OTA-switchable; contact OFM).
- **F6** Mobile data budget / low-data mode.
- **F7** Physical-device battery and data measurement.
- The About screen and site no longer claim "every 2 minutes, no data time" or an OGDL licence for New Taipei data.
