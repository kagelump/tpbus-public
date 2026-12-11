// Route search by the names riders use (tpbus#330): the long family names shortened (內科17, 市民8, 懷恩31, 南軟中和), routes
// named by their two ends found with either end first (台北車站林口), and the number rules kept (605 first, 605 is not F151-0605).
// Labels are real Taipei / New Taipei route names; the table is query -> expected top results.
import { describe, expect, it } from 'vitest';
import { abbreviationGap, buildSearchIndex, search } from '../src/core/search';
import type { Place, Route, StaticIndex } from '../src/core/types';

const LABELS = [
  '8',
  '小8',
  '市民小巴8',
  '綠8',
  '88',
  '605',
  '605副',
  '605快',
  '605新台五',
  '6050',
  'F151-0605',
  'F151-0620',
  '內科通勤專車1',
  '內科通勤專車17',
  '內科通勤專車170',
  '內科通勤專車2',
  '內科快線1',
  '內科快線2',
  '懷恩專車S31',
  '懷恩專車S32',
  '南軟通勤專車中和線',
  '南軟通勤專車北投線',
  '南軟通勤專車雙和線',
  '通勤13',
  '北士科1',
  '安坑1線',
  '三鶯2線(原812)',
  '幸福巴士F652延伸線',
  'F652',
  '臺北觀光巴士紅線',
  '小9(台灣好行-北投竹子湖)',
  '林口-臺北車站(承德)',
  '林口-內湖科技園區',
  '林口-板橋',
  '汐止-台北101',
  '新店-汐止',
  '湯泉-十四張-大坪林',
  '中原中平路口-建國中學',
  '853跳蛙',
];
const routes: Record<string, Route> = Object.fromEntries(
  LABELS.map((name, i) => [`r${i}`, { id: `r${i}`, name, departure: '', destination: '', operator: '' }]),
);
const place = (id: string, name: string): Place => ({ id, name, nameEn: '', lat: 25, lon: 121.5, locations: [] });
const PLACES = [place('p1', '建國路'), place('p2', '北投子'), place('p3', '捷運台北101/世貿站')];
const si = buildSearchIndex({ routes, visitsByLocation: {} } as unknown as StaticIndex, PLACES);
const top = (q: string, n: number) =>
  search(si, q, 20, 'zh-Hant')
    .slice(0, n)
    .map(h => h.label);
const all = (q: string) => search(si, q, 20, 'zh-Hant').map(h => h.label);

