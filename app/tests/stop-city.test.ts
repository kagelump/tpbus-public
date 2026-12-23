// core/stop-city: which city or county a stop stands in, from the thinned outlines.
import { describe, expect, it } from 'vitest';
import { cityOf, onePerPlace, streetEn } from '../src/core/stop-city';
import type { Place } from '../src/core/types';

const at = (id: string, lat: number, lon: number) => cityOf({ lat, lon, locations: [{ id }] } as unknown as Place);

describe('cityOf', () => {
  it('goes by where the stop is, not by the feed that lists it', () => {
    expect(at('tpe:L1', 25.0409, 121.5655)).toMatchObject({ zh: '臺北市', en: 'Taipei' });
    // Taipei's feed lists stops in New Taipei (Xindian), New Taipei's feed ones in Keelung and Taoyuan.
    expect(at('tpe:L2', 24.9674, 121.5417)?.zh).toBe('新北市');
    expect(at('ntpc:L3', 25.1315, 121.7402)?.zh).toBe('基隆市');
    expect(at('ntpc:L4', 25.0486, 121.2895)?.zh).toBe('桃園市');
    expect(at('kl:L5', 22.6396, 120.3021)).toMatchObject({ zh: '高雄市', en: 'Kaohsiung' });
  });

  it('tells a city from the county around it', () => {
    expect(at('kl:L6', 23.4791, 120.4411)?.en).toBe('Chiayi City');
    expect(at('kl:L7', 23.4585, 120.2468)?.en).toBe('Chiayi County');
    expect(at('kl:L8', 24.8016, 120.9717)?.en).toBe('Hsinchu City');
  });

  it('off every outline, takes the city whose own data lists the stop, and guesses nothing from a shared or Taipei feed', () => {
    const sea = [23.0, 119.0] as const;
    expect(at('pif:L9', ...sea)?.en).toBe('Pingtung County');
    for (const id of ['tpe:L1', 'ntpc:L1', 'kl:L1', 'thb:L1', '1']) expect(at(id, ...sea)).toBeUndefined();
  });
});

describe('onePerPlace', () => {
  const row = (name: string, lat: number) => ({ name, lat, lon: 121.5645 });
  it('lists a place the data has twice once, its best match, and keeps two shops of a chain', () => {
    const hall = [row('市政府', 25.0375), row('臺北市政府', 25.0376), row('市政府', 25.03758)];
    expect(onePerPlace(hall)).toEqual(hall.slice(0, 2));
    expect(onePerPlace([row('Taipei 101', 25.034), row('Taipei101', 25.0341)])).toHaveLength(1);
    // Two shops 50 m apart are two; a caller that wants one per block says how wide.
    const shops = [row('7-Eleven', 25.034), row('7-Eleven', 25.03445), row('7-Eleven', 25.0351)];
    expect(onePerPlace(shops)).toHaveLength(3);
    expect(onePerPlace(shops, 200)).toHaveLength(1);
  });
});

describe('streetEn', () => {
  it('gives the street up to its number, without the note after it', () => {
    expect(streetEn('中山路一段51號同向')).toBe('中山路一段51號');
    expect(streetEn('仁愛路四段上近逸仙路同向')).toBe('仁愛路四段');
    expect(streetEn('瑞芳區金光路保民堂牌樓前')).toBe('瑞芳區金光路');
    expect(streetEn('民族街12巷3弄65對面')).toBe('民族街12巷3弄');
    expect(streetEn('介壽路三段')).toBe('介壽路三段');
    expect(streetEn('Zhonghua Rd. Sec. 1')).toBe('Zhonghua Rd. Sec. 1');
  });
  it('makes no street of a word that only has 路, 街 or 大道 in it', () => {
    expect(streetEn('三重區車路頭街111號')).toBe('三重區車路頭街111號');
    expect(streetEn('大道路91號對面')).toBe('大道路91號');
    expect(streetEn('市民大道一段209號旁')).toBe('市民大道一段209號');
    expect(streetEn('坪頂路59116號路燈旁')).toBe('坪頂路');
    for (const lamp of ['淡水路燈', '永興村路燈', '路燈定位編號546021旁']) expect(streetEn(lamp), lamp).toBe('');
  });
  it('leaves out an address that names its city, or the side of a terminal', () => {
    expect(streetEn('新北市板橋區文化路')).toBe('');
    expect(streetEn('站前路下車處')).toBe('');
  });
});
