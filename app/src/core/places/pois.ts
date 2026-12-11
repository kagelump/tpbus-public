// The POI file of tpbus-geodata (`osm.<region>.pois.tar`: `cats.tsv` and `pois.tsv`), read into compact columns. One POI per line:
//
//   osm_id  name  name_en  category_index  lat  lon  address  aliases  aliases_en
//
// `category_index` is a line of cats.tsv (an OSM `key=value`); aliases are `;`-separated (short names such as 北車, 松菸 and 台大,
// old and official names, brands, pinyin); coordinates are degrees × 100,000.
//
// Each text field is one joined string with offsets (TextColumn), not a string per POI, which takes far less memory for all of
// Taiwan's 238k POIs, and a column can be searched with one indexOf.

import { joinColumn, textAt, type TextColumn } from './text-column';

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
  const cols: [string[], string[], string[], string[], string[]] = [[], [], [], [], []];
  const idType: number[] = [];
  const idNum: number[] = [];
  const category: number[] = [];
  const lat: number[] = [];
  const lon: number[] = [];
  let at = 0;
  while (at < poisTsv.length) {
    let end = poisTsv.indexOf('\n', at);
    if (end < 0) end = poisTsv.length;
    const line = poisTsv.slice(at, end);
    at = end + 1;
    if (!line) continue;
    const i = idType.length;
    const f = line.split('\t');
    if (f.length !== 9) throw new Error(`pois: line ${i} has ${f.length} fields, want 9`);
    const cat = Number(f[3]);
    if (!(cat >= 0 && cat < categories.length)) throw new Error(`pois: line ${i} has category ${f[3]}`);
    const id = f[0]!;
    const num = Number(id.slice(1));
    if (!/^[nwa]$/.test(id[0] ?? '') || !Number.isSafeInteger(num) || String(num) !== id.slice(1))
      throw new Error(`pois: line ${i} has id ${id}`);
    idType.push(id.charCodeAt(0));
    idNum.push(num);
    cols[0].push(f[1]!);
    cols[1].push(f[2]!);
    cols[2].push(f[6]!);
    cols[3].push(f[7]!);
    cols[4].push(f[8]!);
    category.push(cat);
    lat.push(Number(f[4]));
    lon.push(Number(f[5]));
  }
  return {
    count: idType.length,
    idType: Uint8Array.from(idType),
    idNum: Float64Array.from(idNum),
    name: joinColumn(cols[0]),
    nameEn: joinColumn(cols[1]),
    address: joinColumn(cols[2]),
    aliases: joinColumn(cols[3]),
    aliasesEn: joinColumn(cols[4]),
    category: Uint16Array.from(category),
    lat: Int32Array.from(lat),
    lon: Int32Array.from(lon),
    categories,
  };
}

/** A POI's aliases as a list (Chinese, then English). */
export function aliasesOf(t: PoiTable, i: number): string[] {
  const out: string[] = [];
  for (const s of [textAt(t.aliases, i), textAt(t.aliasesEn, i)]) if (s) out.push(...s.split(';'));
  return out;
}
