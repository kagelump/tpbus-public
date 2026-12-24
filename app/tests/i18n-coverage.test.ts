// Every user-facing string has Traditional Chinese and English (AGENTS.md, "Bilingual UI"). The app keeps no message catalog: copy
// is written inline, the two languages side by side, through `tr(lang, zh, en)` or a handful of equivalent shapes (below). This scan
// parses every source file and fails on (1) Chinese text with no English beside it, (2) Chinese inside the English side of `tr`, an
// empty side of `tr`, and (3) English-only text written straight into a visible or spoken DOM property. Source data (stop and route
// names, feed text the app matches on) is not UI copy: it is listed in `DATA` below, each with its reason, so a new hard-coded string
// cannot hide in a file that already has some. Known hole: a Chinese literal beside any Latin literal reads as a pair, so
// `toast('已複製', 'info')` passes (telling 'info' from 'north' needs more than syntax).
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { parseAst } from 'vite';
import { describe, expect, it } from 'vitest';
import { SUPPORTED_LANGS, nameFor } from '../src/core/i18n';

const SRC = fileURLToPath(new URL('../src', import.meta.url));
const CJK = /[\u3400-\u9fff\uf900-\ufaff\u3000-\u303f\uff01-\uff60]/;

/**
 * Chinese literals that are not UI copy, by file. Each is source data the app matches or ships, a dev-only screen, or a simulation
 * fixture. Keep the reason; a literal not listed here must be bilingual.
 */
const DATA: Record<string, { reason: string; texts?: readonly string[] }> = {
  // Route-name rules: the feed's Chinese route names, matched or rewritten to their short form.
  'core/short-name.ts': {
    reason: 'matches source route names',
    texts: ['307西藏三民', '貓空左線(動物園)', '貓空左線(指南宮)', '內科專車', '南軟', '兒樂', '觀光'],
  },
  'core/former-routes.ts': {
    reason: 'source route names of renamed routes, each with its English name',
    texts: ['紅32', '232副', '綠16', '棕9', '綠1'],
  },
  'core/operator-name.ts': {
    reason: 'source operator names (each with its English name), the district-office ending and the mark between joint operators',
  },
  'core/pass-by.ts': { reason: 'the feed’s mark on points buses only drive past', texts: ['虛擬站'] },
  'core/search.ts': {
    reason: 'search folds 臺 to 台 and 火車站 to 車站 before matching',
    texts: ['台', '車站'],
  },
  'core/metro-station.ts': {
    reason: 'MRT station search folds 臺 to 台 and 火車站 to 車站, and finds the airport terminals’ source names by the name people say',
    texts: ['台', '車站', '機場第', '桃園', '桃園國際'],
  },
  'app/place-data.ts': { reason: 'place search tries both words for a train station', texts: ['車站', '火車站'] },
  'core/ty-eta.ts': {
    reason: 'Taoyuan bus site status text the app matches on (each becomes a status code; never shown as written)',
    texts: ['進站中', '即將進站', '尚未發車', '末班已過', '末班駛離', '今日未營運'],
  },
  'core/tb-eta.ts': {
    reason: 'TaiwanBus site status text the app matches on (each becomes a status code; never shown as written)',
    texts: ['進站中', '即將進站', '尚未發車', '末班車駛離', '末班駛離', '末班已過', '今日未營運'],
  },
  'core/places/addrpack.ts': { reason: 'house-number prefixes and 之 as written in address data', texts: ['臨', '建', '之'] },
  'core/places/place-search.ts': {
    reason: 'address queries: section numerals and 段, 號 as street names and house numbers write them',
    texts: ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十', '$1號', '段'],
  },
  'core/places/short-names.ts': {
    reason: 'what people write for the main hospitals and universities: place search matches it, and shows the full name',
    texts: [
      '榮總',
      '臺北榮總',
      '北榮',
      '三總',
      '三總內湖',
      '內湖三總',
      '三總$1',
      '$1三總',
      '淡水馬偕',
      '部立臺北醫院',
      '署立臺北醫院',
      '臺大醫院',
      '$1醫院',
      '慈濟醫院',
      '臺北慈濟',
      '新店慈濟',
      '北醫',
      '北醫附醫',
      '師大',
      '臺師大',
      '國北教大',
      '北教大',
      '北藝大',
      '北大',
      '北商大',
      '$1科大',
      '臺藝大',
      '北護',
      '國北護',
      '淡大',
      '文大',
      '台',
      '臺',
    ],
  },
  'core/route-keys.ts': {
    reason: 'keypad families match the feed’s Chinese route-name prefixes and corridor names (shown as source names)',
    texts: [
      '紅',
      '藍',
      '綠',
      '棕',
      '橘',
      '小',
      '民權',
      '民生',
      '南京',
      '忠孝',
      '仁愛',
      '信義',
      '和平',
      '重慶',
      '承德',
      '中山',
      '松江新生',
      '復興',
      '敦化',
      '內湖',
      '基隆路',
      '羅斯福路',
      '北環',
      '東環',
      '南環',
      '幹線',
    ],
  },
  'app/places-bench.ts': {
    reason: 'place-search bench builds only (VITE_PLACES_BENCH): sample queries timed on a device, logged, never shown',
    texts: [
      '中山',
      '中正路',
      '北車',
      '台北市大安區羅斯福路四段1號',
      '台北車站',
      '台南市永康區中正路100號',
      '台南火車站',
      '台大',
      '墾丁大街',
      '新竹',
      '松菸',
      '桃園中壢中正路',
      '礁溪德陽路',
      '羅東夜市',
      '逢甲大學附近',
      '重慶南路一段122號',
      '新北市板橋區文化路一段188號',
      '鼎泰豐',
    ],
  },
  'app/bootstrap.ts': { reason: 'dev-only `__demo` hook selects a stop by its source name', texts: ['信義敦化路口'] },
};

