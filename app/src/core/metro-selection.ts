// core/metro-selection: the open MRT station's ring, name and exits as points for the `metro-sel` source (contract §21). Apart from
// core/metro-inject so that it ships with the GL map's chunk, not at launch (the native map writes the same points in Swift).
/** The selection's points for the `metro-sel` source: the ring (with the station's name), then one per exit. */
export function metroSelectionFeatures(sel: {
  at: readonly [number, number];
  name?: string;
  exits: readonly { at: readonly [number, number]; label: string; near?: boolean }[];
}): GeoJSON.FeatureCollection {
  return {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: { k: 'ring', ...(sel.name ? { name: sel.name } : {}) },
        geometry: { type: 'Point', coordinates: [sel.at[0], sel.at[1]] },
      },
      ...sel.exits.map((e): GeoJSON.Feature => ({
        type: 'Feature',
        properties: { k: 'exit', label: e.label, near: !!e.near },
        geometry: { type: 'Point', coordinates: [e.at[0], e.at[1]] },
      })),
    ],
  };
}
