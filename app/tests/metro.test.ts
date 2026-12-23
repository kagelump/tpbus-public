import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  complexOf,
  firstLastAt,
  formatServiceMinute,
  headwayAt,
  metroLineName,
  metroStationName,
  parseMetroNetwork,
  rideSeconds,
  serviceTime,
  transferMinutes,
  type MetroNetwork,
} from '../src/core/metro';

const raw = readFileSync(new URL('../public/geo/metro.json', import.meta.url));
const net = parseMetroNetwork(JSON.parse(raw.toString('utf8'))) as MetroNetwork;

// Taipei wall-clock to epoch ms (UTC+8).
const taipei = (iso: string) => Date.parse(`${iso}+08:00`);

const KX = 111320 * Math.cos((25.05 * Math.PI) / 180),
  KY = 110574;
const metres = (a: readonly [number, number], b: readonly [number, number]) => Math.hypot((a[0] - b[0]) * KX, (a[1] - b[1]) * KY);
function toSegment(p: readonly [number, number], a: readonly [number, number], b: readonly [number, number]) {
  const ax = a[0] * KX,
    ay = a[1] * KY,
    dx = b[0] * KX - ax,
    dy = b[1] * KY - ay,
    px = p[0] * KX - ax,
    py = p[1] * KY - ay,
    L = dx * dx + dy * dy;
  const t = L ? Math.max(0, Math.min(1, (px * dx + py * dy) / L)) : 0;
  return Math.hypot(px - t * dx, py - t * dy);
}

