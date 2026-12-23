// Repairs the English names the bus feeds publish, once, where an index is built (data/static-index.ts mergeSources, on every refresh and
// in the seed build): placeholders ("EStopName", "xx"), names cut at the feed's column width, words run together
// ("TaipeiMainSta.(Chengde)") and stray marks. Screens read the names as they stand. Chinese names, which stops are matched on, are never
// touched. Pure apart from the index given to `repairEnglishNames`.
import type { RouteVisit, StaticIndex } from '../core/types';
import { isPassBy } from '../core/pass-by';

/** The words of a stop's kind. One of them stuck to the word before it marks a name that lost its spaces. */
const KIND =
  'Sta\\.|Station|Rd\\.|Road|St\\.|Street|Sec\\.|Dist\\.|Blvd\\.|Boulevard|Jr\\.|Junior|Senior|Elementary|High|School|Intersection|Entrance|Main|Village|Community|Park|Temple|Bridge|Market|Hospital|Building|Cemetery|Hall|Center|Centre|Parking|Office|Museum|Library|Police|Housing|University|College|Bureau|Rd|City|Council|Campus|Overlook|Waterfall|Tunnel|Bay|Hostel|Theater|Club|Institute|Branch|Wetland';
const GLUED = new RegExp(`\\p{Ll}(?:${KIND})(?!\\p{Ll})`, 'u');
const BEFORE_KIND = new RegExp(`(\\p{Ll})(?=(?:${KIND})(?!\\p{Ll}))`, 'gu');

