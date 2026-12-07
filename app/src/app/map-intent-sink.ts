// The map intent's sink (steps 3.3a, 3.3b): each intent field sent as the adapter call main.ts made before, with the same arguments, to
// whichever backend is running (the MapAdapter-shaped handle both share, and the native host's own calls). Temporary: step 3.4 builds
// channels from the intent and deletes this.
import type { MapIntentSink } from '../presentation/map-intent';
import type { MapAdapter } from '../ui/map-adapter';
import type { NativeMapHost } from '../renderers/native-map-host';
import type { LaneBranch } from '../data/lanes';
import type { PlatformFeature } from '../core/islands';
import type { StopLocation } from '../core/types';

export function mapIntentSink(
  adapter: MapAdapter,
  nativeHost: NativeMapHost | null,
  colors: { markActive: number; markStarred: number },
): MapIntentSink {
  return {
    themes: themes => adapter.setThemes(themes),
    lang: lang => adapter.setLanguage(lang),
    places: (list, weight) => adapter.setPlaces(list, weight),
    sides: (locations, selectedId, labels) =>
      labels === undefined
        ? adapter.setLocations(locations as StopLocation[], selectedId)
        : adapter.setLocations(locations as StopLocation[], selectedId, labels as string[]),
    islands: features => adapter.setIslands(features as PlatformFeature[]),
    // MapAdapter takes the features; NativeMapHost takes their coordinate lists (handed the features, it drew no crossing at all).
    crossings: features =>
      nativeHost ? nativeHost.setCrossings(features.map(f => [...f.coords])) : adapter.setCrossings(features.map(f => ({ ...f }))),
    lanes: lanes => adapter.setLanes(lanes as Map<string, LaneBranch[]>),
    // The card in view and the starred sides: the web stop layer's own states, and coloured relevant sides on a native map.
    marks: marks => {
      adapter.stops?.setContext({ marks });
      nativeHost?.setStopMarks(marks, { active: colors.markActive, starred: colors.markStarred });
    },
    laneFocus: (location, colorIndex) => adapter.setLaneFocus(location, colorIndex),
    you: you => (you ? adapter.setYou(you.lonLat, { accuracyM: you.accuracyM, stale: you.stale }) : adapter.setYou(null)),
    heading: deg => adapter.setHeading(deg),
    rideAhead: (points, muted) => (muted === undefined ? nativeHost?.setRideAhead(points) : nativeHost?.setRideAhead(points, muted)),
    rideWatches: (vehicle, marginsPt) =>
      marginsPt === undefined ? nativeHost?.setRideWatches(vehicle) : nativeHost?.setRideWatches(vehicle, marginsPt),
    rideProfile: profile => adapter.setRideProfile(profile),
    route: overlay => adapter.setRoute(overlay),
    routeFocusVisible: visible => adapter.setRouteFocusVisible(visible),
    routeChrome: chrome => adapter.setRouteChrome(chrome),
    topPadding: px => adapter.setTopPadding(px),
  };
}
