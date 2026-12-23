import { describe, expect, it } from 'vitest';
import { repairEnglishNames, tidyEnglish, type NamedIndex } from '../src/data/english-names';
import type { RouteVisit } from '../src/core/types';

describe('tidyEnglish', () => {
  it.each([
    ['TaipeiMainSta.(Chengde)', 'Taipei Main Sta. (Chengde)'],
    ['Ruihu St.Entrance', 'Ruihu St. Entrance'],
    ['Chongan. St. Entrance(Zhongzheng S. Rd.)', 'Chongan St. Entrance (Zhongzheng S. Rd.)'],
    ['ShudeHighSchoolofCommerceandHomeEconomics', 'Shude High School of Commerce and Home Economics'],
    ['MRTZhuweiSta.', 'MRT Zhuwei Sta.'],
    ['MinshengW.Rd.Entrance', 'Minsheng W. Rd. Entrance'],
    ['Fuxing1st.Rd.Intersection', 'Fuxing 1st. Rd. Intersection'],
    ['Minzu & Quyun  Intersection', 'Minzu & Quyun Intersection'],
    ['Jhongshan Rd.＆Mincyuan Rd.', 'Jhongshan Rd. & Mincyuan Rd.'],
    ['Taipei City Hakka Cultural Park（Shida Rd.）', 'Taipei City Hakka Cultural Park (Shida Rd.)'],
    ['San Hsin High School?of?Commerce', 'San Hsin High School of Commerce'],
    ['Su&#39;ao Station', "Su'ao Station"],
    ['Xi´an Rd.Entrance', "Xi'an Rd. Entrance"],
    ['MacArthurBridge', 'MacArthur Bridge'],
    ['MilitaryPoliceTrainingCenter', 'Military Police Training Center'],
    ['Forde &#160;Street', 'Forde Street'],
    ['Shilin Farmers&apos; Assn.', "Shilin Farmers' Assn."],
    ['&quot;Ching-Shan Village kindergarten&quot;', 'Ching-Shan Village kindergarten'],
    ['Lover`s Gorge', "Lover's Gorge"],
    ['St. John‘s University', "St. John's University"],
    ["Keelung Girls'Senior High School", "Keelung Girls' Senior High School"],
    ['【FongRong Elementary School', 'FongRong Elementary School'],
    ['Ming Jheng Elementary school ((MRT Caoya Station))', 'Ming Jheng Elementary school (MRT Caoya Station)'],
    ['(Daganlin (First))', 'Daganlin (First)'],
    ['CityCouncil', 'City Council'],
    ['Main Station【Zhongxiao】', 'Main Station Zhongxiao'],
    ['ZihqiangTunnel', 'Zihqiang Tunnel'],
    ['TCUHZhongxinBranch', 'TCUH Zhongxin Branch'],
    ['CMPCMovieCity', 'CMPC Movie City'],
  ])('%s', (raw, want) => expect(tidyEnglish(raw)).toBe(want));
  it.each([
    'MacKay Memorial Hospital',
    'KingCar Industrial Co. Ltd.',
    'Tiding Blvd. Sec. 1',
    'K.H.S.Musical Instruments Co., Ltd.',
    'No.71-14 Jian’an Rd.',
    'SongShan Sta.',
    'B&Q Warehouse',
    'iBus',
    'BeiXiangHu',
    "Su'ao Station",
    '‘Syabutay',
    "Ts'Ao Village",
    '(A) foo (B (C))',
    'Y1 (Via TNNUA (Han Pao-Teh Memorial Museum) To Sinying)',
  ])('leaves %s as it is', name => expect(tidyEnglish(name)).toBe(name));
});

