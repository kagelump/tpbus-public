// The stop view's 3D compass: how its dial lies for a camera, and the direction the top of the map points. Pure; degrees.

export const DIRECTIONS = {
  zh: ['北', '東北', '東', '東南', '南', '西南', '西', '西北'],
  en: ['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest'],
} as const;
/** Steeper than this and the dial's letters are too flat to read. */
export const DIAL_MAX_TILT = 55;

const norm = (deg: number) => ((deg % 360) + 360) % 360;
/** The dial lies on the map's ground plane: tipped by the pitch and turned against the bearing. Whole degrees, so tiny moves write nothing. */
export const dialPose = (pitch: number, bearing: number): { tilt: number; spin: number } => ({
  tilt: Math.round(Math.min(DIAL_MAX_TILT, Math.max(0, pitch))),
  spin: norm(-Math.round(bearing)),
});
/** The compass direction nearest to a bearing, of eight. */
export const directionName = (bearing: number, lang: string): string =>
  DIRECTIONS[lang === 'en' ? 'en' : 'zh'][Math.round(norm(bearing) / 45) % 8]!;
