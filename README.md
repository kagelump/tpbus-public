# Dabala! / 搭巴啦！

A Taipei next-bus app focused on recurring commutes: fast pre-boarding ETA glances at the right stop, and end-to-end in-transit get-off alerts with Live Activity. See **[docs/product-north-star.md](docs/product-north-star.md)** for the product direction, hero CUJs and requirements.

The app ships on the App Store and Play Store (bundle id `org.hinoka.tpbus`) and takes signed over-the-air web updates. This repository is its public source: the client, its iOS and Android shells, and their tests. The client reads the cities' bus open-data feeds directly.

## Quick start

```bash
npm run setup          # install the JS packages (and a Python .venv for ruff); see CONTRIBUTING.md for prerequisites
cd app && npm run dev  # http://localhost:5180   (?fixture = offline simulated data, no network)
npm run presubmit      # from the repo root: run before every commit
```

New here? Read **[CONTRIBUTING.md](CONTRIBUTING.md)**. Coding agents: **[AGENTS.md](AGENTS.md)**.

## What is public, and what is not

The app's code is here under the [MPL-2.0](LICENSE). A few parts of the released app are built elsewhere and are not in this repository:

- **The production bus predictor** (live bus positions between GPS reports, learned from recorded feeds) and the bus simulator. This repository builds with the public **reference predictor** in `app/src/core/prediction/reference/`, which implements the same contract (`app/src/core/prediction/contract.ts`) and passes the same conformance suite (`app/tests/contracts/`). It is simpler and less accurate: buses move at constant speed along their route.
- **Model and calibration data** (signal timings, dwell times, learned route shapes) and recorded feeds used by private tests.
- **New Taipei data.** The bundled stop index (`app/public/seed-static.json.gz`) is Taipei-only until the terms for redistributing New Taipei open data are confirmed; the app still reads New Taipei's live feeds.
- **The base map style and fonts.** `app/public/style-liberty.json` here is a minimal stand-in (no labels, no sprite, flat and 3D buildings); release builds use their own.
- **Servers** (the New Taipei feed bridge, OTA manifests, support intake) and the website.

## Repository map

| Path | What |
| --- | --- |
| [`app/`](app/) | **The app**: Capacitor 8 + MapLibre (Native on iOS, GL JS elsewhere) + Vite/TypeScript, with iOS and Android shells. Start with [app/README.md](app/README.md). |
| [`docs/`](docs/) | Product north star, release process, design specs. Index: [docs/README.md](docs/README.md). |
| `scripts/` | Repo-wide tooling: setup, presubmit, postsubmit. |

## Data and licences

Code: MPL-2.0 ([LICENSE](LICENSE)). Bus data: Taipei City Government open data (Government Website Open Information Announcement). Map © OpenStreetMap contributors (ODbL), tiles by OpenFreeMap. The stop-view platforms, crossings and lane data in `app/public/geo/` and `app/data/lanes.json` are derived from OpenStreetMap and are under the ODbL (the scripts in `app/scripts/` that build them are MPL-2.0 like the rest of the code), from Geofabrik and Overpass extracts (the raw extracts are not in this repository); some of it is inferred and none of it is surveyed, and the About screen says so.
