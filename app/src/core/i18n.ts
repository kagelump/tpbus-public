// Locale resolution and storage (issue #9). Traditional Chinese is the default; the browser's
// preferred language is used only when the person has not chosen explicitly. Choosing a language
// is a display preference, never part of the saved stops or the source data identity.
export type Lang = 'zh-Hant' | 'en';
export const DEFAULT_LANG: Lang = 'zh-Hant';
export const SUPPORTED_LANGS: readonly Lang[] = ['zh-Hant', 'en'];
export const LOCALE_STORAGE_KEY = 'tpbus.locale.v1';

export interface LocaleStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** Accept exact values and ordinary browser tags (`en-US`, `zh-TW`, `zh-Hant-TW`). */
export function normalizeLang(v: unknown): Lang | null {
  if (typeof v !== 'string') return null;
  const s = v.trim().toLowerCase().replace(/_/g, '-');
  if (!s) return null;
  if (s === 'en' || s.startsWith('en-')) return 'en';
  if (s === 'zh' || s === 'zh-hant' || s.startsWith('zh-hant-') || s.startsWith('zh-tw') || s.startsWith('zh-hk') || s.startsWith('zh-mo'))
    return 'zh-Hant';
  // Android/iOS may report a bare or region-neutral Chinese tag; the app is Traditional Chinese.
  if (s.startsWith('zh-')) return 'zh-Hant';
  return null;
}
export function isLang(v: unknown): v is Lang {
  return v === 'zh-Hant' || v === 'en';
}

/** Explicit choice wins; otherwise the first supported browser language; otherwise Traditional Chinese. */
export function resolveLang(stored: string | null | undefined, browserLanguages: readonly string[] | undefined): Lang {
  const explicit = normalizeLang(stored);
  if (explicit) return explicit;
  for (const raw of browserLanguages ?? []) {
    const l = normalizeLang(raw);
    if (l) return l;
  }
  return DEFAULT_LANG;
}
export function readLang(storage: LocaleStorage | null | undefined): Lang | null {
  if (!storage) return null;
  try {
    return normalizeLang(storage.getItem(LOCALE_STORAGE_KEY));
  } catch {
    return null;
  }
}
export function writeLang(storage: LocaleStorage | null | undefined, lang: Lang): void {
  if (!storage) return;
  try {
    storage.setItem(LOCALE_STORAGE_KEY, lang);
  } catch {
    /* private mode / quota: keep this session's choice */
  }
}

/** Tiny inline message picker for core models and renderers. */
export const tr = (lang: Lang, zh: string, en: string): string => (lang === 'en' ? en : zh);
/**
 * A feed's English name, tidied. Some stops and places are romanised in lower case ("air force headquarters", "futai Park"): a name whose
 * first word is all lower case gets a capital on every word but a joining one inside it ("Bank of Taiwan"). "iBus" and a
 * destination given as "to Neihu" stay as they are.
 */
export function englishName(en?: string | null): string {
  const e = (en ?? '').trim();
  if (!/^(?!to )\p{Ll}+(?!\p{L})/u.test(e)) return e;
  return e.replace(/[\p{L}\p{M}\d'’]+/gu, (w, at: number) =>
    at && /^(?:and|at|by|in|of|on|the|to)$/.test(w) ? w : w[0]!.toUpperCase() + w.slice(1),
  );
}
/** Source English where supplied, with the Chinese source value as a safe fallback. */
export function nameFor(lang: Lang, zh: string, en?: string | null): string {
  return (lang === 'en' && englishName(en)) || zh;
}
/**
 * A route's name as every surface shows it (search rows, cards, pills, badges, route detail): `nameFor`, with the feed's English branch
 * set off from the number ("307Xizang Sanmin" → "307 Xizang Sanmin", "R3Shuttle" → "R3 Shuttle"). A letter code stays on ("261B", "606CB").
 */
export const routeNameText = (lang: Lang, zh: string, en?: string | null): string =>
  nameFor(lang, zh, en).replace(/^([A-Z]{0,2}\d+)(?=[A-Z][a-z])/, '$1 ');
/** A route name too long for the badge, which is built for numbers: its code (the first word) runs past six characters ("Linkou–…"), or
 * the whole name past twelve ("307 Xizang Sanmin"); not a short number with a word after it ("232 Express", "R3 Shuttle"). */
export const longRouteName = (name: string): boolean => name.length > 12 || /^\S{7,}/.test(name);
const MONTHS_EN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** A calendar date in Taipei time (UTC+8): `2026年11月30日` / `30 Nov 2026`. Empty for an invalid time. */
export function formatTaipeiDate(ms: number, lang: Lang): string {
  if (!Number.isFinite(ms)) return '';
  const d = new Date(ms + 8 * 3600_000);
  const year = d.getUTCFullYear(),
    month = d.getUTCMonth(),
    day = d.getUTCDate();
  return tr(lang, `${year}年${month + 1}月${day}日`, `${day} ${MONTHS_EN[month]} ${year}`);
}
export const htmlLang = (lang: Lang): string => (lang === 'en' ? 'en' : 'zh-Hant');

export const reportButtonLabel = (lang: Lang) => tr(lang, '回報問題', 'Report a problem');
