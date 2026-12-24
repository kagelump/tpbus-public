// Route search by the names riders use (tpbus#330): the long family names shortened (內科17, 市民8, 懷恩31, 南軟中和), routes
// named by their two ends found with either end first (台北車站林口), and the number rules kept (605 first, 605 is not F151-0605).
// Labels are real Taipei / New Taipei route names; the table is query -> expected top results.
import { describe, expect, it } from 'vitest';
import { abbreviationGap, buildSearchIndex, search } from '../src/core/search';
import { startsName } from '../src/core/search';
import { cityOf, spotEn, streetEn } from '../src/core/stop-city';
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

describe('MRT stations named with or without 捷運 and 站', () => {
  // [name, departure, destination, English departure, English destination]: real Taipei / New Taipei routes.
  const ROUTES: [string, string, string, string, string][] = [
    ['捷運新店站-坪林', '捷運新店站', '坪林', 'MRT Xindian Sta.', 'Pinglin'],
    ['林口-捷運圓山站', '林口', '捷運圓山站', 'Linkou', 'MRT Yuanshan Sta.'],
    ['捷運頂溪站-捷運頂埔站', '捷運頂溪站', '捷運頂埔站', 'MRT Dingxi Sta.', 'MRT Dingpu Sta.'],
    ['552', '金龍寺', '捷運市政府站', 'Jinlong Temple', 'MRT Taipei City Hall Sta.'],
    ['28', '大直', '市政府', 'Dazhi', 'Taipei City Hall'],
    ['542', '捷運圓山站(圓山轉運站)', '捷運中山國中站', 'MRT Yuanshan Station (Yuanshan Transfer Station)', ''],
    ['兒樂1號線', '兒童新樂園', '捷運芝山站、士林站', '', 'MRT Zhishan、Shilin Sta.'],
    ['藍7', '故宮', '捷運市政府站(信義)', 'Palace Museum', ''],
    ['999', 'Costa', '臺北車站', 'Costa', 'Taipei Main Station'],
    ['市政府-測試', '甲', '乙', '', ''],
    ['安坑6線', '輕軌雙城站', '安坑', 'LRT Shuangcheng Station', 'Ankeng'],
    ['號碼', '101', '丙', '', ''],
    ['669', '三重', '市政府', 'Sanchong', 'Taipei City Hall'],
    ['678', '汐止', '捷運市政府站', 'Xizhi', 'MRT Taipei City Hall Sta.'],
  ];
  const s3 = buildSearchIndex(
    {
      routes: Object.fromEntries(
        ROUTES.map(([name, departure, destination, departureEn, destinationEn], i) => [
          `m${i}`,
          { id: `m${i}`, name, departure, destination, departureEn, destinationEn, operator: '' },
        ]),
      ),
      visitsByLocation: {},
    } as unknown as StaticIndex,
    [place('s1', '捷運市政府站'), place('s2', '市政府'), place('s3', '捷運圓山站')],
  );
  const labels = (q: string, lang: 'zh-Hant' | 'en' = 'zh-Hant') => search(s3, q, 20, lang).map(h => h.label);

  it.each([
    ['新店坪林', '捷運新店站-坪林'],
    ['坪林新店', '捷運新店站-坪林'],
    ['圓山林口', '林口-捷運圓山站'],
    ['林口圓山', '林口-捷運圓山站'],
    ['頂埔頂溪', '捷運頂溪站-捷運頂埔站'],
    ['頂溪頂埔', '捷運頂溪站-捷運頂埔站'],
  ])('a route named by its ends finds %s with 捷運 left out, either end first', (q, route) => {
    expect(labels(q)[0]).toBe(route);
  });

  it('a query naming a terminal finds the routes that end there, after every stop and route named so', () => {
    for (const q of ['捷運市政府站', '捷運市政府', '市政府站', '市政府']) {
      const got = labels(q);
      expect(got, q).toEqual(expect.arrayContaining(['28', '552', '669']));
      const firstTerminal = got.indexOf('28');
      for (const named of ['捷運市政府站', '市政府', '市政府-測試'].filter(l => got.includes(l)))
        expect(got.indexOf(named), `${q}: ${named}`).toBeLessThan(firstTerminal);
    }
    expect(labels('圓山')).toEqual(expect.arrayContaining(['542', '林口-捷運圓山站'])); // a bracketed note is not the name
    expect(labels('芝山站')).toContain('兒樂1號線'); // two stops in one terminal
    expect(labels('士林')).toContain('兒樂1號線');
    expect(labels('台北車站')).toContain('999'); // 臺 and 台 alike
    expect(labels('雙城')).toContain('安坑6線'); // light rail like MRT
    expect(labels('Shuangcheng', 'en')).toContain('安坑6線');
  });

  it('matches a terminal whole, never part of one', () => {
    expect(labels('政府')).not.toContain('552');
    expect(labels('市政')).not.toContain('552');
    expect(labels('新店')).not.toContain('林口-捷運圓山站');
    expect(labels('捷運')).not.toContain('552'); // the prefix alone names no station
    expect(labels('Co', 'en')).not.toContain('999'); // Costa is not Co + Sta.
  });

  it('reads English terminals with or without MRT and Sta. / Station', () => {
    for (const q of ['Taipei City Hall', 'MRT Taipei City Hall', 'MRT Taipei City Hall Station', 'taipei city hall sta.'])
      expect(labels(q, 'en'), q).toEqual(expect.arrayContaining(['552', '28']));
    expect(labels('Yuanshan', 'en')).toEqual(expect.arrayContaining(['542', '林口-捷運圓山站']));
    expect(labels('Costa', 'en')).toContain('999');
  });

  it('ranks a terminal match below the nearby boost of any name match', () => {
    const hits = search(s3, '市政府', 20, 'zh-Hant', { routeBoost: () => 3 });
    const terminal = hits.find(h => h.label === '552')!.score;
    expect(terminal).toBeLessThan(50);
    expect(hits.find(h => h.label === '市政府-測試')!.score).toBeGreaterThan(terminal);
  });

  it('keeps terminal-only routes after the stops when routes come first', () => {
    const hits = search(s3, '捷運市政府', 20, 'zh-Hant', { routesFirst: true });
    expect(hits[0]).toMatchObject({ kind: 'place', label: '捷運市政府站' });
    expect(hits.map(h => h.label)).toEqual(expect.arrayContaining(['552', '28']));
    const named = search(s3, '圓山林口', 20, 'zh-Hant', { routesFirst: true });
    expect(named[0]).toMatchObject({ kind: 'route', label: '林口-捷運圓山站' }); // a name match still leads
  });

  it('lists at most three terminal-only routes, the nearest first', () => {
    const terminalOnly = (hits: ReturnType<typeof search>) => hits.filter(h => h.kind === 'route' && h.score < 50).map(h => h.label);
    expect(terminalOnly(search(s3, '市政府', 20, 'zh-Hant'))).toEqual(['28', '552', '669']); // five end there
    const near = terminalOnly(search(s3, '市政府', 20, 'zh-Hant', { routeBoost: id => (id === 'm13' ? 3 : 0) }));
    expect(near[0]).toBe('678');
    expect(near).toHaveLength(3);
    // 藍7 ends at 捷運市政府站(信義): the bracketed note is not part of the terminal.
    expect(terminalOnly(search(s3, '捷運市政府站', 20, 'zh-Hant', { routeBoost: id => (id === 'm7' ? 3 : 0) }))[0]).toBe('藍7');
  });

  it('leaves a bare number to the number rules', () => {
    expect(labels('101')).not.toContain('號碼'); // a terminal named 101 is not found by the number
  });
});

