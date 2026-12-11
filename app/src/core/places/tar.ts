// A minimal reader for the uncompressed tar files that tpbus-geodata publishes (ustar, regular files only). The release's
// `.tar.br`/`.tar.zst` encodings are undone before this (the platform's decompressor); this only splits the archive into files.
// Each file is a view into the input bytes, not a copy.

const BLOCK = 512;

function field(buf: Uint8Array, at: number, len: number): string {
  let end = at;
  while (end < at + len && buf[end] !== 0) end++;
  let s = '';
  for (let i = at; i < end; i++) s += String.fromCharCode(buf[i]!);
  return s;
}

/** Splits a tar archive into its regular files, by name. Throws on a truncated archive or a bad header checksum. */
export function readTar(buf: Uint8Array): Map<string, Uint8Array> {
  const files = new Map<string, Uint8Array>();
  let at = 0;
  while (at + BLOCK <= buf.length) {
    // two zero blocks end the archive; one is enough to stop reading
    let empty = true;
    for (let i = at; i < at + BLOCK; i++)
      if (buf[i] !== 0) {
        empty = false;
        break;
      }
    if (empty) break;
    let sum = 0;
    for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 32 : buf[at + i]!;
    const want = parseInt(field(buf, at + 148, 8).trim(), 8);
    if (sum !== want) throw new Error(`tar: bad header checksum at ${at}`);
    const prefix = field(buf, at + 345, 155);
    const name = (prefix ? prefix + '/' : '') + field(buf, at + 0, 100);
    const size = parseInt(field(buf, at + 124, 12).trim() || '0', 8);
    const type = buf[at + 156];
    const start = at + BLOCK;
    if (start + size > buf.length) throw new Error(`tar: ${name} is truncated`);
    // '0' or NUL is a regular file; directories, links and pax headers are skipped
    if (type === 0x30 || type === 0) files.set(name, buf.subarray(start, start + size));
    at = start + Math.ceil(size / BLOCK) * BLOCK;
  }
  return files;
}

/** A file of the archive; throws when it is missing (a missing file must not read as an empty one). */
export function member(files: Map<string, Uint8Array>, name: string): Uint8Array {
  const f = files.get(name);
  if (!f) throw new Error(`tar: no ${name}`);
  return f;
}
