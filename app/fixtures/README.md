# `?fixture` feeds

The data `?fixture` reads instead of the live feeds. It ships only in dev and test builds (`vite.config.ts`, `fixturesIn`).

- `GetStopLocation.json`, `GetStop.json`, `GetRoute.json`, `GetEstimateTime.json`: the static data and ETAs around Xinyi and Dunhua (trimmed Taipei open data).
- `long-route-index.json`: `?fixture=long`, a synthetic index with one route over 25 km (45LONG: its stops 1° of latitude apart, about 1,550 km, too long to frame even at the minimum zoom).
- `blobbus/GetBusRouteFareList.gz`: the Taipei fare feed trimmed to the fixture's routes (live feed of 2026-12-13, gzip with mtime 0); `ntpcbus/GetBusRouteFareList.gz` is an empty list. The `route-fares` flow reads them.
- `blobbus/` and `ntpcbus/`: `GetBusData.gz` (bus GPS) and `GetBusEvent.gz` (stop events), gzip like the live blobs. Both are empty batches, so `?fixture` asks no live host. A flow that wants buses routes `/GetBusData.gz` or injects them. To regenerate: gzip `{"EssentialInfo":{"UpdateTime":""},"BusInfo":[]}` with mtime 0.
- `blobbus/GetTimeTable.gz` and `GetSemiTimeTable.gz`: the live Taipei timetables (2026-12-13) trimmed to the branches in `GetRoute.json`, for the route sheet's "Today's timetable"; `GetSpecTimeTable.gz` is an empty operator plan, and the `ntpcbus/` timetables are empty. Gzip with mtime 0.

# `?replay=` sessions

`sessions/<name>.tpsession.json.gz` (or `.json`) is what `?replay=<name>&speed=<n>` plays (dev builds; `src/app/dev-data.ts`). The format is `tpsession/1` (`src/sim/session.ts`, [testing-and-simulation.md](../docs/architecture/testing-and-simulation.md#recorded-sessions)). To make one, open the dev server with `?record`, use the app, then save the recording from ⋯ → Settings → Developer options → Save session, and put the file here. Recorded sessions hold real downloads of both cities' feeds, so they are git-ignored and never committed. The `replay` flow builds its session from the files above. `?replay=journey` needs no file: it is the Active Journey scenario built in the page (`src/sim/journey-scenario.ts`, made-up stops and routes), which the `journey-replay` flow plays with `&ridesim`.