describe('English route rows', () => {
  it('label a branch apart from its number, and still match the feed spelling', () => {
    const r = { id: 'b307', name: '307西藏三民', nameEn: '307Xizang Sanmin', departure: '', destination: '', operator: '' };
    const index = buildSearchIndex({ routes: { b307: r }, visitsByLocation: {} } as unknown as StaticIndex, []);
    for (const q of ['307', '307xizang', 'xizang sanmin'])
      expect(search(index, q, 5, 'en')[0]).toMatchObject({ label: '307 Xizang Sanmin' });
  });
});

describe('stop rows riders can tell apart', () => {
  const loc = (id: string, address: string, bearing: string) => ({ id, name: '', address, lat: 25, lon: 121.5, bearing });
  const stop = (id: string, name: string, ...locations: ReturnType<typeof loc>[]): Place => ({
    id,
    name,
    nameEn: name === '西門' ? 'Ximen' : '',
    lat: 25,
    lon: 121.5,
    locations,
  });
  const route = (id: string, name: string, operator = '臺北客運'): Route => ({
    id,
    name,
    departure: '板橋',
    destination: '撫遠街',
    operator,
  });
  const index = buildSearchIndex(
    { routes: { a: route('tpe:R307', '307'), b: route('ntpc:R307', '307', '首都客運') }, visitsByLocation: {} } as unknown as StaticIndex,
    [
      stop('s1', '西門', loc('l1', '中華路一段166號(向南)', 'S'), loc('l2', '中華路一段近寶慶路(向北)', 'N')),
      stop('s2', '西門', loc('l3', '龍米路三段40號對向(向東)', 'E'), loc('l4', '龍米路三段11號(向西)', 'W')),
      stop('s3', '西門市場', loc('l5', '成都路35-1號前(向西)', 'W')),
      stop('s4', '捷運新店區公所站', loc('l6', '北新路一段307號同向(向南)', 'S')),
      stop('s5', '民生社區305巷口', loc('l7', '民生東路五段(向東)', 'NE')),
      stop('s6', '秀湖', loc('l8', '成功路4段307號(向東)', 'E')),
    ],
  );
  const subs = (q: string, lang: 'zh-Hant' | 'en' = 'zh-Hant') => search(index, q, 20, lang).map(h => `${h.label}: ${h.sub}`);

  it('give two stops of one name each the street they are on; a stop with a name of its own keeps its plain line', () => {
    expect(subs('西門')).toEqual(['西門: 中華路一段 · 2 個站位 · 南 北', '西門: 龍米路三段 · 2 個站位 · 東 西', '西門市場: 1 個站位 · 西']);
  });

  it('in English, sides of one road need no street; two places apart name theirs, in Chinese when that is all there is', () => {
    const none = { routes: {}, visitsByLocation: {} } as unknown as StaticIndex;
    const ximen = (address: string, lat: number) =>
      search(
        buildSearchIndex(none, [
          { ...stop('e1', '西門', loc('m1', address, 'S')), nameEn: 'Ximen' },
          { ...stop('e2', '西門', loc('m2', '龍米路三段11號(向西)', 'W')), nameEn: 'Ximen', lat },
        ]),
        'ximen',
        20,
        'en',
        { streetEn },
      ).map(h => h.sub);
    expect(ximen('中華路一段166號(向南)', 25.001)).toEqual(['1 boarding side · S', '1 boarding side · W']);
    expect(ximen('中華路一段166號(向南)', 25.1)).toEqual(['中華路一段 · 1 boarding side · S', '龍米路三段 · 1 boarding side · W']);
    // Which side of a terminal its first bay is says nothing true of a stop with both.
    expect(ximen('二期航站北側大客車下車處', 25.1)[0]).toBe('1 boarding side · S');
    expect(ximen('Zhonghua Rd. Sec. 1(向南)', 25.1)[0]).toBe('Zhonghua Rd. Sec. 1 · 1 boarding side · S');
  });

  it('in English, say which part of a terminal two rows of one name are, from what their Chinese address says', () => {
    const t = (id: string, name: string, address: string, bearing: string) => ({
      ...stop(id, name, loc(id, address, bearing)),
      nameEn: 'Taoyuan Airport Terminal 1',
    });
    const airport = buildSearchIndex({ routes: {}, visitsByLocation: {} } as unknown as StaticIndex, [
      t('a1', '桃園機場第一航廈', '桃園市大園區一期航站西側大客車上車處', 'N'),
      t('a2', '第一航廈(第8月台)', '航站南路9號一航第8月台(向西北)', 'NW'),
      t('a3', '第一航廈(下客站)', '大園區航站南路9號下客月台(向東南)', 'SE'),
    ]);
    expect(search(airport, 'taoyuan airport', 20, 'en', { spotEn }).map(h => h.sub)).toEqual([
      'Pick-up area · 1 boarding side · N',
      'Platform 8 · 1 boarding side · NW',
      'Drop-off area · SE',
    ]);
  });

  it('a stop found by the name it shows comes before one a route calls that', () => {
    const none = { routes: {}, visitsByLocation: { f1: [{ nameEn: 'Shilin', name: '士林' }] } } as unknown as StaticIndex;
    const two = buildSearchIndex(none, [
      { ...stop('f', '福成橋頭', loc('f1', '', 'E')), nameEn: 'Fucheng Bridge' },
      { ...stop('s', '士林', loc('s1', '', 'N')), nameEn: 'Shilin' },
    ]);
    expect(search(two, 'shilin', 20, 'en').map(h => h.label)).toEqual(['Shilin', 'Fucheng Bridge']);
  });

  it('in English, give two rows that would read the same their Chinese street, the only thing that tells them apart', () => {
    const gas = buildSearchIndex({ routes: {}, visitsByLocation: {} } as unknown as StaticIndex, [
      { ...stop('g1', '加油站', loc('n1', '寶橋路156號前(向東北)', 'NE'), loc('n2', '寶橋路157號(向西南)', 'SW')), nameEn: 'Gas Station' },
      { ...stop('g2', '加油站', loc('n3', '淡金路100號(向東北)', 'NE'), loc('n4', '淡金路101號(向西南)', 'SW')), nameEn: 'Gas Station' },
    ]);
    expect(search(gas, 'gas station', 20, 'en', { streetEn }).map(h => h.sub)).toEqual([
      '寶橋路 · 2 boarding sides · NE SW',
      '淡金路 · 2 boarding sides · NE SW',
    ]);
  });

  describe('in more than one city', () => {
    const none = { routes: {}, visitsByLocation: {} } as unknown as StaticIndex;
    const at = (id: string, name: string, nameEn: string, lat: number, lon: number, address = '', bearing = 'E'): Place => ({
      ...stop(id, name, loc(id, address, bearing)),
      nameEn,
      lat,
      lon,
    });
    const taipei = at('tpe:L1', '捷運市政府站', 'MRT City Hall', 25.0409, 121.5655, '忠孝東路五段2號(向東)');
    const taichung = at('txg:L1', '捷運市政府站', 'MRT City Hall', 24.162, 120.6483, '臺中市西屯區臺灣大道三段251號');
    const rows = (lang: 'zh-Hant' | 'en', ...stops: Place[]) =>
      search(buildSearchIndex(none, stops), lang === 'en' ? 'city hall' : '市政府', 20, lang, { cityOf, streetEn }).map(h => h.sub);

    it('say which city each stop is in, first, then its district and road', () => {
      expect(rows('zh-Hant', taipei, taichung)).toEqual([
        '臺北市 · 忠孝東路五段 · 1 個站位 · 東',
        '臺中市 · 西屯區臺灣大道三段 · 1 個站位 · 東',
      ]);
    });

    it('in English, name it in English, with no Chinese at all when the city tells the two apart', () => {
      expect(rows('en', taipei, taichung)).toEqual(['Taipei · 1 boarding side · E', 'Taichung · 1 boarding side · E']);
    });

    it('in English, put the city before the Chinese street of two rows in one city that would read the same', () => {
      const near = at('txg:L2', '市政府', 'MRT City Hall', 24.1615, 120.6486, '臺中市西屯區文心路二段588號');
      expect(rows('en', taipei, taichung, near)).toEqual([
        'Taipei · 1 boarding side · E',
        'Taichung · 西屯區臺灣大道三段 · 1 boarding side · E',
        'Taichung · 西屯區文心路二段 · 1 boarding side · E',
      ]);
    });

    it('name the city first even when the address has it further in, and never in Chinese in an English row', () => {
      const odd = (id: string) => at(id, '市政府', 'MRT City Hall', 24.8016, 120.9717, '玄奘路98號附近新竹市路燈編號183008對面');
      expect(rows('zh-Hant', taipei, odd('hsz:L1'))[0]).toMatch(/^新竹市 · /);
      expect(rows('en', taipei, odd('hsz:L1'), odd('hsz:L2')).join()).not.toMatch(/新竹市/);
      const plain = search(buildSearchIndex(none, [odd('hsz:L1'), odd('hsz:L2')]), 'city hall', 20, 'en', { streetEn }).map(h => h.sub);
      expect(plain.join()).not.toMatch(/新竹市/);
    });

    it('a stop’s own name starts with the query with either word for "station", and another name of it does not count', () => {
      const main = at('tpe:L9', '臺北車站(忠孝)', 'Taipei Main Sta. (Zhongxiao)', 25.046, 121.517);
      expect(startsName(main, 'Taipei Main Station')).toBe(true);
      expect(startsName(main, '台北車站')).toBe(true);
      expect(startsName(main, 'Zhongxiao')).toBe(false);
    });

    it('in English, a route named as a stop is beside it in the list', () => {
      const index = { ...none, routes: { 'kin:R1': { id: 'kin:R1', name: '市政府', nameEn: 'MRT City Hall' } } } as unknown as typeof none;
      const labels = search(buildSearchIndex(index, [taipei, taichung]), 'city hall', 20, 'en', { cityOf, streetEn }).map(h => h.kind);
      expect(labels.sort()).toEqual(['place', 'place', 'route']);
    });

    it('name no city when every row is in the same one, or the outlines are not loaded', () => {
      const other = at('tpe:L2', '市政府', 'City Hall', 25.0375, 121.5637, '市府路1號(向北)', 'N');
      expect(rows('zh-Hant', taipei, other)).toEqual(['1 個站位 · 北', '1 個站位 · 東']);
      const bare = search(buildSearchIndex(none, [taipei, taichung]), '市政府', 20, 'en').map(h => h.sub);
      expect(bare.join()).not.toMatch(/Taipei|Taichung|臺中市/);
    });
  });

  it('shorten an address to its district and road, and keep the house number when a namesake is on the same road', () => {
    const sub = (...addresses: string[]) =>
      search(
        buildSearchIndex(
          { routes: {}, visitsByLocation: {} } as unknown as StaticIndex,
          addresses.map((a, i) => stop(`p${i}`, '站', loc(`p${i}`, a, 'E'))),
        ),
        '站',
      ).map(h => h.sub.split(' · ')[0]);
    expect(sub('嘉義縣朴子市平和里四維路一段300號', '600臺南市東區1鄰中華東路二段77巷5之2號對面')).toEqual([
      '朴子市四維路一段',
      '東區1鄰中華東路二段77巷',
    ]);
    // Written twice, with a county road, or in forms the feeds mix.
    expect(sub('嘉義市西區嘉義市西區文化路456號', '宜蘭縣頭城鎮宜蘭縣頭城鎮金盈里宜三路一段203號對面')).toEqual([
      '西區文化路',
      '頭城鎮宜三路一段',
    ]);
    expect(sub('南投縣道152線', '高雄市前鎮區草衙里翠亨北路３９２號')).toEqual(['南投縣道152線', '前鎮區翠亨北路']);
    expect(sub('新店路101‐1號', '中正路5、7號')).toEqual(['新店路', '中正路']);
    // A road named like a village is not cut.
    expect(sub('新北市八里區八里大道10號', '嘉義縣番路鄉阿里山公路5號', '花蓮縣花蓮市國聯一路98號')).toEqual([
      '八里區八里大道',
      '番路鄉阿里山公路',
      '花蓮市國聯一路',
    ]);
    expect(sub('新北市金山區金山區中正路65號東', '')[0]).toBe('金山區中正路');
    expect(sub('新北市新店區新烏路二段198巷口對面候車亭', '')[0]).toBe('新店區新烏路二段198巷');
    expect(sub('桃園市桃園區永安路176號', '桃園市桃園區永安路900號對面')).toEqual(['桃園區永安路176號', '桃園區永安路900號對面']);
  });

  it('say the address of a stop with no known side without its city, and in English leave a Chinese one out', () => {
    const one = buildSearchIndex({ routes: {}, visitsByLocation: {} } as unknown as StaticIndex, [
      { ...stop('q1', '廟口', loc('q1', '臺中市北屯區中清路二段346號', '')), nameEn: 'Temple' },
    ]);
    expect(search(one, '廟口')[0]!.sub).toBe('1 個站位 · 北屯區中清路二段346號');
    expect(search(one, 'temple', 20, 'en')[0]!.sub).toBe('1 boarding side');
  });

  it('read the sides in Chinese as the compass does, and keep the letters in English', () => {
    expect(subs('民生社區')).toEqual(['民生社區305巷口: 1 個站位 · 東北']);
    expect(subs('民生社區', 'en')).toEqual(['民生社區305巷口: 1 boarding side · NE']);
  });

  it('find no stop by a house number for a route number, only stops whose name has it', () => {
    expect(search(index, '307', 20, 'zh-Hant').map(h => h.kind)).toEqual(['route', 'route']);
    expect(subs('305')).toEqual(['民生社區305巷口: 1 個站位 · 東北']);
    // A house number with more than digits is still an address search.
    expect(subs('307號').map(s => s.split(':')[0])).toEqual(['捷運新店區公所站', '秀湖']);
  });

  it('tell same-number routes apart by operator, never by a source code', () => {
    const rows = search(index, '307', 20, 'zh-Hant').map(h => h.sub);
    expect(rows.sort()).toEqual(['臺北客運 · 板橋 ⇄ 撫遠街', '首都客運 · 板橋 ⇄ 撫遠街'].sort());
    expect(
      search(index, '307', 20, 'en')
        .map(h => h.sub)
        .join(),
    ).not.toMatch(/source|R307/i);
  });
});

