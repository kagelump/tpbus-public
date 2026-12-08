// The marker types the GL JS adapter and the labels share. Choosing the map backend is src/app/platform.ts's (step 3.6c).
import type { Map as MapLibreMap } from 'maplibre-gl';

type LngLatLike = [number, number] | { lng: number; lat: number };
export interface MarkerOptions {
  element: HTMLElement;
  anchor?: 'center' | 'bottom';
  pitchAlignment?: 'viewport' | 'map' | 'auto';
  subpixelPositioning?: boolean;
}
/** What the GL JS adapter does with a marker (GL JS's Marker fits). */
export interface AppMarker {
  setLngLat(ll: LngLatLike): AppMarker;
  addTo(map: MapLibreMap): AppMarker;
  remove(): AppMarker;
  getElement(): HTMLElement;
  setOffset(offset: [number, number]): AppMarker;
}
export type MarkerCtor = new (o: MarkerOptions) => AppMarker;
