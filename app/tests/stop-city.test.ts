// core/stop-city: which city or county a stop stands in, from the thinned outlines.
import { describe, expect, it } from 'vitest';
import { cityOf, onePerPlace } from '../src/core/stop-city';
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
