// Just enough PNG decoding to check a simulator or emulator screenshot for a drawn map (no image dependency in the repo).
// Handles what `simctl io screenshot` and `adb exec-out screencap -p` write: 8-bit, non-interlaced, greyscale, RGB or RGBA.
import { inflateSync } from 'node:zlib';

const SIGNATURE = '89504e470d0a1a0a';
const CHANNELS = { 0: 1, 2: 3, 4: 2, 6: 4 };

/** @returns {{ width: number, height: number, channels: number, data: Uint8Array }} the unfiltered pixel rows */
export function decodePng(buf) {
  if (buf.subarray(0, 8).toString('hex') !== SIGNATURE) throw Error('not a PNG');
  let width = 0,
    height = 0,
    channels = 0;
  const idat = [];
  for (let at = 8; at < buf.length;) {
    const len = buf.readUInt32BE(at),
      type = buf.toString('latin1', at + 4, at + 8),
      body = buf.subarray(at + 8, at + 8 + len);
    if (type === 'IHDR') {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      const depth = body[8],
        colour = body[9],
        interlace = body[12];
      channels = CHANNELS[colour] ?? 0;
      if (depth !== 8 || !channels || interlace) throw Error(`unsupported PNG (depth ${depth}, colour ${colour}, interlace ${interlace})`);
    } else if (type === 'IDAT') idat.push(body);
    else if (type === 'IEND') break;
    at += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat)),
    stride = width * channels,
    data = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)],
      src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)),
      row = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? data[row + x - channels] : 0,
        b = y ? data[row - stride + x] : 0,
        c = x >= channels && y ? data[row - stride + x - channels] : 0;
      let v = src[x];
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c,
          pa = Math.abs(p - a),
          pb = Math.abs(p - b),
          pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      } else if (filter !== 0) throw Error(`bad PNG filter ${filter}`);
      data[row + x] = v & 255;
    }
  }
  return { width, height, channels, data };
}

/**
 * How much of a screen region has detail: the share of its tiles whose luminance varies by more than a few levels. A drawn street map is
 * detail nearly everywhere (roads, labels, blocks); a blank or white page, a flat colour and the loading screen (one centred image on a
 * flat background) are almost none. Region and result are fractions of the image.
 */
export function detailShare(png, region = { left: 0.05, top: 0.12, right: 0.95, bottom: 0.55 }, tile = 24) {
  const { width, height, channels, data } = png;
  const x0 = Math.floor(region.left * width),
    x1 = Math.floor(region.right * width),
    y0 = Math.floor(region.top * height),
    y1 = Math.floor(region.bottom * height);
  const luma = (x, y) => {
    const i = (y * width + x) * channels;
    return channels < 3 ? data[i] : (data[i] * 3 + data[i + 1] * 6 + data[i + 2]) / 10;
  };
  let tiles = 0,
    detailed = 0;
  for (let ty = y0; ty + tile <= y1; ty += tile)
    for (let tx = x0; tx + tile <= x1; tx += tile) {
      let min = 255,
        max = 0;
      for (let y = ty; y < ty + tile; y += 3)
        for (let x = tx; x < tx + tile; x += 3) {
          const l = luma(x, y);
          if (l < min) min = l;
          if (l > max) max = l;
        }
      tiles++;
      if (max - min > 12) detailed++;
    }
  return tiles ? detailed / tiles : 0;
}

/** The threshold the runner applies to `detailShare` for "the map is drawn" (calibrated on iOS and Android screenshots; see README). */
export const MAP_DRAWN_MIN_DETAIL = 0.35;

/** Mean RGB of the same region `detailShare` reads: enough to tell two map colour schemes apart. */
export function meanColour(png, region = { left: 0.05, top: 0.12, right: 0.95, bottom: 0.55 }) {
  const { width, height, channels, data } = png;
  const sum = [0, 0, 0];
  let n = 0;
  for (let y = Math.floor(region.top * height); y < Math.floor(region.bottom * height); y += 4)
    for (let x = Math.floor(region.left * width); x < Math.floor(region.right * width); x += 4) {
      const i = (y * width + x) * channels;
      for (let c = 0; c < 3; c++) sum[c] += data[i + (channels < 3 ? 0 : c)];
      n++;
    }
  return sum.map(v => v / Math.max(1, n));
}
