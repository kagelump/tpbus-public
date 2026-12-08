import type { AppMap } from '../../ui/map-api';
import type { ProjectAlt } from '../../core/prism';

/**
 * Screen projection with altitude for the current camera. MapLibre has no public one: pixelMatrix3D maps (world px, world px, metres)
 * to screen px and matches map.project() exactly at ground level. Its w is the distance along the view axis, used as depth. Null if
 * this MapLibre version lacks the matrix.
 */
export function altProjector(map: AppMap): ProjectAlt | null {
  if (map.projectAltitude) return map.projectAltitude;
  const pc = (map as unknown as { _camera?: { projectedCamera?: { pixelMatrix3D?: ArrayLike<number>; worldSize?: number } } })._camera
    ?.projectedCamera;
  const M = pc?.pixelMatrix3D,
    ws = pc?.worldSize;
  if (!M || !ws) return null;
  return (lon, lat, metres, out) => {
    const x = ((lon + 180) / 360) * ws,
      y = ((180 - (180 / Math.PI) * Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360))) / 360) * ws,
      w = M[3]! * x + M[7]! * y + M[11]! * metres + M[15]!;
    if (!(w > 1e-6)) return false;
    out[0] = (M[0]! * x + M[4]! * y + M[8]! * metres + M[12]!) / w;
    out[1] = (M[1]! * x + M[5]! * y + M[9]! * metres + M[13]!) / w;
    out[2] = w;
    return true;
  };
}
