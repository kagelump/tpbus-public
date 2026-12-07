// Offline only. Recover each route segment's lane layout from OSM tags by matching the routed road geometry (not the GPS trace)
// back to aligned OSM segments. The learner (observatory/obs/route_geometry.py) lets GPS pick one of these lanes; the lane's
// position always comes from here, so routes that share a lane are drawn in the same place and the line sits on the drawn road.
const lonM = 111320 * Math.cos((25 * Math.PI) / 180);
const metres = ([lon, lat]) => [(lon - 121) * lonM, (lat - 25) * 111320];
const CELL = 40;
const cell = v => Math.floor(v / CELL);
export const LANE_W = 3.25; // nominal lane width (m)

// A one-way street with a contraflow bus lane (oneway:bus=no, as on 信義路) is two-way for a bus.
const busTwoWay = tags =>
  /^no$/.test(tags['oneway:bus'] ?? tags['oneway:psv'] ?? '') ||
  /opposite_lane|opposite_track/.test(`${tags.busway ?? ''} ${tags['busway:left'] ?? ''} ${tags['busway:right'] ?? ''}`);
const isOneway = tags => !busTwoWay(tags) && (['yes', 'true', '1', '-1'].includes(tags.oneway) || tags.highway === 'busway');

/**
 * Lane layout for travel along (`forward`) or against a way: 'busway' for a separately mapped one-lane busway (the way itself is
 * the bus centreline), otherwise `{ c, d }`: lane centres in metres left of travel from the way centreline, left lane first, and the
 * index of the single designated bus lane (-1 if none). null when the direction is not legal or the lane count is unknown.
 */
export function lanesFor(tags, forward) {
  const one = isOneway(tags);
  if (one && forward === (tags.oneway === '-1')) return null;
  if (tags.highway === 'busway' && (Number(tags.lanes) === 1 || (!tags.lanes && one))) return 'busway';
  const dir = forward ? 'forward' : 'backward',
    oppDir = forward ? 'backward' : 'forward';
  const total = Number(tags.lanes);
  let n, opp;
  if (one) {
    if (!(total > 0)) return null;
    n = total;
    opp = 0;
  } else {
    n = Number(tags['lanes:' + dir]);
    opp = Number(tags['lanes:' + oppDir]);
    if (!(n > 0) || !(opp >= 0)) {
      // Untagged split: an even total halves; no lane count at all is one lane each way.
      if (total > 0 && total % 2 === 0) n = opp = total / 2;
      else if (!(total > 0)) n = opp = 1;
      else return null;
    }
  }
  const c = Array.from({ length: n }, (_, i) => ((n + opp) / 2 - opp - i - 0.5) * LANE_W);
  const bus = (tags['bus:lanes:' + dir] ?? tags['psv:lanes:' + dir] ?? (one ? (tags['bus:lanes'] ?? tags['psv:lanes']) : null))?.split('|');
  let d = -1;
  const at = bus?.indexOf('designated') ?? -1;
  if (at >= 0 && at === bus.lastIndexOf('designated')) {
    if (bus.length === n) d = at;
    // A lane count that disagrees with bus:lanes (松江路: lanes=2, bus:lanes=designated||) still places an edge lane unambiguously.
    else if (at === 0) d = 0;
    else if (at === bus.length - 1) d = n - 1;
  }
  return { c, d };
}

/**
 * Returns a matcher from routed points to `{ b, l }` in base vertex indices: `b` = [first, last] runs on a separate busway,
 * `l` = [first, last, signed carriageway chain id (negative = against the ways), designated index, ...lane centres] runs on one
 * direction of one chain (see carriagewayChains).
 */
const CHAIN_TAGS = [
  'name',
  'highway',
  'oneway',
  'lanes',
  'lanes:forward',
  'lanes:backward',
  'bus:lanes',
  'bus:lanes:forward',
  'bus:lanes:backward',
];

/**
 * Carriageway chains: ways that continue each other end to start (same orientation) with identical name and lane tags, as OSM
 * splits one road into many short ways. The learner pools GPS per chain, so one stretch of road gets one lane, not one per piece.
 * Returns way id -> chain id (the smallest way id in the chain).
 */
export function carriagewayChains(roads) {
  const parent = new Map(roads.map(r => [r.id, r.id]));
  const find = x => {
    while (parent.get(x) !== x) {
      parent.set(x, parent.get(parent.get(x)));
      x = parent.get(x);
    }
    return x;
  };
  const sigOf = tags => JSON.stringify(CHAIN_TAGS.map(k => tags[k] ?? null));
  const starts = new Map();
  for (const r of roads) {
    const k = r.geometry[0].join(',') + '|' + sigOf(r.tags);
    if (!starts.has(k)) starts.set(k, []);
    starts.get(k).push(r.id);
  }
  for (const r of roads) {
    if (!r.tags.name) continue;
    const next = starts.get(r.geometry.at(-1).join(',') + '|' + sigOf(r.tags)) ?? [];
    if (next.length !== 1) continue; // a fork or nothing: do not guess which way continues the road
    const a = find(r.id),
      b = find(next[0]);
    if (a !== b) parent.set(Math.max(a, b), Math.min(a, b));
  }
  return new Map(roads.map(r => [r.id, find(r.id)]));
}

