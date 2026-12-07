// The map intent's sinks (steps 3.3a, 3.3b, 3.4d). Temporary: step 3.4 builds channels from the intent for both backends and deletes
// this file.
// - `nativeMapIntentSink`: the context fields go to NativeMapHost.updateScene, whose memoised channel builders
//   (presentation/scene-channels.ts) build what the native renderer draws; the other fields go to the host's own calls.
// - `mapIntentSink`: each field as the MapAdapter call main.ts made before, with the same arguments.
import type { MapIntentSink } from '../presentation/map-intent';
import type { MapAdapter } from '../ui/map-adapter';
import type { NativeMapHost } from '../renderers/native-map-host';
import { sceneMarks } from '../presentation/scene-channels';
import type { LaneBranch } from '../data/lanes';
import type { PlatformFeature } from '../core/islands';
import type { StopLocation } from '../core/types';

/** The web map (GL JS). */
export function mapIntentSink(adapter: MapAdapter): MapIntentSink {
  return {
    themes: themes => adapter.setThemes(themes),
    lang: lang => adapter.setLanguage(lang),
    places: (list, weight) => adapter.setPlaces(list, weight),
    sides: (locations, selectedId, labels) =>
      labels === undefined
        ? adapter.setLocations(locations as StopLocation[], selectedId)
        : adapter.setLocations(locations as StopLocation[], selectedId, labels as string[]),
    islands: features => adapter.setIslands(features as PlatformFeature[]),
    crossings: features => adapter.setCrossings(features.map(f => ({ ...f }))),
    lanes: lanes => adapter.setLanes(lanes as Map<string, LaneBranch[]>),
    // The card in view and the starred sides: the web stop layer's own states.
    marks: marks => adapter.stops?.setContext({ marks }),
    laneFocus: (location, colorIndex) => adapter.setLaneFocus(location, colorIndex),
    you: you => (you ? adapter.setYou(you.lonLat, { accuracyM: you.accuracyM, stale: you.stale }) : adapter.setYou(null)),
    heading: deg => adapter.setHeading(deg),
    // The ride's road ahead is main.ts's own layer on the web map, and framing watches are native's.
    rideAhead: () => {},
    rideWatches: () => {},
    rideProfile: profile => adapter.setRideProfile(profile),
    route: overlay => adapter.setRoute(overlay),
    routeFocusVisible: visible => adapter.setRouteFocusVisible(visible),
    routeChrome: chrome => adapter.setRouteChrome(chrome),
    topPadding: px => adapter.setTopPadding(px),
  };
}

/** The native map: the context through the scene channels, the rest as the host's calls. */
export function nativeMapIntentSink(host: NativeMapHost, colors: { markActive: number; markStarred: number }): MapIntentSink {
  return {
    themes: themes => host.setThemes(themes),
    lang: lang => host.updateScene({ lang }),
    places: (list, weight) => host.updateScene({ places: { list, weight } }),
    sides: (locations, selectedId, labels) => host.updateScene({ sides: { locs: locations, selectedId, labels: labels ?? [] } }),
    islands: features => host.updateScene({ islands: features }),
    // The renderer takes the crossings' coordinate lists.
    crossings: features => host.updateScene({ crossings: features.map(f => [...f.coords]) }),
    lanes: lanes => host.updateScene({ lanes }),
    // The card in view and the starred sides: coloured relevant sides on the free map.
    marks: marks => host.updateScene({ marks: sceneMarks(marks, { active: colors.markActive, starred: colors.markStarred }) }),
    laneFocus: (location, colorIndex) => host.updateScene({ laneFocus: { loc: location, ci: colorIndex } }),
    you: you => (you ? host.setYou(you.lonLat, { accuracyM: you.accuracyM, stale: you.stale }) : host.setYou(null)),
    heading: deg => host.setHeading(deg),
    rideAhead: (points, muted) => host.updateScene({ rideAhead: points ? { points, muted: muted ?? false } : null }),
    rideWatches: (vehicle, marginsPt) => (marginsPt === undefined ? host.setRideWatches(vehicle) : host.setRideWatches(vehicle, marginsPt)),
    rideProfile: profile => host.setRideProfile(profile),
    route: overlay => host.updateScene({ route: overlay }),
    routeFocusVisible: visible => host.updateScene({ routeFocusVisible: visible }),
    routeChrome: chrome => host.setRouteChrome(chrome),
    topPadding: px => host.setTopPadding(px),
  };
}
