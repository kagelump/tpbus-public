// The short names people write for the main hospitals and universities of Greater Taipei, where OSM lists none: 榮總, 師大, 三總. Most are
// ones that bus stops carry (榮總, 師大, 三總內湖站, 臺大醫院, 中興醫院, 北藝大, 國北教大, 慈濟醫院) or that the press lists (臺師大, 臺藝大,
// 北醫, 淡大: city.gvm.com.tw/article/132168); the others are common use. They are aliases from the moment the file is read, so search ranks
// them as it does OSM's own.

/** Full names (臺 for 台) and what they are called; `$1` as in String.replace. Whole names only: not a hospital's lockers or bus stop. */
const SHORT: [RegExp, string[]][] = [
  [/^臺北榮民總醫院$/u, ['榮總', '臺北榮總', '北榮']],
  [/^三軍總醫院$/u, ['三總', '三總內湖', '內湖三總']],
  [/^三軍總醫院(松山|北投)分院$/u, ['三總$1', '$1三總', '$1醫院']],
  [/^馬偕醫院淡水院區$/u, ['淡水馬偕']],
  [/^衛生福利部臺北醫院$/u, ['部立臺北醫院', '署立臺北醫院']],
  [/^國立臺灣大學醫學院附設醫院$/u, ['臺大醫院']],
  // Taipei City Hospital's branches were hospitals of their own: 中興院區 is 中興醫院 to the bus stop before it.
  [/^臺北市立聯合醫院(?:..)*?(..)院[區址]$/u, ['$1醫院']],
  [/^佛教慈濟綜合醫院臺北院區$/u, ['慈濟醫院', '臺北慈濟', '新店慈濟']],
  [/^臺北醫學大學$/u, ['北醫']],
  [/^臺北醫學大學附設醫院$/u, ['北醫附醫']],
  [/^國立臺灣師範大學(?:和平校區)?$/u, ['師大', '臺師大']],
  [/^國立臺北教育大學$/u, ['國北教大', '北教大']],
  [/^國立臺北藝術大學$/u, ['北藝大']],
  [/^國立臺灣藝術大學$/u, ['臺藝大']],
  [/^(?:國立)?臺北護理健康大學$/u, ['北護', '國北護']],
  [/^國立臺北大學$/u, ['北大']],
  [/^國立臺北商業大學$/u, ['北商大']],
  [/^(?:國立)?(.+)科技大學$/u, ['$1科大']],
  [/^淡江大學$/u, ['淡大']],
  [/^中國文化大學$/u, ['文大']],
];

/** `aliases` (`;`-joined) with the short names of `name` that are not in it. */
export function withShortNames(name: string, aliases: string): string {
  // Nearly every place ends otherwise, and is done here.
  if (!/[院學區址]$/u.test(name)) return aliases;
  const full = name.replaceAll('台', '臺');
  const rule = SHORT.find(([re]) => re.test(full));
  if (!rule) return aliases;
  const have = aliases ? aliases.split(';') : [];
  return [...have, ...rule[1].map(s => full.replace(rule[0], s)).filter(s => !have.includes(s))].join(';');
}