type Row = [zh: string, en?: string];
function index(rows: Row[], route: Partial<NamedIndex['routes'][string]> = {}): NamedIndex {
  const visits = rows.map(([name, nameEn], i): RouteVisit => ({
    routeId: 'r',
    stopId: `s${i}`,
    direction: 0,
    seq: i,
    locationId: `l${i}`,
    name,
    ...(nameEn === undefined ? {} : { nameEn }),
  }));
  return {
    locations: Object.fromEntries(
      visits.map(v => [v.locationId, { id: v.locationId, name: v.name, nameEn: v.nameEn, address: '', lat: 25, lon: 121, bearing: '' }]),
    ),
    routes: { r: { id: 'r', name: '1', departure: rows[0]![0], destination: rows.at(-1)![0], operator: '', ...route } },
    sequences: { 'r:0': visits },
  };
}
const names = (rows: Row[], more?: Row[]) => {
  const ix = index(rows);
  repairEnglishNames(ix, more && [index(more)]);
  expect(Object.values(ix.locations).map(l => l.nameEn)).toEqual(ix.sequences['r:0']!.map(v => v.nameEn));
  return ix.sequences['r:0']!.map(v => v.nameEn);
};

describe('repairEnglishNames', () => {
  it('a placeholder or a missing name takes the name most same-named stops have', () => {
    const rows: Row[] = [
      ['捷運環北站', 'xx'],
      ['捷運環北站', 'MRT Huanbei Station'],
      ['捷運環北站', 'MRT Huanbei Station'],
      ['捷運環北站', 'Huanbei'],
      ['捷運環北站', 'EStopName'],
      ['捷運環北站'],
    ];
    const got = names(rows);
    expect([got[0], got[4], got[5]]).toEqual(Array(3).fill('MRT Huanbei Station'));
    expect(got[3]).toBe('Huanbei'); // a name that is only different is left alone
  });
  it('without a better name there is none, so the Chinese one shows; another index can lend one', () => {
    expect(names([['北成國小', 'c']])).toEqual([undefined]);
    expect(names([['北成國小', 'c']], [['北成國小', 'Beicheng Elementary School']])).toEqual(['Beicheng Elementary School']);
  });
  it('keeps short real names, and a number the Chinese name has too', () => {
    expect(
      names([
        ['臺大', 'NTU'],
        ['水庫', 'Dam'],
        ['101', '101'],
      ]),
    ).toEqual(['NTU', 'Dam', '101']);
    expect(names([['中安街', '8']])).toEqual([undefined]);
    expect(names([['三合里', '123']])).toEqual([undefined]);
  });
  it('completes a name cut inside its last word at the feed’s width, and only that', () => {
    const cut = 'National Taiwan Sport University Administrative ed';
    expect(cut).toHaveLength(50);
    const whole = 'National Taiwan Sport University Administrative education Building';
    expect(
      names([
        ['體大', cut],
        ['體大', whole],
      ]),
    ).toEqual([whole, whole]);
    expect(
      names([
        ['市政府', 'City Hall'],
        ['市政府', 'City Hall Sta.'],
      ]),
    ).toEqual(['City Hall', 'City Hall Sta.']);
  });
  it('takes the words apart as another row of the stop has them, and not at a stray space', () => {
    expect(
      names([
        ['行政院', 'ExecutiveYuan'],
        ['行政院', 'Executive Yuan'],
        ['北香湖公園', 'BeiXiangHu Park'],
        ['北香湖公園', 'BeiXiangH u Park'],
      ]),
    ).toEqual(['Executive Yuan', 'Executive Yuan', 'BeiXiangHu Park', 'BeiXiangH u Park']);
  });
  it('takes a spacing only from a name with every word apart, so a second run changes nothing', () => {
    const once = names([
      ['甲', 'AaaBbbCcc'],
      ['甲', 'Aaa BbbCcc'],
      ['甲', 'Aaa BbbCcc'],
      ['甲', 'Aaa Bbb Ccc'],
    ]);
    expect(once).toEqual(Array(4).fill('Aaa Bbb Ccc'));
    const typo: Row[] = [
      ['陽明山', 'YangMingShan'],
      ['陽明山', 'YangMin gShan'],
    ];
    expect(names(typo)).toEqual(['YangMingShan', 'YangMin gShan']);
  });
  it('drops a name that is not the stop’s, and completes the known cut one', () => {
    expect(names([['中華商海', 'China Sea professionals']])).toEqual([undefined]);
    expect(
      names([
        ['林口', 'Linkou'],
        ['林口', 'DevelopmentBankofSingapore'],
      ]),
    ).toEqual(['Linkou', 'Linkou']);
    expect(names([['星展銀行', 'Development Bank of Singapore']])).toEqual(['Development Bank of Singapore']);
    expect(names([['體育大學行政教學大樓', 'National Taiwan Sport University Administrative ed']])).toEqual([
      'National Taiwan Sport University Administrative and Teaching Building',
    ]);
  });
  it('pairs brackets', () => {
    expect(
      names([
        ['百福', 'Baifu Station (Dade Rd.'],
        ['馬偕', 'Mackay Garden(Wharf))'],
        ['武崙', '（Wulun School'],
      ]),
    ).toEqual(['Baifu Station (Dade Rd.)', 'Mackay Garden (Wharf)', 'Wulun School']);
  });
  it('a bracket cut short is not closed as if it were whole', () => {
    const cut = 'Dalong Market(Taipei School for the Hearing Impair';
    expect(cut).toHaveLength(50);
    expect(names([['大龍市場(啟聰學校)', cut]])).toEqual(['Dalong Market']);
    expect(
      names([
        ['大龍市場(啟聰學校)', cut],
        ['大龍市場(啟聰學校)', 'Dalong Market (Cicong School)'],
      ])[0],
    ).toBe('Dalong Market (Cicong School)');
  });
  it('spaces a route named by its two ends as the ends are, and leaves a numbered one', () => {
    const named = (name: string, nameEn: string) => {
      const ix = index([['a', 'A Rd.']], { name, nameEn });
      repairEnglishNames(ix);
      return ix.routes.r!.nameEn;
    };
    expect(named('沙崙國小(篤行路)-捷運', 'Shalun School(Duxing Rd.)-MRT')).toBe('Shalun School (Duxing Rd.)-MRT');
    expect(named('綠15(繞駛)', 'G15(Detour)')).toBe('G15(Detour)');
    expect(named('橘10-1(預約)', 'O10-1(reservation)')).toBe('O10-1(reservation)');
  });
  it('leaves the points buses drive past as the feed words them', () => {
    expect(names([['國道3號46Km(虛擬站不停靠)', 'Virtual Stop'], ['國道3號46Km(虛擬站不停靠)']])).toEqual(['Virtual Stop', undefined]);
  });
  it('repairs a route’s terminals, and its own name when it is its two terminals cut short', () => {
    const ix = index([['三峽', 'Sanxia'], ['捷運台大醫院站']], {
      name: '三峽-捷運台大醫院站',
      nameEn: 'Sanxia-National Taiw',
      departureEn: 'Sanxia',
      destinationEn: 'MRT National Taiwan University Hospital Sta.(Main)',
    });
    repairEnglishNames(ix);
    expect(ix.routes.r).toMatchObject({
      nameEn: 'Sanxia-MRT National Taiwan University Hospital Sta. (Main)',
      destinationEn: 'MRT National Taiwan University Hospital Sta. (Main)',
    });
  });
  it('a route with no name but two letters keeps no English when an end has none', () => {
    const ix = index(
      [
        ['新九號停車場', 'Ne'],
        ['九份老街', 'Jioufen Old St.'],
      ],
      { name: '新九號停車場-九份老街', nameEn: 'Ne', departureEn: 'Ne' },
    );
    repairEnglishNames(ix);
    expect(ix.routes.r!.nameEn).toBeUndefined();
    expect(ix.routes.r!.departureEn).toBeUndefined();
    expect(ix.routes.r!.destinationEn).toBe('Jioufen Old St.');
  });
  it('changes nothing the second time', () => {
    const ix = index([['a', 'TaipeiMainSta.(Chengde)'], ['b', 'xx'], ['b', 'Some（Place'], ['c']]);
    repairEnglishNames(ix);
    const once = structuredClone(ix);
    repairEnglishNames(ix);
    expect(ix).toEqual(once);
  });
});
