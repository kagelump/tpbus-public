// Taipei's 幹線 (trunk) routes replaced numbered routes, and many riders still know them by the old number (敦化幹線 was 285). The feed
// names a trunk without it, so the old numbers are kept here, as the city's route list writes them (臺北市公車動態資訊 路線查詢,
// https://atis.taipei.gov.tw/aspx/businfomation/roadname_roadline.aspx?line=0, read 2026-12-02: 敦化幹線(原285)). Search and the bus
// route keypad read a former number as another name for its trunk, and the result says so (原285 / formerly 285). Pure: no DOM, no map.
//
// A former number can still be a route of its own (232 runs; 忠孝幹線 replaced 232副): both are found, the route itself first.
import type { Lang } from './i18n';

export interface FormerNumber {
  /** As the city writes it (285, 紅32, 232副). */
  zh: string;
  /** As the feed's English names write that kind of label (R32, G16, BR9, 232Sub). */
  en: string;
}

const n = (zh: string, en: string = zh): FormerNumber => ({ zh, en });

/** Trunk name (as the Taipei feed names it) -> its former number. */
export const TRUNK_FORMER_NUMBERS: Readonly<Record<string, FormerNumber>> = {
  中山幹線: n('220'),
  仁愛幹線: n('263'),
  內湖幹線: n('287'),
  北環幹線: n('620'),
  民生幹線: n('518'),
  民權幹線: n('紅32', 'R32'),
  和平幹線: n('15'),
  忠孝幹線: n('232副', '232Sub'),
  承德幹線: n('266'),
  東環幹線: n('綠16', 'G16'),
  松江新生幹線: n('642'),
  信義幹線: n('588'),
  南京幹線: n('棕9', 'BR9'),
  南環幹線: n('綠1', 'G1'),
  重慶幹線: n('601'),
  基隆路幹線: n('650'),
  復興幹線: n('74'),
  敦化幹線: n('285'),
  羅斯福路幹線: n('236'),
};

/** A Taipei route's former number, or null. Taipei only: the names come from Taipei's list, and New Taipei ids never join Taipei's. */
export function formerNumber(route: { id: string; name: string }): FormerNumber | null {
  return route.id.startsWith('tpe:') ? (TRUNK_FORMER_NUMBERS[route.name] ?? null) : null;
}

/** The former number in one language's labels. */
export const formerLabel = (f: FormerNumber, lang: Lang): string => (lang === 'en' ? f.en : f.zh);

/** The note a result carries: 原285 / formerly 285. */
export const formerNote = (f: FormerNumber, lang: Lang): string => (lang === 'en' ? `formerly ${f.en}` : `原${f.zh}`);