type Node = { type: string; start: number; end: number; [k: string]: unknown };
const isNode = (v: unknown): v is Node => !!v && typeof v === 'object' && typeof (v as Node).type === 'string';

function* files(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) yield* files(path);
    else if (/\.m?ts$/.test(name) && !name.endsWith('.d.ts') && !name.endsWith('.d.mts')) yield path;
  }
}

/** The text pieces of a string or template literal. */
function texts(n: Node): string[] | null {
  if (n.type === 'Literal' && typeof n.value === 'string') return [n.value];
  if (n.type === 'TemplateLiteral') return (n.quasis as Node[]).map(q => (q.value as { cooked: string }).cooked ?? '');
  return null;
}
const unwrap = (n: Node): Node =>
  ['TSAsExpression', 'TSSatisfiesExpression', 'TSNonNullExpression', 'ParenthesizedExpression'].includes(n.type)
    ? unwrap(n.expression as Node)
    : n;
const nameOf = (n: Node | undefined): string | null => {
  if (!n) return null;
  if (n.type === 'Identifier') return n.name as string;
  if (n.type === 'Literal' && typeof n.value === 'string') return n.value;
  if (n.type === 'MemberExpression' && !n.computed) return nameOf(n.property as Node);
  return null;
};
/** An English-side partner literal: has Latin letters or digits and no Chinese. Bare punctuation does not count. */
const english = (n: Node | undefined): boolean => {
  const t = n && texts(unwrap(n));
  return !!t && !t.some(s => CJK.test(s)) && /[A-Za-z0-9]/.test(t.join(''));
};
const hasCjk = (n: Node): boolean => {
  let found = false;
  walk(n, [], m => {
    const t = texts(m);
    if (t?.some(s => CJK.test(s))) found = true;
  });
  return found;
};

/** The values an expression can take: through non-language conditionals and `||` / `??` / `&&`. */
function branches(n: Node, src: string): Node[] {
  // A language conditional is a zh/en pair unless neither side has Chinese (`isEn ? 'Open' : 'Closed'`): then both are English-only.
  if (
    n.type === 'ConditionalExpression' &&
    (!LANG_TEST.test(src.slice((n.test as Node).start, (n.test as Node).end)) ||
      !(hasCjk(n.consequent as Node) || hasCjk(n.alternate as Node)))
  )
    return [...branches(unwrap(n.consequent as Node), src), ...branches(unwrap(n.alternate as Node), src)];
  if (n.type === 'LogicalExpression') return [...branches(unwrap(n.left as Node), src), ...branches(unwrap(n.right as Node), src)];
  return [n];
}

