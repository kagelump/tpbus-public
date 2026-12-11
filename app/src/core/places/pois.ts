// The POI file of tpbus-geodata (`osm.<region>.pois.tar`: `cats.tsv` and `pois.tsv`), read into compact columns. One POI per line:
//
//   osm_id  name  name_en  category_index  lat  lon  address  aliases  aliases_en
//
// `category_index` is a line of cats.tsv (an OSM `key=value`); aliases are `;`-separated (short names such as 北車, 松菸 and 台大,
// old and official names, brands, pinyin); coordinates are degrees × 100,000.
//
// Each text field is one joined string with offsets (TextColumn), not a string per POI, which takes far less memory for all of
// Taiwan's 238k POIs, and a column can be searched with one indexOf.

import { ColumnBuilder, textAt, type TextColumn } from './text-column';

export interface PoiTable {
  count: number;
  /**
   * The OSM id is `idType` (a character code: `n` a node, `w` a way, `a` an area, osmium's area id: way × 2, or relation × 2 + 1)
   * and `idNum`. The stable identity across releases while OSM keeps the object; see poiId.
   */
  idType: Uint8Array;
  idNum: Float64Array;
  name: TextColumn;
  nameEn: TextColumn;
  address: TextColumn;
  /** `;`-joined lists ('' for none); see aliasesOf. */
  aliases: TextColumn;
  aliasesEn: TextColumn;
  category: Uint16Array;
  lat: Int32Array;
  lon: Int32Array;
  /** cats.tsv: OSM `key=value` per category index. */
  categories: string[];
}

export const poiId = (t: PoiTable, i: number): string => String.fromCharCode(t.idType[i]!) + String(t.idNum[i]);

export function parsePois(poisTsv: string, catsTsv: string): PoiTable {
  const categories = catsTsv.split('\n').filter(l => l !== '');
  // rows are at most the line count, so the numeric columns can be typed arrays from the start
  let lines = 0;
  for (let at = poisTsv.indexOf('\n'); at >= 0; at = poisTsv.indexOf('\n', at + 1)) lines++;
  if (poisTsv && !poisTsv.endsWith('\n')) lines++;
  const idType = new Uint8Array(lines);
  const idNum = new Float64Array(lines);
  const category = new Uint16Array(lines);
  const lat = new Int32Array(lines);
  const lon = new Int32Array(lines);
  const name = new ColumnBuilder();
  const nameEn = new ColumnBuilder();
  const address = new ColumnBuilder();
  const aliases = new ColumnBuilder();
  const aliasesEn = new ColumnBuilder();
  const f = new Array<string>(9);
  let i = 0;
  let at = 0;
  while (at < poisTsv.length) {
    let end = poisTsv.indexOf('\n', at);
    if (end < 0) end = poisTsv.length;
    if (end === at) {
      at++;
      continue;
    }
    // the fields of one line, without splitting it into an array per line
    let n = 0;
    for (let from = at; ; n++) {
      let tab = poisTsv.indexOf('\t', from);
      if (tab < 0 || tab > end) tab = end;
      if (n < 9) f[n] = poisTsv.slice(from, tab);
      if (tab === end) break;
      from = tab + 1;
    }
    if (++n !== 9) throw new Error(`pois: line ${i} has ${n} fields, want 9`);
    at = end + 1;
    const cat = Number(f[3]);
    if (!(cat >= 0 && cat < categories.length)) throw new Error(`pois: line ${i} has category ${f[3]}`);
    const id = f[0]!;
    const num = Number(id.slice(1));
    if (!/^[nwa]$/.test(id[0] ?? '') || !Number.isSafeInteger(num) || String(num) !== id.slice(1))
      throw new Error(`pois: line ${i} has id ${id}`);
    idType[i] = id.charCodeAt(0);
    idNum[i] = num;
    name.push(f[1]!);
    nameEn.push(f[2]!);
    address.push(f[6]!);
    aliases.push(f[7]!);
    aliasesEn.push(f[8]!);
    category[i] = cat;
    lat[i] = Number(f[4]);
    lon[i] = Number(f[5]);
    i++;
  }
  return {
    count: i,
    idType: idType.slice(0, i),
    idNum: idNum.slice(0, i),
    name: name.finish(),
    nameEn: nameEn.finish(),
    address: address.finish(),
    aliases: aliases.finish(),
    aliasesEn: aliasesEn.finish(),
    category: category.slice(0, i),
    lat: lat.slice(0, i),
    lon: lon.slice(0, i),
    categories,
  };
}

/** A POI's aliases as a list (Chinese, then English). */
export function aliasesOf(t: PoiTable, i: number): string[] {
  const out: string[] = [];
  for (const s of [textAt(t.aliases, i), textAt(t.aliasesEn, i)]) if (s) out.push(...s.split(';'));
  return out;
}
