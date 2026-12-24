import { describe, expect, it } from 'vitest';
import { buildAddressBook } from '../src/core/places/address-book';
import { buildPlaceIndex, searchPlaces } from '../src/core/places/place-search';
import { parsePois } from '../src/core/places/pois';
import { withShortNames } from '../src/core/places/short-names';

describe('short names', () => {
  it.each([
    ['臺北榮民總醫院', '榮總;臺北榮總;北榮'],
    ['國立臺灣師範大學和平校區', '師大;臺師大'],
    ['國立台灣大學醫學院附設醫院', '臺大醫院'],
    ['臺北市立聯合醫院中興院區', '中興醫院'],
    ['台北市立聯合醫院陽明院區', '陽明醫院'],
    ['臺北市立聯合醫院和平婦幼院區和平院址', '和平醫院'],
    ['臺北市立聯合醫院和平婦幼院區婦幼院址', '婦幼醫院'],
    ['國立台灣藝術大學', '臺藝大'],
    ['三軍總醫院松山分院', '三總松山;松山三總;松山醫院'],
    ['馬偕醫院淡水院區', '淡水馬偕'],
    ['國立臺北大學', '北大'],
    ['國立臺灣科技大學', '臺灣科大'],
    ['亞東科技大學', '亞東科大'],
  ])('%s is also %s', (name, short) => {
    expect(withShortNames(name, '')).toBe(short);
  });
  it('leaves what is only near one, or its branch, as it is', () => {
    for (const name of [
      '臺北榮民總醫院i郵箱',
      '國立臺灣師範大學林口校區',
      '國立臺灣大學醫學院附設醫院北護分院',
      '三軍總醫院北投分院門診處',
      '景美醫院',
    ])
      expect(withShortNames(name, 'x')).toBe('x');
  });
  it('adds to the aliases of the data, none twice', () => {
    expect(withShortNames('國立臺灣師範大學', '臺師大;Su-tāi')).toBe('臺師大;Su-tāi;師大');
  });
  it('finds the hospital by the name people write, before what is named after it', async () => {
    const pois = parsePois(
      [
        ['n1', '榮總博政骨科診所', '', '1', '2511000', '12152500', '', '', ''],
        ['a2', '臺北榮民總醫院', '', '0', '2512074', '12152093', '', 'Tâi-pak Êng-bîn', ''],
      ]
        .map(r => r.join('\t'))
        .join('\n') + '\n',
      'amenity=hospital\namenity=clinic\n',
    );
    const ix = buildPlaceIndex(pois, await buildAddressBook([]));
    const near = { lat: 2511000, lon: 12152500 };
    for (const q of ['榮總', '台北榮總']) expect(searchPlaces(ix, q, { near })[0]).toMatchObject({ id: 'a2', alias: true });
  });
});