describe('bundled metro network (public/geo/metro.json)', () => {
  it('parses whole: no row is dropped', () => {
    const j = JSON.parse(raw.toString('utf8')) as Record<string, unknown[]>;
    for (const k of ['lines', 'stations', 'shapes', 'patterns', 'headways', 'firstLast', 'transfers', 'exits'] as const)
      expect(net[k].length, k).toBe(j[k]!.length);
  });

  it('has every operating station of each operator (counts as TDX lists them, 2026-12-10)', () => {
    const per = new Map<string, number>();
    for (const s of net.stations) {
      const op = net.lineById.get(s.lines[0]!)!.operator;
      per.set(op, (per.get(op) ?? 0) + 1);
    }
    expect(Object.fromEntries(per)).toEqual({ TRTC: 122, NTMC: 26, NTDLRT: 14, NTALRT: 9, TYMC: 22 });
    expect(net.lines.map(l => l.id).sort()).toEqual(['A', 'BL', 'BR', 'G', 'K', 'LB', 'O', 'R', 'V', 'Y']);
    for (const l of net.lines) expect(l.colour, l.id).toMatch(/^#[0-9A-F]{6}$/);
    for (const s of net.stations) expect(s.lines.length, s.id).toBeGreaterThan(0);
  });

  it('draws every station on each of its lines, and every station mark sits on the track', () => {
    for (const s of net.stations)
      for (const line of s.lines) {
        const on = net.shapes.filter(sh => sh.line === line && sh.stations.includes(s.id));
        expect(on.length, `${s.id} on ${line}`).toBeGreaterThan(0);
      }
    let worstMark = 0;
    const offsets: number[] = [];
    for (const sh of net.shapes) {
      sh.stations.forEach((id, i) => {
        const s = net.stationById.get(id)!;
        const v = sh.coords[sh.stationVertex[i]!]!;
        offsets.push(metres(v, [s.lon, s.lat]));
        // the mark is a vertex of the drawn line, so it is on it by construction: check the vertex order follows the stations
        if (i > 0) expect(sh.stationVertex[i]!, `${sh.line} ${id}`).toBeGreaterThan(sh.stationVertex[i - 1]!);
      });
      for (let i = 1; i < sh.coords.length; i++) worstMark = Math.max(worstMark, metres(sh.coords[i - 1]!, sh.coords[i]!));
    }
    offsets.sort((a, b) => a - b);
    // TDX positions are station buildings: most within 30 m of the track, the worst (大安, an elevated/underground interchange) ~125 m.
    expect(offsets[Math.floor(offsets.length * 0.8)]!).toBeLessThan(30);
    expect(offsets[offsets.length - 1]!).toBeLessThan(150);
    // no straight jumps across town: track between stations follows the shape
    expect(worstMark).toBeLessThan(2500);
  });

  it('every station lies within 150 m of its own line (point to segment)', () => {
    for (const s of net.stations)
      for (const line of s.lines) {
        let best = Infinity;
        for (const sh of net.shapes.filter(x => x.line === line))
          for (let i = 1; i < sh.coords.length; i++) best = Math.min(best, toSegment([s.lon, s.lat], sh.coords[i - 1]!, sh.coords[i]!));
        expect(best, `${s.id} to ${line}`).toBeLessThan(150);
      }
  });

  it('times every hop of every pattern, with plausible end-to-end rides', () => {
    for (const p of net.patterns) {
      expect(p.runSeconds.length, p.id).toBe(p.stations.length - 1);
      for (const r of p.runSeconds) expect(r, p.id).toBeGreaterThanOrEqual(45);
      for (const r of p.runSeconds) expect(r, p.id).toBeLessThan(15 * 60);
    }
    const end = (id: string) =>
      rideSeconds(net.patternById.get(id)!, net.patternById.get(id)!.stations[0]!, net.patternById.get(id)!.stations.at(-1)!)! / 60;
    expect(end('BL-1:0')).toBeGreaterThan(44); // official 48 min, 頂埔-南港展覽館
    expect(end('BL-1:0')).toBeLessThan(52);
    expect(end('A-x:0:A13')).toBeGreaterThan(30); // express to Terminal 2, ~36 min
    expect(end('A-x:0:A13')).toBeLessThan(42);
    expect(end('V-1:0')).toBeGreaterThan(15);
  });

  it("has headways for every pattern, and all day for each line's main service", () => {
    for (const p of net.patterns)
      expect(
        net.headways.some(h => h.pattern === p.id && h.days & 1),
        `${p.id} weekday`,
      ).toBe(true);
    const wed = taipei('2026-12-16T12:00:00'),
      sun = taipei('2026-12-20T12:00:00');
    const main = ['BL-1', 'BR-1', 'G-1', 'O-1', 'O-2', 'R-1', 'R-2', 'R-3', 'G-3', 'Y-1', 'LB', 'V-1', 'V-2', 'K-1'].flatMap(r => [
      `${r}:0`,
      `${r}:1`,
    ]);
    for (const id of [...main, 'A-c:0:A22', 'A-c:1:A1', 'A-x:0:A13']) {
      expect(headwayAt(net, id, wed), `${id} weekday`).not.toBeNull();
      expect(headwayAt(net, id, sun), `${id} weekend`).not.toBeNull();
    }
    expect(headwayAt(net, 'G-2:0', wed)).toBeNull(); // 台電大樓 short turns run in the peaks only
    expect(headwayAt(net, 'BL-1:0', taipei('2026-12-16T08:00:00'))).toEqual({ min: 6, max: 6 }); // weekday peak, published
    expect(headwayAt(net, 'BL-1:0', taipei('2026-12-16T03:00:00'))).toBeNull(); // no trains at 3 am
    // the published table stops at 24:00, but the last trains run on past midnight
    expect(headwayAt(net, 'BL-1:0', taipei('2026-12-17T00:15:00'))).not.toBeNull();
    // timetable-derived windows end at the last train, not at the end of its hour
    const vLast = Math.max(...net.firstLast.filter(f => f.station === 'V01' && f.destination === 'V11' && f.days & 4).map(f => f.last));
    expect(vLast).toBeLessThan(1485);
    expect(headwayAt(net, 'V-1:0', taipei('2026-12-17T00:45:00'))).toBeNull();
  });

  it('times a terminus hop the same both ways (no dwell counted twice)', () => {
    const k0 = net.patternById.get('K-1:0')!,
      k1 = net.patternById.get('K-1:1')!;
    expect(rideSeconds(k0, k0.stations[0]!, k0.stations.at(-1)!)).toBe(rideSeconds(k1, k1.stations[0]!, k1.stations.at(-1)!));
  });

  it('knows first and last trains, last trains running past midnight', () => {
    const fl = firstLastAt(net, 'BL12', 'BL23', taipei('2026-12-16T12:00:00'))!;
    expect(fl.first).toBeGreaterThanOrEqual(5 * 60 + 30);
    expect(fl.first).toBeLessThan(6 * 60 + 30);
    expect(fl.last).toBeGreaterThan(1440);
    expect(formatServiceMinute(fl.last)).toMatch(/^00:/);
    // the light rail's come from its timetables
    expect(firstLastAt(net, 'V01', 'V11', taipei('2026-12-16T12:00:00'))).not.toBeNull();
    // every station has one for some destination
    const has = new Set(net.firstLast.map(f => f.station));
    for (const p of net.patterns) for (const s of p.stations.slice(0, -1)) expect(has.has(s), `${s} (${p.id})`).toBe(true);
  });

  it('groups interchanges into complexes with a walk for every change', () => {
    expect(
      complexOf(net, 'R10')
        .map(s => s.id)
        .sort(),
    ).toEqual(['A1', 'BL12', 'R10']);
    expect(
      complexOf(net, 'Y16')
        .map(s => s.id)
        .sort(),
    ).toEqual(['BL07', 'Y16']);
    expect(
      complexOf(net, 'Y17')
        .map(s => s.id)
        .sort(),
    ).toEqual(['BL08', 'Y17']); // 新埔 / 新埔民生
    expect(
      complexOf(net, 'V01')
        .map(s => s.id)
        .sort(),
    ).toEqual(['R27', 'V01']);
    // the Airport MRT's names end in 站 (三重站 / 三重)
    expect(
      complexOf(net, 'A2')
        .map(s => s.id)
        .sort(),
    ).toEqual(['A2', 'O15']);
    expect(
      complexOf(net, 'A3')
        .map(s => s.id)
        .sort(),
    ).toEqual(['A3', 'Y20']);
    expect(
      complexOf(net, 'K09')
        .map(s => s.id)
        .sort(),
    ).toEqual(['K09', 'Y08']);
    for (const [, members] of net.complexes)
      for (const a of members)
        for (const b of members) if (a !== b) expect(transferMinutes(net, a.id, b.id), `${a.id}->${b.id}`).not.toBeNull();
    expect(transferMinutes(net, 'BL07', 'Y16')).toEqual({ from: 'BL07', to: 'Y16', minutes: 11, estimated: false, throughGates: false }); // Taipei Metro's figure
    expect(transferMinutes(net, 'A1', 'R10')!.estimated).toBe(true);
    for (const [a, b] of [
      ['A2', 'O15'],
      ['O15', 'A2'],
      ['A3', 'Y20'],
      ['Y20', 'A3'],
    ])
      expect(transferMinutes(net, a!, b!), `${a}->${b}`).toMatchObject({ estimated: true });
  });

  it('lists on each station only the lines a kept pattern serves there', () => {
    for (const st of net.stations)
      for (const l of st.lines)
        expect(
          net.patterns.some(p => p.line === l && p.stations.includes(st.id)),
          `${st.id} ${l}`,
        ).toBe(true);
  });

  it('marks the changes that pass fare gates', () => {
    const gated = new Set(net.transfers.filter(t => t.throughGates).map(t => [t.from, t.to].sort().join('-')));
    expect([...gated].sort()).toEqual(['A1-BL12', 'A1-R10', 'A2-O15', 'A3-Y20', 'K09-Y08', 'R27-V01']);
    expect(transferMinutes(net, 'BL01', 'LB01')!.throughGates).toBe(false); // Sanying shares Taipei Metro's paid area
  });

  it('lists exits for the heavy-rail stations', () => {
    expect(net.exits.length).toBeGreaterThan(500);
    expect(net.exits.filter(e => e.station === 'BL12').length).toBeGreaterThan(5);
    // A feed error put one 象山 exit ~3 km away; the build drops any exit over 800 m from its station.
    for (const e of net.exits) {
      const s = net.stationById.get(e.station)!;
      const m = Math.hypot((e.lon - s.lon) * 111320 * Math.cos((s.lat * Math.PI) / 180), (e.lat - s.lat) * 110540);
      expect(m, `${e.station} ${e.exit}`).toBeLessThanOrEqual(800);
    }
  });

  it('stays small: under 150 KB gzipped', () => {
    expect(gzipSync(raw, { level: 9 }).length).toBeLessThan(150_000);
  });
});

describe('parseMetroNetwork', () => {
  const file = {
    version: 1,
    snapshot: '2026-12-10',
    license: 'OGDL',
    lines: [['R', '淡水信義線', 'Tamsui-Xinyi Line', '#D90023', 'TRTC'], ['bad'], 'x'],
    stations: [
      ['R10', 'R10', '台北車站', 'Taipei Main Station', 121.5168, 25.0461, ['R']],
      ['R11', 'R11', '中山', '', 121.5204, 25.0527, ['R']],
      ['R11', 'R11', 'duplicate', '', 121, 25, ['R']],
      ['bad', 'bad', 'no position', '', 'x', 25, ['R']],
    ],
    shapes: [
      ['R', ['R10', 'R11'], [0, 1], [121.5168, 25.0461, 121.5204, 25.0527]],
      ['R', ['R10'], [5], [121, 25, 121.1, 25.1]],
    ],
    patterns: [
      ['R-1:0', 'R', 0, '', ['R10', 'R11'], [120], [0, 0]],
      ['R-1:1', 'R', 1, '', ['R11', 'R10'], [120, 1], [0, 0]],
    ],
    headways: [
      [
        'R-1:0',
        31,
        [
          [360, 1440, 6, 8],
          [10, 5, 1, 1],
        ],
      ],
    ],
    firstLast: [
      ['R10', 'R11', 31, 360, 1460],
      ['R10', 'nowhere', 31, 360, 1460],
    ],
    transfers: [
      ['R10', 'R11', 3, 1, 1],
      ['R10', 'nowhere', 3, 0],
    ],
    exits: [['R10', 'M1', 121.517, 25.046, 1]],
  };

  it('reads rows, skipping duplicates, malformed rows and rows naming unknown ids', () => {
    const n = parseMetroNetwork(file)!;
    expect(n.lines.map(l => l.id)).toEqual(['R']);
    expect(n.stations.map(s => s.id)).toEqual(['R10', 'R11']);
    expect(n.shapes).toHaveLength(1);
    expect(n.patterns.map(p => p.id)).toEqual(['R-1:0']);
    expect(n.headways[0]!.windows).toEqual([{ start: 360, end: 1440, min: 6, max: 8 }]);
    expect(n.transfers).toEqual([{ from: 'R10', to: 'R11', minutes: 3, estimated: true, throughGates: true }]);
    expect(n.firstLast.map(f => f.destination)).toEqual(['R11']);
    expect(n.exits[0]).toMatchObject({ exit: 'M1', elevator: true });
  });

  it('rejects a file that is not a network', () => {
    expect(parseMetroNetwork(null)).toBeNull();
    expect(parseMetroNetwork({ version: 2, stations: [], lines: [] })).toBeNull();
    expect(parseMetroNetwork({ version: 1 })).toBeNull();
  });

  it('names fall back to Chinese where the source has no English', () => {
    const n = parseMetroNetwork(file)!;
    expect(metroStationName(n.stationById.get('R10')!, 'en')).toBe('Taipei Main Station');
    expect(metroStationName(n.stationById.get('R11')!, 'en')).toBe('中山');
    expect(metroLineName(n.lineById.get('R')!, 'zh-Hant')).toBe('淡水信義線');
  });
});

describe('service time', () => {
  it('puts the small hours on the previous service day', () => {
    expect(serviceTime(taipei('2026-12-16T00:30:00'))).toEqual({ dayBit: 1 << 1, minute: 1470 }); // Wed 00:30 is Tuesday's
    expect(serviceTime(taipei('2026-12-21T08:00:00'))).toEqual({ dayBit: 1, minute: 480 }); // Monday
    expect(serviceTime(taipei('2026-12-20T08:00:00')).dayBit).toBe(1 << 6); // Sunday
    expect(formatServiceMinute(1470)).toBe('00:30');
  });

  it('puts a public holiday on the published holiday service, to the end of its night', () => {
    expect(serviceTime(taipei('2026-12-25T08:00:00'))).toEqual({ dayBit: 1 << 7, minute: 480 }); // a Friday
    expect(serviceTime(taipei('2026-12-26T00:30:00'))).toEqual({ dayBit: 1 << 7, minute: 1470 });
    expect(serviceTime(taipei('2026-12-25T00:30:00'))).toEqual({ dayBit: 1 << 3, minute: 1470 }); // still Thursday's
    const [fri, sat, holiday] = ['18', '19', '25'].map(d => taipei(`2026-12-${d}T08:00:00`)) as [number, number, number];
    for (const { id } of net.patterns) expect(headwayAt(net, id, holiday), id).toEqual(headwayAt(net, id, sat));
    expect(headwayAt(net, 'BL-1:0', holiday)).not.toEqual(headwayAt(net, 'BL-1:0', fri));
    expect(headwayAt(net, 'G-2:0', fri)).not.toBeNull(); // the weekday peaks' short turns
    expect(headwayAt(net, 'G-2:0', holiday)).toBeNull();
  });
});