function walk(n: Node, stack: Node[], visit: (n: Node, stack: Node[]) => void): void {
  visit(n, stack);
  stack.push(n);
  for (const [k, v] of Object.entries(n)) {
    if (k === 'parent') continue;
    if (Array.isArray(v)) for (const c of v) isNode(c) && walk(c, stack, visit);
    else if (isNode(v)) walk(v, stack, visit);
  }
  stack.pop();
}

const SCOPES = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression', 'ClassBody', 'Program']);
/** A test that picks a language: `lang === 'en'`, `uiLang() !== 'zh-Hant'`, `isEn`. */
const LANG_TEST = /'en'|'zh-Hant'|\bisEn\b/;
const isTr = (n: Node) => n.type === 'CallExpression' && nameOf(n.callee as Node) === 'tr';

/** Whether a Chinese literal (or, with `englishSide`, an English one) is one side of a zh/en pair. */
function localized(
  lit: Node,
  stack: readonly Node[],
  src: string,
  identifiers: ReadonlyMap<string, number[]>,
  englishSide = false,
): boolean {
  let child = lit;
  for (let i = stack.length - 1; i >= 0; i--) {
    const p = stack[i]!;
    // tr(lang, zh, en): the Chinese side (or, for English text, the English side).
    if (isTr(p) && (p.arguments as Node[])[englishSide ? 2 : 1] === child) return true;
    // lang === 'en' ? en : zh
    // …with Chinese on one side only, so a Chinese word cannot hide in the English branch.
    if (
      p.type === 'ConditionalExpression' &&
      child !== p.test &&
      LANG_TEST.test(src.slice((p.test as Node).start, (p.test as Node).end)) &&
      !(hasCjk(p.consequent as Node) && hasCjk(p.alternate as Node))
    )
      return true;
    // A zh/en pair side by side: f('中文', 'English'), ['中文', 'English'].
    const list =
      p.type === 'CallExpression' || p.type === 'NewExpression'
        ? (p.arguments as Node[])
        : p.type === 'ArrayExpression'
          ? (p.elements as Node[])
          : null;
    // Only the literal's own slot: a wrapper call's later argument does not vouch for Chinese nested deeper inside.
    if (list && unwrap(child) === lit) {
      const at = list.indexOf(child);
      if (at >= 0 && (englishSide ? at > 0 && !!list[at - 1] && hasCjk(list[at - 1]!) : english(list[at + 1]))) return true;
    }
    // { zh: …, en: … } and { name: …, nameEn: … }.
    if (p.type === 'Property' && p.value === child) {
      const key = nameOf(p.key as Node);
      const obj = stack[i - 1];
      const keys = new Set(obj?.type === 'ObjectExpression' ? (obj.properties as Node[]).map(q => nameOf(q.key as Node)) : []);
      if (key && (englishSide ? /En$|^en$/.test(key) : keys.has(`${key}En`) || (key === 'zh' && keys.has('en')))) return true;
    }
    // const NOTE = '中文' beside NOTE_EN / noteEn; parts.push('中文') beside partsEn.
    let bound: string | null = null;
    if (p.type === 'VariableDeclarator' && p.init === child) bound = nameOf(p.id as Node);
    if (p.type === 'PropertyDefinition' && p.value === child) bound = nameOf(p.key as Node);
    if (p.type === 'AssignmentExpression' && p.right === child) bound = nameOf(p.left as Node);
    if (p.type === 'CallExpression' && (p.callee as Node).type === 'MemberExpression')
      bound = nameOf(((p.callee as Node).object as Node) ?? undefined);
    if (bound && englishSide && /(En|_EN)$/.test(bound)) return true;
    // The partner must be in the same function (or class, or module top level), not anywhere in the file.
    const scope = [...stack].reverse().find(a => SCOPES.has(a.type)) ?? stack[0]!;
    const near = (b: string) => (identifiers.get(b) ?? []).some(at => at >= scope.start && at < scope.end);
    if (bound && [`${bound}En`, `${bound}_EN`, bound.replace(/Zh$/, 'En')].some(b => b !== bound && near(b))) return true;
    child = p;
  }
  return false;
}

