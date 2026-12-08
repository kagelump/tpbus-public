// The map the app talks to: the part of MapLibre GL JS's `Map` the app uses, as a type (docs/native-map-spike.md, step 1 of the GL JS-free
// iOS map). Two implementations stand behind it, chosen at startup, not at build time, so one web bundle (and one OTA bundle) serves every
// platform:
//  - GL JS's `maplibregl.Map` itself: web, Android, and iOS binaries without the NativeMap plugin. The signatures are GL JS's own (a Pick),
//    so it fits with no wrapper and plain builds behave exactly as before.
//  - On iOS with the NativeMap plugin: a map that MapLibre Native draws, with a JS camera model (core/camera-model) for the synchronous
//    projections the web overlays need (ui/native-map/). GL JS is not loaded there.
//
// The list is what the app's code calls (found by type-checking it against an empty type), not GL JS's whole surface: a member the app
// starts using must be added here, and the native implementation must answer it. Type-only: importing this file loads nothing.
import type * as maplibregl from 'maplibre-gl';
import type { ProjectAlt } from '../core/prism';

export type AppMapMember =
  // camera
  | 'getCenter'
  | 'getZoom'
  | 'getPitch'
  | 'getBearing'
  | 'getPadding'
  | 'setPadding'
  | 'getBounds'
  | 'jumpTo'
  | 'easeTo'
  | 'stop'
  | 'isMoving'
  | 'project'
  | 'unproject'
  | 'setVerticalFieldOfView'
  | 'getVerticalFieldOfView'
  // events
  | 'on'
  | 'off'
  | 'once'
  // sources and layers
  | 'addSource'
  | 'getSource'
  | 'isSourceLoaded'
  | 'addLayer'
  | 'getLayer'
  | 'removeLayer'
  | 'moveLayer'
  | 'getLayersOrder'
  | 'setPaintProperty'
  | 'setLayoutProperty'
  | 'setFilter'
  | 'getFilter'
  | 'setFeatureState'
  | 'removeFeatureState'
  | 'setGlobalStateProperty'
  | 'getGlobalState'
  | 'getStyle'
  | 'isStyleLoaded'
  // images
  | 'addImage'
  | 'hasImage'
  | 'removeImage'
  | 'setMissingStyleImageResolver'
  // queries
  | 'queryRenderedFeatures'
  | 'querySourceFeatures'
  // the page
  | 'getContainer'
  | 'getCanvasContainer'
  | 'getCanvas'
  | 'setPixelRatio'
  | 'triggerRepaint'
  | 'redraw'
  // gesture handlers (the native map maps them onto its own gestures)
  | 'dragPan'
  | 'dragRotate'
  | 'scrollZoom'
  | 'touchZoomRotate'
  | 'touchPitch'
  | 'doubleClickZoom'
  | 'keyboard';

/**
 * @deprecated The legacy MapLibre-shaped facade, deleted with the GL JS cutover. New code talks to `TPBusRenderer` through
 * `ScenePresenter`; do not widen this type.
 */
export type AppMap = Pick<maplibregl.Map, AppMapMember> & {
  projectAltitude?: ProjectAlt;
  tapProjection?: { project: (coordinates: [number, number]) => maplibregl.Point; zoom: number };
};

/** Rank tap candidates in the same screen coordinates used to query them. */
export function projectTapPosition(map: AppMap, coordinates: [number, number]): maplibregl.Point {
  return map.tapProjection?.project(coordinates) ?? map.project(coordinates);
}

/** Native needs only a placeholder canvas. Its backing size does not describe the device's screen scale. */
export function overlayPixelRatio(map: AppMap, canvas: HTMLCanvasElement): number {
  return map.projectAltitude ? window.devicePixelRatio || 1 : canvas.width / canvas.clientWidth;
}

/** Which implementation is behind `AppMap`: MapAdapter over GL JS (`gl-legacy`, the dev flag until step 3.7), or MapLibre Native (`native`). */
export type MapKind = 'gl-legacy' | 'native';