describe('route search by the names riders use', () => {
  // [query, the first results in order]
  const TABLE: [string, string[]][] = [
    // A family name shortened: the head abbreviated, the number whole.
    ['內科17', ['內科通勤專車17']],
    ['內科通勤17', ['內科通勤專車17']],
    ['市民8', ['市民小巴8']],
    ['懷恩31', ['懷恩專車S31']],
    ['懷恩S32', ['懷恩專車S32']],
    ['南軟中和', ['南軟通勤專車中和線']],
    ['南軟北投', ['南軟通勤專車北投線']],
    ['幸福F652', ['幸福巴士F652延伸線']],
    ['台北紅線', ['臺北觀光巴士紅線']],
    // Named by its ends: either end first, an end shortened (內科 for 內湖科技園區), 臺 and 台 alike.
    ['林口台北車站', ['林口-臺北車站(承德)']],
    ['台北車站林口', ['林口-臺北車站(承德)']],
    ['林口內科', ['林口-內湖科技園區']],
    ['內科林口', ['林口-內湖科技園區']],
    ['板橋林口', ['林口-板橋']],
    ['汐止新店', ['新店-汐止']],
    ['汐止101', ['汐止-台北101']],
    ['大坪林湯泉', ['湯泉-十四張-大坪林']],
    // What already worked keeps its order: exact, then variants, then longer numbers; a whole name before its abbreviation.
    ['605', ['605', '605副', '605快', '605新台五', '6050']],
    ['8', ['8', '小8', '綠8']],
    ['內科1', ['內科快線1', '內科通勤專車1']], // fewer characters skipped first; 17 and 170 are other numbers
    ['F151', ['F151-0605', 'F151-0620']],
    ['F652', ['F652', '幸福巴士F652延伸線']],
    ['812', ['三鶯2線(原812)']],
    ['跳蛙', ['853跳蛙']],
    ['建國路', ['建國路']],
  ];
  it.each(TABLE)('%s finds %j first', (q, expected) => {
    expect(top(q, expected.length)).toEqual(expected);
  });

  it('matches a number whole, never part of a longer one', () => {
    expect(top('內科17', 5)).toEqual(['內科通勤專車17']); // not 內科通勤專車170
    expect(all('內科2')).toEqual(['內科快線2', '內科通勤專車2']); // not 內科通勤專車17
    expect(all('605')).not.toContain('F151-0605'); // a departure time is not a route number
    expect(all('內科1')).toEqual(['內科快線1', '內科通勤專車1']);
    expect(all('8')).toContain('市民小巴8');
  });
  it('does not stretch an abbreviation too far, or read a dash inside a note or a time as two ends', () => {
    expect(all('建國路')).toEqual(['建國路']); // 中原中平路口-建國中學 skips too much
    expect(all('北投子')).toEqual(['北投子']); // 小9(台灣好行-北投竹子湖) is not named by its ends
    expect(all('0605F151')).toEqual([]);
    expect(all('內科')).not.toContain('林口-內湖科技園區'); // two characters are too few to abbreviate
  });
  it('ranks an abbreviation below a name that starts with the query and above one that only contains it', () => {
    const [first, second] = search(si, '台北101', 20, 'zh-Hant');
    expect(first).toMatchObject({ kind: 'route', label: '汐止-台北101' }); // 台北101 is one end of it
    expect(second).toMatchObject({ kind: 'place', label: '捷運台北101/世貿站' });
    const prefix = search(si, '南軟通勤', 20)[0]!.score;
    const abbreviation = search(si, '南軟中和', 20)[0]!.score;
    expect(abbreviation).toBeLessThan(prefix);
  });
});

describe('abbreviations with the nearby boost and routes first', () => {
  it('a boosted abbreviation stays below an unboosted prefix and a boosted substring below an abbreviation', () => {
    const s2 = buildSearchIndex(
      {
        routes: {
          a: { id: 'a', name: '南軟通勤專車中和線', departure: '', destination: '', operator: '' },
          b: { id: 'b', name: '南軟中和XXXXXXXXXXXXXXXXXXXXXX', departure: '', destination: '', operator: '' },
          c: { id: 'c', name: '甲南軟中和', departure: '', destination: '', operator: '' },
        },
        visitsByLocation: {},
      } as unknown as StaticIndex,
      [place('p', '南軟中和站')],
    );
    const boostAll = { routeBoost: () => 3 };
    expect(search(s2, '南軟中和', 20, 'zh-Hant', { routeBoost: id => (id === 'b' ? 0 : 3) }).map(h => h.label)).toEqual([
      '南軟中和站', // the place's prefix
      '南軟中和XXXXXXXXXXXXXXXXXXXXXX', // the longest prefix, unboosted
      '南軟通勤專車中和線', // abbreviation, boosted
      '甲南軟中和', // substring, boosted
    ]);
    const first = search(s2, '南軟中和', 20, 'zh-Hant', { ...boostAll, routesFirst: true });
    expect(first.map(h => h.kind)).toEqual(['route', 'route', 'route', 'place']);
  });
});

describe('abbreviationGap', () => {
  it('counts the key characters skipped, or -1', () => {
    expect(abbreviationGap('內科通勤專車17', '內科17')).toBe(4);
    expect(abbreviationGap('內科通勤專車17', '科17')).toBe(-1); // starts where the name starts
    expect(abbreviationGap('內科通勤專車170', '內科17')).toBe(-1);
    expect(abbreviationGap('懷恩專車s31', '懷恩31')).toBe(3);
    expect(abbreviationGap('林口內湖科技園區', '林口內科')).toBe(1);
    expect(abbreviationGap('abc', '')).toBe(-1);
    expect(abbreviationGap('𠀋𠀌x', '𠀋x')).toBe(1); // a character outside the BMP counts once
    expect(abbreviationGap('\ud840\udc0bx', '\ud840x')).toBe(-1); // never half of one
  });
});
