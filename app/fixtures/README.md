# `?fixture` feeds

The data `?fixture` reads instead of the live feeds. It ships only in dev and test builds (`vite.config.ts`, `fixturesIn`).

- `GetStopLocation.json`, `GetStop.json`, `GetRoute.json`, `GetEstimateTime.json`: the static data and ETAs around Xinyi and Dunhua (trimmed Taipei open data).
- `long-route-index.json`: `?fixture=long`, a synthetic index with one route over 25 km.
- `blobbus/` and `ntpcbus/`: `GetBusData.gz` (bus GPS) and `GetBusEvent.gz` (stop events), gzip like the live blobs. Both are empty batches, so `?fixture` asks no live host. A flow that wants buses routes `/GetBusData.gz` or injects them. To regenerate: gzip `{"EssentialInfo":{"UpdateTime":""},"BusInfo":[]}` with mtime 0.