/** One English name with its spacing and marks put right. Its words are never changed. */
export function tidyEnglish(raw: string): string {
  let s = raw
    .replace(/&#39;|&apos;|[`´]/g, "'")
    .replace(/(\p{L})‘/gu, "$1'") // not a leading mark, which is a sound in some names ("‘Syabutay")
    .replace(/&amp;/g, '&')
    .replace(/&#160;|&nbsp;/g, ' ')
    .replace(/&quot;/g, '')
    .replace(/[【】]/g, ' ')
    .replace(/ *[，、] */g, ', ')
    .normalize('NFKC') // full-width brackets, "&" and spaces
    .replace(/\?+/g, ' '); // a character the feed could not encode, always a space
  if (GLUED.test(s)) {
    if (!/\s/.test(s.replace(/\(.*/, '')))
      s = s
        .replace(/(\p{Lu}{3,})(?=\p{Lu}\p{Ll})/gu, '$1 ') // "MRTZhuwei", "TCUHZhongxin"
        .replace(/(\p{Ll}|\.)(of|and)(?=\p{Lu})/gu, '$1 $2 ')
        .replace(/(\p{Ll})(?=\p{Lu}|\d)/gu, '$1 ')
        .replace(/\b(Ma?c) (?=\p{Lu}\p{Ll})/gu, '$1'); // MacArthur
    s = s.replace(BEFORE_KIND, '$1 ');
  }
  return s
    .replace(/([\p{Ll}\d]\.)(?=\p{Lu}\p{Ll})/gu, '$1 ') // "St.Entrance"
    .replace(/(\p{Ll})(?=(?:[NESW]\.\s?(?:Rd|St)\.|\d+(?:st|nd|rd|th)\b))/gu, '$1 ') // "MinshengW.Rd.", "Fuxing1st"
    .replace(/(\b[NESW]\.)(?=(?:Rd|St)\.)/g, '$1 ')
    .replace(/\b(?!Blvd|Dist|Intl)(\p{L}{4,})\.(?= (?:St|Rd|Sec|Ln)\.)/gu, '$1') // "Chongan. St."
    .replace(/(\S)\(/g, '$1 (')
    .replace(/(\([^()]*\))(?=[\p{L}\d])/gu, '$1 ')
    .replace(/([\p{Ll}.]) ?& ?(?=\p{Lu}\p{Ll})/gu, '$1 & ')
    .replace(/\( +/g, '(')
    .replace(/ +\)/g, ')')
    .replace(/\((\([^()]*\))\)/g, '$1') // "((MRT Caoya Station))"
    .replace(/^\(([^()]+\([^()]*\))\)$/, '$1') // "(Caolin (Fude Temple))"
    .replace(/(\p{Ll}{3}s')(?=\p{Lu}\p{Ll})/gu, '$1 ') // "Childrens‘Home"
    .replace(/\s+/g, ' ')
    .trim();
}

/** How many more brackets `s` opens than it closes. */
const unclosed = (s: string): number => s.split('(').length - s.split(')').length;
/** Closes a bracket the feed left open (or drops its part, when the name is cut short there), or drops one that has no partner. */
function pairBrackets(s: string, isCut: boolean): string {
  const open = unclosed(s);
  if (open === 1) return s.startsWith('(') ? s.slice(1) : isCut ? s.slice(0, s.lastIndexOf('(')).trim() : `${s})`;
  return open === -1 && s.endsWith(')') ? s.slice(0, -1) : s;
}

/** Names of something else, by the stop's Chinese name: a bad translation, and two banks. */
const NOT_THE_STOP: Readonly<Record<string, RegExp>> = { 中華商海: /^China Sea/, 林口: /Bank/ };
/** Names the feed cuts at its width that no other row spells out. */
const WHOLE: Readonly<Record<string, string>> = {
  'National Taiwan Sport University Administrative ed': 'National Taiwan Sport University Administrative and Teaching Building',
};

/** Not a name: the feed's own field name, "xx", one letter or two ("Ne"), or a bare number where the Chinese name has none. */
const isPlaceholder = (en: string, zh: string): boolean =>
  !!NOT_THE_STOP[zh]?.test(en) ||
  /^(?:estopname|x+|\p{L})$/iu.test(en) ||
  /^\p{Lu}\p{Ll}$/u.test(en) ||
  (/^\d+$/.test(en) && !/\d/.test(zh));

const unspaced = (s: string): string => s.replace(/ /g, '');

/** The widths the feeds cut English names at. */
const CUT_AT: ReadonlySet<number> = new Set([20, 50]);
/** `whole` is `cut` with the rest of its last word. */
const completes = (whole: string, cut: string): boolean =>
  whole.length > cut.length && whole.startsWith(cut) && /^\p{L}/u.test(whole.slice(cut.length));

/** What is repaired: an index, or a bundle laid over one (core/intercity.ts), which lists its visits once. */
export type NamedIndex = Pick<StaticIndex, 'locations' | 'routes' | 'sequences'> & Partial<Pick<StaticIndex, 'visitsByLocation'>>;
type Named = { name: string; nameEn?: string };

/**
 * Repairs every stop, route and terminal name of `ix` in place. A stop with no usable English name, or one cut short, takes the name most
 * of the same-named (Chinese) stops have; with none it keeps no English, and screens show the Chinese name. `more` lends names from
 * other indexes. Running it again changes nothing.
 */
export function repairEnglishNames(ix: NamedIndex, more: readonly NamedIndex[] = []): void {
  const tidied = new Map<string, string>();
  const tidy = (en: string | undefined, zh: string): string => {
    if (!en) return '';
    let t = tidied.get(en);
    if (t === undefined) tidied.set(en, (t = tidyEnglish(en)));
    return isPlaceholder(t, zh) ? '' : t;
  };
  /** Chinese name → its English names, by how many stops' rows carry each. */
  const known = new Map<string, Map<string, number>>();
  const learn = ({ name, nameEn }: Named) => {
    const en = tidy(nameEn, name);
    if (!en || /\p{Script=Han}/u.test(en)) return;
    const m = known.get(name) ?? known.set(name, new Map()).get(name)!;
    m.set(en, (m.get(en) ?? 0) + 1);
  };
  const visitsOf = (x: NamedIndex): RouteVisit[] => Object.values(x.sequences).flat();
  const visits = visitsOf(ix);
  for (const v of visits) learn(v);
  for (const x of more) for (const v of visitsOf(x)) learn(v);
  const best = (zh: string, fits: (en: string) => boolean = () => true): string | undefined =>
    [...(known.get(zh) ?? [])].filter(([en]) => fits(en)).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]?.[0];

  const repaired = new Map<string, string | undefined>();
  const repair = (zh: string, raw: string | undefined): string | undefined => {
    const key = `${zh}\n${raw ?? ''}`;
    if (repaired.has(key)) return repaired.get(key);
    const en = tidy(raw, zh);
    const isCut = CUT_AT.has(raw?.trim().length ?? 0);
    let whole: string | undefined = en;
    if (!en) whole = isPassBy({ name: zh }) ? undefined : best(zh);
    else if (isCut)
      whole = best(zh, w => completes(w, en)) ?? (unclosed(en) === 1 ? best(zh, w => !unclosed(w)) : undefined) ?? WHOLE[en] ?? en;
    // Words run together, where another row of the stop has them all apart: "ExecutiveYuan". A space inside a word is not one.
    else if (/\p{Ll}\p{Lu}/u.test(en))
      whole = best(zh, w => unspaced(w) === unspaced(en) && !/\p{Ll}\p{Lu}| (?!of |and )\p{Ll}/u.test(w)) ?? en;
    const out = whole && pairBrackets(whole, isCut && whole === en);
    repaired.set(key, out);
    return out;
  };
  const rename = (o: Named) => {
    const en = repair(o.name, o.nameEn);
    if (en) o.nameEn = en;
    else delete o.nameEn;
  };
  for (const l of Object.values(ix.locations)) rename(l);
  for (const v of visits) rename(v);
  for (const vs of Object.values(ix.visitsByLocation ?? {})) for (const v of vs) rename(v); // the same objects, unless the index was read from JSON
  for (const r of Object.values(ix.routes)) {
    const from = repair(r.departure, r.departureEn),
      to = repair(r.destination, r.destinationEn);
    if (from) r.departureEn = from;
    else delete r.departureEn;
    if (to) r.destinationEn = to;
    else delete r.destinationEn;
    const cutRoute = CUT_AT.has(r.nameEn?.trim().length ?? 0);
    // A route named by its two ends is spelt as they are; a numbered one ("O10-1(reservation)") keeps the feed's spelling.
    if (r.nameEn && r.name.includes('-') && !/^[A-Z]{0,2}\d/.test(r.nameEn)) r.nameEn = tidyEnglish(r.nameEn);
    // It can be cut inside its last word ("Sanxia-National Taiw"), or be no name: the ends say it in full.
    const last = cutRoute ? r.nameEn!.split('-').at(-1)! : '';
    const cut = !!last && !!to && completes(to.slice(Math.max(0, to.indexOf(last))), last);
    if (r.name.includes('-') && (cut || isPlaceholder(r.nameEn ?? '', r.name))) {
      if (from && to) r.nameEn = `${from}-${to}`;
      else delete r.nameEn;
    }
  }
}