/** DOM properties a person sees or hears. English written straight into one is copy that skipped `tr`. */
const VISIBLE_PROPS = new Set(['textContent', 'innerText', 'title', 'placeholder', 'ariaLabel', 'alt']);
const VISIBLE_ATTRS = new Set(['aria-label', 'title', 'placeholder', 'alt', 'aria-description', 'aria-roledescription']);
/** Names shown as they are in both languages. */
const PROPER_NAMES = new Set(['OpenStreetMap contributors', 'OpenFreeMap']);
/** The map's tile-credit line, kept verbatim as the tile provider's index gives it (licence attribution, not app copy). */
const HTML_CREDITS = new Set(['data/base-style.ts']);
/** Dev-only screens (Developer options page, perf, simulation) are English by design. */
const DEV_ONLY = [/^ui\/debug\.ts$/, /^ui\/dev-reload\.ts$/, /^ui\/load-hud\.ts$/, /^sim\//, /^perf/, /^measurement\//];

interface Finding {
  file: string;
  line: number;
  text: string;
  why: string;
}

function scan(): { findings: Finding[]; unusedData: string[] } {
  const findings: Finding[] = [];
  const usedData = new Set<string>();
  for (const path of files(SRC)) {
    const file = relative(SRC, path).split('\\').join('/');
    const src = readFileSync(path, 'utf8');
    const ast = parseAst(src, { lang: 'ts' }) as unknown as Node;
    const identifiers = new Map<string, number[]>();
    walk(ast, [], n => {
      if (n.type === 'Identifier') identifiers.set(n.name as string, [...(identifiers.get(n.name as string) ?? []), n.start]);
    });
    const lineOf = (pos: number) => src.slice(0, pos).split('\n').length;
    const data = DATA[file];
    const devOnly = DEV_ONLY.some(r => r.test(file));
    const add = (n: Node, text: string, why: string) => findings.push({ file, line: lineOf(n.start), text: text.slice(0, 60), why });
    walk(ast, [], (n, stack) => {
      // (2) tr's two sides.
      if (isTr(n)) {
        const [, , en] = n.arguments as Node[];
        if (en && hasCjk(en)) add(n, src.slice(en.start, en.end), 'Chinese in the English side of tr()');
        // Chinese may leave out a word English needs (`tr(lang, '', 'at ')`); English is never empty.
        const e = en && unwrap(en);
        const t = e && texts(e);
        if (t && !t.join('').trim() && !(e.type === 'TemplateLiteral' && (e.expressions as Node[]).length))
          add(n, src.slice(n.start, n.end), 'empty English side of tr()');
      }
      // (1) Chinese with no English beside it.
      const t = texts(n);
      if (!devOnly && t?.some(s => CJK.test(s))) {
        const text = t.join('…');
        if (data && (!data.texts || data.texts.some(d => t.some(s => s.includes(d))))) {
          for (const d of data.texts ?? []) if (t.some(s => s.includes(d))) usedData.add(`${file}: ${d}`);
          if (!data.texts) usedData.add(`${file}: *`);
          return;
        }
        if (!localized(n, stack, src, identifiers)) add(n, text, 'Chinese with no English beside it');
      }
      // (3) English-only text written into a visible DOM property or attribute.
      if (devOnly) return;
      let target: string | null = null;
      let value: Node | undefined;
      if (n.type === 'AssignmentExpression' && (n.left as Node).type === 'MemberExpression') {
        const prop = nameOf(n.left as Node);
        if (prop && VISIBLE_PROPS.has(prop)) [target, value] = [prop, n.right as Node];
      }
      if (n.type === 'CallExpression' && nameOf(n.callee as Node) === 'setAttribute') {
        const [attr, v] = n.arguments as Node[];
        const a = attr && texts(attr)?.join('');
        if (a && VISIBLE_ATTRS.has(a)) [target, value] = [a, v];
      }
      // Through `a ? 'Open' : 'Closed'` and `x || 'Close'` too; a language conditional with Chinese on a side is a pair, checked above.
      for (const leaf of value ? branches(unwrap(value), src) : []) {
        const vt = texts(leaf);
        if (target && vt && /[A-Za-z]{2}/.test(vt.join('')) && !vt.some(s => CJK.test(s))) add(n, vt.join('…'), `English-only ${target}`);
      }
      // …and into an HTML template: aria-label="Close", <b>Close</b>. The English side of a pair is fine; so are proper names.
      if (t && !HTML_CREDITS.has(file) && !t.some(s => CJK.test(s)) && !localized(n, stack, src, identifiers, true)) {
        for (const s of t) {
          for (const m of s.matchAll(/\b(aria-label|title|placeholder|alt)="([^"]*)"/g))
            if (/[A-Za-z]{2}/.test(m[2]!)) add(n, m[0], 'English-only attribute in HTML');
          for (const m of s.matchAll(/>([^<>]*[A-Za-z]{2}[^<>]*)</g))
            if (!PROPER_NAMES.has(m[1]!.trim())) add(n, m[1]!.trim(), 'English-only text in HTML');
        }
      }
    });
  }
  const unusedData = Object.entries(DATA).flatMap(([file, d]) =>
    (d.texts ?? ['*']).map(t => `${file}: ${t}`).filter(k => !usedData.has(k)),
  );
  return { findings, unusedData };
}

describe('bilingual UI copy', () => {
  const { findings, unusedData } = scan();
  it('every Chinese UI string has English beside it, and tr() has both sides', () => {
    expect(findings.map(f => `${f.file}:${f.line} ${f.why}: ${f.text}`)).toEqual([]);
  });
  it('the source-data list names only literals that still exist', () => {
    expect(unusedData).toEqual([]);
  });
});

// Stop and route names come from the feeds: Chinese always, English where the source supplies it (AGENTS.md). The display rule is
// `nameFor` (English when present, else the Chinese source name), so no name the app ships can show empty in either language.
describe('shipped stop and route names', () => {
  const seed = JSON.parse(
    gunzipSync(readFileSync(fileURLToPath(new URL('../public/seed-static.json.gz', import.meta.url)))).toString(),
  ) as {
    locations: Record<string, { name: string; nameEn?: string; address?: string }>;
    routes: Record<
      string,
      { name: string; nameEn?: string; departure?: string; departureEn?: string; destination?: string; destinationEn?: string }
    >;
  };
  const locations = Object.values(seed.locations);
  const routes = Object.values(seed.routes);
  it('every stop and route name shows in both languages', () => {
    const empty: string[] = [];
    for (const lang of SUPPORTED_LANGS) {
      for (const l of locations) if (!nameFor(lang, l.name, l.nameEn).trim()) empty.push(`${lang} stop ${JSON.stringify(l)}`);
      for (const r of routes)
        for (const [zh, en] of [
          [r.name, r.nameEn],
          [r.departure ?? '', r.departureEn],
          [r.destination ?? '', r.destinationEn],
        ] as const)
          if (!nameFor(lang, zh, en).trim()) empty.push(`${lang} route ${r.name}`);
    }
    expect(empty).toEqual([]);
  });
  // Han characters only: a few source English names carry full-width punctuation (`　`, `（`), which reads fine.
  it('source English never carries Chinese characters', () => {
    const HAN = /[\u3400-\u9fff\uf900-\ufaff]/;
    const mixed = [
      ...locations.filter(l => HAN.test(l.nameEn ?? '')).map(l => l.nameEn),
      ...routes.flatMap(r => [r.nameEn, r.departureEn, r.destinationEn]).filter(s => HAN.test(s ?? '')),
    ];
    expect(mixed).toEqual([]);
  });
});
