// MapLibre GL JS, the map web, Android and iOS binaries without the NativeMap plugin draw (src/app/platform.ts chooses). Every run-time import of
// maplibre-gl lives here, so the module graph that iOS on MapLibre Native loads never reaches it: backends/gl-js/map-adapter imports this dynamically.
import * as maplibregl from 'maplibre-gl';
// MapLibre's own styles travel with it (tpbus#150): the native map never loads them, and the page's stylesheet halves.
import 'maplibre-gl/dist/maplibre-gl.css';
import mapWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import type { MarkerCtor } from './map-kit';

maplibregl.setWorkerUrl(mapWorkerUrl);

export const GlMap = maplibregl.Map;
export const addProtocol = maplibregl.addProtocol;
export const Marker = maplibregl.Marker as unknown as MarkerCtor;
/** GL JS's GeoJSON source class (the native-map shadow wraps its setData). */
export const GeoJSONSource = maplibregl.GeoJSONSource;
