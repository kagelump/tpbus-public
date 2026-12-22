#!/bin/sh
# Xcode build phase "Check region stops": fails the build when the copied web bundle ($1, a folder) has scheduled regions without their stop
# catalogs, which scripts/build-region-stops.mjs writes after each `cap copy`. Capacitor only logs a hook that failed, so without this
# an app could ship with no stops on the map outside Greater Taipei.
sched="$1/geo/sched"
[ -f "$sched/regions.json" ] || exit 0
for id in $(grep -o '"id": *"[^"]*"' "$sched/regions.json" | sed 's/.*"\([^"]*\)"$/\1/'); do
  if [ ! -s "$sched/stops-$id.json" ]; then
    echo "error: no map stops for region $id. Run 'node scripts/build-region-stops.mjs' in app/ and read what it says." >&2
    exit 1
  fi
done
