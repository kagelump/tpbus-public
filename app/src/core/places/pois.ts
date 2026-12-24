// The POI file of tpbus-geodata (`osm.<region>.pois.tar`: `cats.tsv` and `pois.tsv`), read into compact columns. One POI per line:
//
//   osm_id  name  name_en  category_index  lat  lon  address  aliases  aliases_en
//
// `category_index` is a line of cats.tsv (an OSM `key=value`); aliases are `;`-separated (short names such as 北車, 松菸 and 台大,
// old and official names, brands, pinyin); coordinates are degrees × 100,000.
//
// Each text field is one joined string with offsets (TextColumn), not a string per POI, which takes far less memory for all of
// Taiwan's 238k POIs, and a column can be searched with one indexOf.

import type { Lang } from '../i18n';
import { withShortNames } from './short-names';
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

/** Parses one POI file. */
export function parsePois(poisTsv: string, catsTsv: string): PoiTable {
  const b = new PoiBuilder();
  b.add(poisTsv, catsTsv);
  return b.finish();
}

/**
 * Builds one PoiTable from several POI files (e.g. `osm.TPE.pois.tar` and `osm.NWT.pois.tar`). Each file numbers its own categories,
 * so they are mapped onto one shared list. The release puts each POI in one county's file, so files are not checked for overlap.
 */
export class PoiBuilder {
  private categories: string[] = [];
  private categoryIndex = new Map<string, number>();
  private parts: Pick<PoiTable, 'idType' | 'idNum' | 'category' | 'lat' | 'lon'>[] = [];
  private name = new ColumnBuilder();
  private nameEn = new ColumnBuilder();
  private address = new ColumnBuilder();
  private aliases = new ColumnBuilder();
  private aliasesEn = new ColumnBuilder();
  private count = 0;

  add(poisTsv: string, catsTsv: string): void {
    const fileCats = catsTsv.split('\n').filter(l => l !== '');
    const remap = fileCats.map(c => {
      let k = this.categoryIndex.get(c);
      if (k === undefined) {
        this.categoryIndex.set(c, (k = this.categories.length));
        this.categories.push(c);
      }
      return k;
    });
    // rows are at most the line count, so the numeric columns can be typed arrays from the start
    let lines = 0;
    for (let at = poisTsv.indexOf('\n'); at >= 0; at = poisTsv.indexOf('\n', at + 1)) lines++;
    if (poisTsv && !poisTsv.endsWith('\n')) lines++;
    const idType = new Uint8Array(lines);
    const idNum = new Float64Array(lines);
    const category = new Uint16Array(lines);
    const lat = new Int32Array(lines);
    const lon = new Int32Array(lines);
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
      if (!(cat >= 0 && cat < fileCats.length)) throw new Error(`pois: line ${i} has category ${f[3]}`);
      const id = f[0]!;
      const num = Number(id.slice(1));
      if (!/^[nwa]$/.test(id[0] ?? '') || !Number.isSafeInteger(num) || String(num) !== id.slice(1))
        throw new Error(`pois: line ${i} has id ${id}`);
      idType[i] = id.charCodeAt(0);
      idNum[i] = num;
      this.name.push(f[1]!);
      this.nameEn.push(f[2]!);
      this.address.push(f[6]!);
      this.aliases.push(withShortNames(f[1]!, f[7]!));
      this.aliasesEn.push(f[8]!);
      category[i] = remap[cat]!;
      const la = Number(f[4]);
      const lo = Number(f[5]);
      if (!f[4] || !f[5] || !Number.isInteger(la) || !Number.isInteger(lo)) throw new Error(`pois: line ${i} has point ${f[4]},${f[5]}`);
      lat[i] = la;
      lon[i] = lo;
      i++;
    }
    this.count += i;
    this.parts.push({
      idType: idType.subarray(0, i),
      idNum: idNum.subarray(0, i),
      category: category.subarray(0, i),
      lat: lat.subarray(0, i),
      lon: lon.subarray(0, i),
    });
  }

  finish(): PoiTable {
    const n = this.count;
    const cat = <T extends Uint8Array | Uint16Array | Int32Array | Float64Array>(
      make: (n: number) => T,
      pick: (p: PoiBuilder['parts'][number]) => T,
    ): T => {
      const out = make(n);
      let at = 0;
      for (const p of this.parts) {
        const v = pick(p);
        out.set(v as never, at);
        at += v.length;
      }
      return out;
    };
    const table: PoiTable = {
      count: n,
      idType: cat(
        k => new Uint8Array(k),
        p => p.idType,
      ),
      idNum: cat(
        k => new Float64Array(k),
        p => p.idNum,
      ),
      name: this.name.finish(),
      nameEn: this.nameEn.finish(),
      address: this.address.finish(),
      aliases: this.aliases.finish(),
      aliasesEn: this.aliasesEn.finish(),
      category: cat(
        k => new Uint16Array(k),
        p => p.category,
      ),
      lat: cat(
        k => new Int32Array(k),
        p => p.lat,
      ),
      lon: cat(
        k => new Int32Array(k),
        p => p.lon,
      ),
      categories: this.categories,
    };
    this.parts = [];
    return table;
  }
}

/** The name to show: the English name in English mode when the POI has one, else the Chinese name (English is best effort). */
export function poiName(t: PoiTable, i: number, lang: Lang): string {
  return (lang === 'en' && textAt(t.nameEn, i)) || textAt(t.name, i);
}

/** A POI's aliases as a list (Chinese, then English). */
export function aliasesOf(t: PoiTable, i: number): string[] {
  const out: string[] = [];
  for (const s of [textAt(t.aliases, i), textAt(t.aliasesEn, i)]) if (s) out.push(...s.split(';'));
  return out;
}