export function laneConstraints(roads) {
  const grid = new Map();
  const chain = carriagewayChains(roads);
  for (const { id: way, tags, geometry } of roads) {
    const id = chain.get(way);
    const f = lanesFor(tags, true),
      r = lanesFor(tags, false);
    if (!f && !r) continue;
    const pts = geometry.map(metres);
    for (let i = 1; i < pts.length; i++) {
      const [ax, ay] = pts[i - 1],
        [bx, by] = pts[i];
      const dx = bx - ax,
        dy = by - ay,
        len = Math.hypot(dx, dy);
      if (!len) continue;
      const edge = { ax, ay, dx: dx / len, dy: dy / len, len, f: f && { way: id, lane: f }, r: r && { way: -id, lane: r } };
      for (let x = cell(Math.min(ax, bx) - 3); x <= cell(Math.max(ax, bx) + 3); x++)
        for (let y = cell(Math.min(ay, by) - 3); y <= cell(Math.max(ay, by) + 3); y++) {
          const key = x + ',' + y;
          if (!grid.has(key)) grid.set(key, []);
          grid.get(key).push(edge);
        }
    }
  }
  const at = (x, y, ux, uy) => {
    let nearest = 2.6, // 1.5 m simplification + metre quantization
      tag = null;
    for (const e of grid.get(cell(x) + ',' + cell(y)) ?? []) {
      const dot = ux * e.dx + uy * e.dy;
      if (Math.abs(dot) < 0.9) continue;
      const along = Math.min(e.len, Math.max(0, (x - e.ax) * e.dx + (y - e.ay) * e.dy));
      const dist = Math.hypot(x - e.ax - along * e.dx, y - e.ay - along * e.dy);
      if (dist < nearest) {
        nearest = dist;
        tag = dot > 0 ? e.f : e.r;
      }
    }
    return tag;
  };
  const sig = t => (t.lane === 'busway' ? 'busway' : JSON.stringify([t.way, t.lane.d, ...t.lane.c]));
  return points => {
    const p = points.map(metres),
      b = [],
      l = [];
    for (let i = 1; i < p.length; i++) {
      const [ax, ay] = p[i - 1],
        dx = p[i][0] - ax,
        dy = p[i][1] - ay,
        len = Math.hypot(dx, dy);
      if (!len) continue;
      // Simplification drops collinear nodes, so one routed segment can span several ways: take the layout covering most of it,
      // if at least 80% of the segment lies on some mapped lane layout (junction boxes need not).
      const n = Math.max(2, Math.ceil(len / 6));
      const votes = new Map();
      let matched = 0;
      for (let j = 0; j < n; j++) {
        const t = (j + 0.5) / n,
          match = at(ax + t * dx, ay + t * dy, dx / len, dy / len);
        if (!match) continue;
        matched++;
        const k = sig(match),
          v = votes.get(k);
        if (v) v.count++;
        else votes.set(k, { count: 1, tag: match });
      }
      if (matched < 0.8 * n) continue;
      const top = [...votes.values()].sort((x, y) => y.count - x.count)[0];
      // A busway is kept exactly only when the whole segment is on it.
      if (top.tag.lane === 'busway' && top.count < n) continue;
      const tag = top.tag;
      const busway = tag.lane === 'busway',
        ranges = busway ? b : l,
        values = busway ? [] : [tag.way, tag.lane.d, ...tag.lane.c],
        prev = ranges.at(-1);
      if (prev && prev[1] === i - 1 && String(prev.slice(2)) === String(values)) prev[1] = i;
      else ranges.push([i - 1, i, ...values]);
    }
    return { b, l };
  };
}

/** Overlay keys whose lane layout changed since the overlay was learned (the overlay drew lanes that no longer exist). */
export function staleLaneKeys(oldLanes, newLanes, overlay) {
  return Object.keys(overlay?.patterns ?? {}).filter(k => JSON.stringify(oldLanes[k] ?? null) !== JSON.stringify(newLanes[k] ?? null));
}

/** FNV-1a (32-bit) of a pattern's encoded base geometry: a lane entry is only valid for the geometry it was matched against. */
export function geometryFingerprint(p) {
  const s = JSON.stringify(p);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return h >>> 0;
}
