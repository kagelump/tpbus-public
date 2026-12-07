// Reads `xcrun xctrace export --xpath ...table[@schema=...]` output: one schema (its column mnemonics) and rows of values. The export
// compresses repeats: an element carries id="N" the first time and later appears as <tag ref="N"/>, nested elements included (a
// <process> holds a <pid>), so every id is registered wherever it appears. A small tag scanner suffices: the export has no CDATA,
// comments or mixed content inside rows.

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unescape = s => s.replace(/&(amp|lt|gt|quot|apos);/g, (_, e) => ENT[e]);
const attrsOf = s => {
  const out = {};
  for (const m of s.matchAll(/([\w:-]+)="([^"]*)"|([\w:-]+)='([^']*)'/g)) out[m[1] ?? m[3]] = unescape(m[2] ?? m[4]);
  return out;
};

/** Parse into a tree of { tag, attrs, children, text }. */
export function parseXml(xml) {
  const root = { tag: '#root', attrs: {}, children: [], text: '' };
  const stack = [root];
  const re = /<(\/?)([\w:-]+)([^>]*?)(\/?)>|([^<]+)|<\?[^>]*\?>/g;
  for (const m of xml.matchAll(re)) {
    const top = stack[stack.length - 1];
    if (m[5] !== undefined) {
      top.text += unescape(m[5]);
      continue;
    }
    if (!m[2]) continue; // processing instruction
    if (m[1]) {
      stack.pop();
      continue;
    }
    const el = { tag: m[2], attrs: attrsOf(m[3]), children: [], text: '' };
    top.children.push(el);
    if (!m[4]) stack.push(el);
  }
  return root;
}

const find = (el, tag) => {
  if (el.tag === tag) return el;
  for (const c of el.children) {
    const f = find(c, tag);
    if (f) return f;
  }
  return null;
};

/**
 * One exported table, row by row: calls `onRow(row)` with each row as mnemonic -> cell, a cell being null (a <sentinel/>) or
 * { tag, fmt, attrs, value, children } with refs resolved. `value` is the element's text (numbers as numbers when they look like one).
 * Rows are parsed one at a time, so a large export (a Time Profiler table runs to hundreds of MB) never becomes one tree. Returns the
 * column mnemonics.
 */
export function eachRow(xml, onRow) {
  const schemaAt = xml.indexOf('<schema'),
    schemaEnd = xml.indexOf('</schema>');
  if (schemaAt < 0 || schemaEnd < 0) throw Error('xctrace export: no <schema> in the output');
  const schema = find(parseXml(xml.slice(schemaAt, schemaEnd + 9)), 'schema');
  const columns = schema.children.filter(c => c.tag === 'col').map(c => c.children.find(k => k.tag === 'mnemonic')?.text.trim());
  const ids = new Map();
  const resolve = el => {
    if (el.attrs.ref !== undefined) {
      const hit = ids.get(el.attrs.ref);
      if (!hit) throw Error(`xctrace export: ref ${el.attrs.ref} before its id`);
      return hit;
    }
    if (el.tag === 'sentinel') return null;
    const text = el.text.trim();
    const cell = {
      tag: el.tag,
      fmt: el.attrs.fmt ?? text,
      attrs: el.attrs,
      value: text !== '' && /^-?\d+(\.\d+)?$/.test(text) ? Number(text) : text,
      children: el.children.map(resolve),
    };
    if (el.attrs.id !== undefined) ids.set(el.attrs.id, cell);
    return cell;
  };
  const re = /<row>([\s\S]*?)<\/row>|<row\/>/g;
  re.lastIndex = schemaEnd;
  for (let m; (m = re.exec(xml));) {
    const cells = m[1] === undefined ? [] : parseXml(m[1]).children.map(resolve);
    const row = {};
    columns.forEach((c, i) => (row[c] = cells[i] ?? null));
    onRow(row);
  }
  return columns;
}

/** One exported table, all rows in memory: { columns, rows } (see eachRow). */
export function readTable(xml) {
  const rows = [];
  const columns = eachRow(xml, r => rows.push(r));
  return { columns, rows };
}

/** `fmt` of a process cell is "name (pid)"; the pid is also a child. */
export function processOf(cell) {
  if (!cell) return null;
  const pid = cell.children.find(c => c?.tag === 'pid')?.value;
  const m = /^(.*) \((\d+)\)$/.exec(cell.fmt);
  return { name: m ? m[1] : cell.fmt, pid: typeof pid === 'number' ? pid : m ? Number(m[2]) : NaN };
}

/** The recording's start (epoch ms) from `xctrace export --toc`. */
export function traceStartMs(tocXml) {
  const m = /<start-date>([^<]+)<\/start-date>/.exec(tocXml);
  if (!m) throw Error('xctrace toc: no <start-date>');
  const t = Date.parse(m[1]);
  if (!Number.isFinite(t)) throw Error(`xctrace toc: unreadable start-date ${m[1]}`);
  return t;
}
