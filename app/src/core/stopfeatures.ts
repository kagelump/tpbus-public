// Map stop dots and labels as pure data. One feature per physical StopLocation, never merged, clustered or counted.
import type { Place } from './types';
import type { Lang } from './i18n';

export interface StopFeatureProps {
  lid: string;
  pid: string;
  /** side index within its place (colour in the stop view) */ ci: number;
}
/** One Point per StopLocation, keyed by `lid` (promoteId). Two sides 3 m apart stay two features. */
export function stopFeatureCollection(places: readonly Place[]): GeoJSON.FeatureCollection<GeoJSON.Point, StopFeatureProps> {
  const features: GeoJSON.Feature<GeoJSON.Point, StopFeatureProps>[] = [];
  for (const p of places)
    p.locations.forEach((l, i) => {
      if (Number.isFinite(l.lat) && Number.isFinite(l.lon))
        features.push({
          type: 'Feature',
          properties: { lid: l.id, pid: p.id, ci: i % 5 },
          geometry: { type: 'Point', coordinates: [l.lon, l.lat] },
        });
    });
  return { type: 'FeatureCollection', features };
}
/** Normalised importance 0..1 from route visits (log scale), per place. */
export function importance(places: readonly Place[], weightOf: (p: Place) => number): Map<string, number> {
  const w = places.map(p => Math.max(0, weightOf(p))),
    max = Math.max(1, ...w),
    out = new Map<string, number>();
  places.forEach((p, i) => out.set(p.id, Math.log10(1 + w[i]!) / Math.log10(1 + max)));
  return out;
}
/** English words the map shortens before cutting a name (the sheet keeps the full name). */
const EN_SHORT: [RegExp, string][] = [
  [/\s+Intersection$/i, ''],
  [/\bElementary School\b/g, 'Elem.'],
  [/\bJunior High School\b/g, 'Jr. High'],
  [/\bSenior High School\b/g, 'High'],
  [/\bEntrance\b/g, 'Ent.'],
  [/\bStation\b/g, 'Sta.'],
];
/**
 * Short map text. English drops a trailing parenthetical, shortens common words and is cut at 24 characters on a word (never ending on
 * "&" or "and"). Chinese keeps its bracket (it often tells two nearby stops apart: 幼華高中(大業) and 幼華高中(北投) are 84 m apart) and
 * is cut at 12 characters. The sheet keeps the full name.
 */
export function labelText(p: Pick<Place, 'name' | 'nameEn'>, lang: Lang): string {
  if (lang !== 'en') {
    const zh = [...p.name];
    if (zh.length <= 12) return p.name;
    // Keep the bracket closed: cut the part before a short one (行政院新莊聯合…(榮華)), inside a long one (關渡國小(臺北城市…)).
    const m = /([（(])([^)）]*)([)）])$/.exec(p.name);
    if (!m) return zh.slice(0, 11).join('') + '…';
    const tail = [...m[0]],
      base = [...p.name.slice(0, m.index)];
    if (tail.length <= 6) return base.slice(0, Math.max(4, 11 - tail.length)).join('') + '…' + tail.join('');
    const b = base.slice(0, 8);
    return b.join('') + m[1] + [...m[2]!].slice(0, Math.max(2, 9 - b.length)).join('') + '…' + m[3];
  }
  let en = (p.nameEn ?? p.name).replace(/\s*[（(][^)）]*[)）]\s*$/, '').trim() || p.name;
  for (const [re, to] of EN_SHORT) en = en.replace(re, to).trim();
  if (en.length <= 24) return en;
  let cut = en.slice(0, 23);
  const space = cut.lastIndexOf(' ');
  if (space >= 12) cut = cut.slice(0, space);
  // Never end on a joining word or mark ("University of…", "Sec. 6,…").
  for (let prev = ''; prev !== cut;) {
    prev = cut;
    cut = cut.replace(/(?:[\s,/&-]+|\s+(?:and|of|the|for|in|at|to))+$/i, '');
  }
  return cut + '…';
}
