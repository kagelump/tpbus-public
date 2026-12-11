// The POI file of tpbus-geodata (`osm.<region>.pois.tar`: `cats.tsv` and `pois.tsv`), read into columns. One POI per line:
//
//   osm_id  name  name_en  category_index  lat  lon  address  aliases  aliases_en
//
// `category_index` is a line of cats.tsv (an OSM `key=value`); aliases are `;`-separated (short names such as 北車, 松菸 and 台大,
// old and official names, brands, pinyin); coordinates are degrees × 100,000.

export interface PoiTable {
  /**
   * OSM id with its type letter, e.g. `n7174011553`: `n` a node, `w` a way, `a` an area (osmium's area id: way × 2, or relation × 2
   * + 1). The stable identity across releases while OSM keeps the object.
   */
  id: string[];
  name: string[];
  nameEn: string[];
  category: Uint16Array;
  lat: Int32Array;
  lon: Int32Array;
  address: string[];
  /** Raw `;`-joined lists ('' for none); split with aliasesOf when needed. */
  aliases: string[];
  aliasesEn: string[];
  /** cats.tsv: OSM `key=value` per category index. */
  categories: string[];
}

export function parsePois(poisTsv: string, catsTsv: string): PoiTable {
  const categories = catsTsv.split('\n').filter(l => l !== '');
  const lines: string[] = [];
  let at = 0;
  while (at < poisTsv.length) {
    let end = poisTsv.indexOf('\n', at);
    if (end < 0) end = poisTsv.length;
    if (end > at) lines.push(poisTsv.slice(at, end));
    at = end + 1;
  }
  const n = lines.length;
  const t: PoiTable = {
    id: new Array<string>(n),
    name: new Array<string>(n),
    nameEn: new Array<string>(n),
    category: new Uint16Array(n),
    lat: new Int32Array(n),
    lon: new Int32Array(n),
    address: new Array<string>(n),
    aliases: new Array<string>(n),
    aliasesEn: new Array<string>(n),
    categories,
  };
  for (let i = 0; i < n; i++) {
    const f = lines[i]!.split('\t');
    if (f.length !== 9) throw new Error(`pois: line ${i} has ${f.length} fields, want 9`);
    const cat = Number(f[3]);
    if (!(cat >= 0 && cat < categories.length)) throw new Error(`pois: line ${i} has category ${f[3]}`);
    t.id[i] = f[0]!;
    t.name[i] = f[1]!;
    t.nameEn[i] = f[2]!;
    t.category[i] = cat;
    t.lat[i] = Number(f[4]);
    t.lon[i] = Number(f[5]);
    t.address[i] = f[6]!;
    t.aliases[i] = f[7]!;
    t.aliasesEn[i] = f[8]!;
  }
  return t;
}

/** A POI's aliases as a list (Chinese, then English). */
export function aliasesOf(t: PoiTable, i: number): string[] {
  const out: string[] = [];
  for (const s of [t.aliases[i]!, t.aliasesEn[i]!]) if (s) out.push(...s.split(';'));
  return out;
}