describe('a district office without its 區', () => {
  const find = (q: string, ...names: string[]) =>
    search(
      buildSearchIndex(
        { routes: {}, visitsByLocation: {} } as unknown as StaticIndex,
        names.map(n => place(n, n)),
      ),
      q,
    ).map(h => h.kind === 'place' && h.label);
  it('is found, and other names keep their 區', () => {
    expect(find('士林行政中心', '士林區行政中心(中正)', '士林')).toEqual(['士林區行政中心(中正)']);
    expect(find('新店公所', '捷運新店區公所站(北新)')).toEqual(['捷運新店區公所站(北新)']);
    expect(find('士林區行政中心', '士林區行政中心')).toEqual(['士林區行政中心']);
    expect(find('工業一路', '工業區一路')).toEqual([]);
  });
});

describe('the words for a train station', () => {
  const find = (q: string, ...names: [zh: string, en?: string][]) =>
    search(
      buildSearchIndex(
        { routes: {}, visitsByLocation: {} } as unknown as StaticIndex,
        names.map(([n, en]) => ({ ...place(n, n), nameEn: en ?? n })),
      ),
      q,
    ).map(h => h.kind === 'place' && h.label);
  it('車站 finds 火車站, and 火車站 finds 車站', () => {
    expect(find('桃園車站', ['復興中正路口(桃園火車站)'], ['桃園後站'])).toEqual(['復興中正路口(桃園火車站)']);
    expect(find('臺南車站', ['台南火車站(北站)'])).toEqual(['台南火車站(北站)']);
    expect(find('南港火車站', ['南港車站'], ['南港高工'])).toEqual(['南港車站']);
  });
  it('"station" finds Rail Sta., Train Station and Railway Station, and each of them the others', () => {
    const en: [string, string][] = [
      ['基隆火車站', 'Keelung Rail Sta.'],
      ['樹林火車站', 'ShuLin Train Station'],
      ['台北舊站', 'Old Taipei Railway Sta.'],
    ];
    for (const q of ['keelung station', 'Keelung Sta.', 'keelung train station', 'keelung railway station'])
      expect(find(q, ...en), q).toEqual(['基隆火車站']);
    expect(find('shulin station', ...en)).toEqual(['樹林火車站']);
    // Nor do they go away while the word is being typed.
    for (const end of ['sta', 'stat', 'stati', 'statio']) expect(find(`keelung train ${end}`, ...en), end).toEqual(['基隆火車站']);
  });
  it('a stop named in the words typed comes first', () => {
    expect(find('台中車站', ['台中火車站'], ['台中車站'])[0]).toBe('台中車站');
    expect(find('台中火車站', ['台中車站'], ['台中火車站'])[0]).toBe('台中火車站');
  });
  it('a place with only a bus station by its train station answers with that, after stops named as typed', () => {
    expect(find('宜蘭車站', ['宜蘭轉運站', 'Yilan Transfer Station'], ['宜蘭高中'])).toEqual(['宜蘭轉運站']);
    expect(find('yilan station', ['宜蘭轉運站', 'Yilan Transfer Station'])).toEqual(['宜蘭轉運站']);
    expect(find('板橋車站', ['板橋客運站'], ['板橋車站(文化路)'])).toEqual(['板橋車站(文化路)', '板橋客運站']);
    // A query that names no train station finds it only by its name.
    expect(find('宜蘭高中', ['宜蘭轉運站'])).toEqual([]);
  });
  it('a train station asked for by name is not a stop only called Station, which comes after the bus station', () => {
    const hsinchu: [string, string][] = [
      ['新竹站', 'Hsinchu Station'],
      ['新竹轉運站', 'Hsinchu Bus Station'],
    ];
    expect(find('hsinchu train station', ...hsinchu)).toEqual(['新竹轉運站', '新竹站']);
    expect(find('hsinchu station', ...hsinchu)).toEqual(['新竹站', '新竹轉運站']);
  });
  it('the word alone stays as typed', () => {
    expect(find('火車站', ['南港車站'], ['樹林火車站'])).toEqual(['樹林火車站']);
  });
});
