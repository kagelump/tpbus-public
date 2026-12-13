// Offline: which stop pins to move to the kerb, and where. The cities publish one coordinate per boarding location; a few sit in the
// carriageway, some on the wrong half of the road (Taipei's 成功中學(林森) northbound is 5 m from the WEST kerb of a 21 m road). A pin moves
// only when every signal agrees, and then only sideways, onto the OSM sidewalk line on the kerb its buses stop at:
//   - the drawn route lines serving it agree on the direction of travel (within 25°), and the published compass bearing agrees too (60°);
//   - no OSM bus platform, inferred median island, busway or bus-lane tag near it (a median stop is meant to be in the road);
//   - its carriageway is the nearest road running that way within 25 m, and the pin is inside it (half its width + 2 m); a one-way road counts
//     only for pins right of its centreline, and never when it is one half of a dual carriageway (where median stops are);
//   - an OSM sidewalk (footway=sidewalk) runs alongside on the right of travel, with no other carriageway in between;
//   - the pin is more than 1.5 m short of that sidewalk, the move is at most 18 m, and no crossing road passes within 10 m (junctions,
//     ramps), and the road is not a motorway;
//   - its route neighbours (previous and next stops) stand on their own kerb side: a run of left-of-centre pins is a median corridor that
//     OSM has not tagged (八德路, 南港路), not a run of mistakes;
//   - a pin on the wrong half of the road also needs every same-name stop within 100 m to be measured right of centre (a pair of
//     left-of-centre pins is more likely a misdrawn road than two misplaced pins; an unmeasured one may be a median stop).
// The pin keeps its position along the road. Scripts: build-pin-fixes.mjs (CLI); the app applies the list with core/pin-fixes.ts.
import { CARRIAGEWAY, underground, roadWidthM, Grid } from '../src/core/street.ts';
import { decodePattern, hashIds } from '../src/core/geometry/roadshapes.ts';

export const SNAP = {
  shapeAgreeDeg: 25,
  bearingAgreeDeg: 60,
  shapeLookM: 20,
  parallelDeg: 20,
  roadNearM: 35,
  roadMaxM: 25,
  sidewalkNearM: 40,
  sidewalkMinM: 2,
  sidewalkMaxM: 30,
  kerbSlackM: 1.5,
  maxMoveM: 18,
  junctionM: 10,
  pairM: 100,
  inRoadSlackM: 2,
};
const R = Math.PI / 180,
  LAT0 = 25.04,
  LON0 = 121.55,
  KX = 111195 * Math.cos(LAT0 * R),
  KY = 111195;
const m = ([lon, lat]) => [(lon - LON0) * KX, (lat - LAT0) * KY],
  back = ([x, y]) => [LON0 + x / KX, LAT0 + y / KY];
const BEAR = { N: 0, NE: 45, E: 90, SE: 135, S: 180, SW: 225, W: 270, NW: 315 };
export const hasBusLane = t =>
  t.highway === 'busway' ||
  Object.keys(t).some(k => /^(bus|psv):lanes|^busway|^lanes:(bus|psv)/.test(k) && /designated|lane|[1-9]/.test(t[k]));
const oneWayFwd = t => t.oneway === 'yes' || t.oneway === '1',
  oneWayRev = t => t.oneway === '-1';

function grid(lines) {
  const g = new Grid();
  lines.forEach((w, r) => {
    for (let i = 1; i < w.p.length; i++) g.add(w.p[i - 1], w.p[i], { r, i });
  });
  return g;
}
/** Segments of `lines` alongside p (its foot inside the segment) within maxD: `off` = how far right of the pin (along travel u) the line runs. */
function alongside(g, lines, p, u, maxD) {
  const o = [];
  for (const c of g.near(p, 1)) {
    const w = lines[c.r],
      a = w.p[c.i - 1],
      e = w.p[c.i],
      dx = e[0] - a[0],
      dy = e[1] - a[1],
      L = Math.hypot(dx, dy);
    if (!L) continue;
    const t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (L * L);
    if (t < -0.02 || t > 1.02) continue;
    const cos = (dx * u[0] + dy * u[1]) / L;
    if (Math.abs(cos) < Math.cos(SNAP.parallelDeg * R)) continue;
    const q = [a[0] + dx * t, a[1] + dy * t],
      d = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (d > maxD) continue;
    o.push({ w, cos, d, off: (q[0] - p[0]) * u[1] - (q[1] - p[1]) * u[0] });
  }
  return o;
}

/** A carriageway crossing the direction of travel within SNAP.junctionM of p. */
function crossingNear(g, lines, p, u) {
  for (const c of g.near(p, 1)) {
    const w = lines[c.r],
      a = w.p[c.i - 1],
      e = w.p[c.i],
      dx = e[0] - a[0],
      dy = e[1] - a[1],
      L = Math.hypot(dx, dy);
    if (!L || Math.abs((dx * u[0] + dy * u[1]) / L) > Math.cos(45 * R)) continue;
    const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (L * L)));
    if (Math.hypot(a[0] + dx * t - p[0], a[1] + dy * t - p[1]) < SNAP.junctionM) return true;
  }
  return false;
}

/** Travel direction (unit, metres east/north) at each location, per pattern serving it, from the drawn route lines. */
function travelDirections(index, shapes) {
  const dirs = new Map();
  for (const [k, seq] of Object.entries(index.sequences)) {
    const e = shapes[k];
    // a shape built for another stop list would put these stops at other places on the line (the app checks the same before drawing)
    if (!e || e.s.length !== seq.length || e.h !== hashIds(seq.map(v => v.locationId))) continue;
    const { pts, stopIdx } = decodePattern(e),
      P = pts.map(q => m([q.lon, q.lat]));
    seq.forEach((v, i) => {
      const s = stopIdx[i];
      if (s === undefined || s < 0 || s >= P.length) return;
      const walk = st => {
        let j = s,
          d = 0;
        while (j + st >= 0 && j + st < P.length && d < SNAP.shapeLookM) {
          d += Math.hypot(P[j + st][0] - P[j][0], P[j + st][1] - P[j][1]);
          j += st;
        }
        return P[j];
      };
      const a = walk(-1),
        b = walk(1),
        dx = b[0] - a[0],
        dy = b[1] - a[1],
        n = Math.hypot(dx, dy);
      if (n < SNAP.shapeLookM / 2) return;
      (dirs.get(v.locationId) ?? dirs.set(v.locationId, []).get(v.locationId)).push([dx / n, dy / n]);
    });
  }
  return dirs;
}

/**
 * The pins to move. `roads`/`sidewalks`: OSM ways ({tags, geometry: [lon, lat][]}); `index`: the static index with the source coordinates;
 * `platformLocs`: location ids with an OSM platform or inferred median island; `shapes`: drawn route patterns by `routeId:direction`.
 * Returns the fixes ({id, from, to}) and how many locations each rule turned away.
 */
export function planPinFixes({ roads, sidewalks, index, platformLocs, shapes }) {
  const ways = roads
      .filter(r => CARRIAGEWAY.has(r.tags.highway ?? '') && !underground(r.tags))
      .map(r => ({ t: r.tags, id: r.id, p: r.geometry.map(m) })),
    gw = grid(ways);
  const sws = sidewalks.filter(s => !underground(s.tags ?? {}) && s.geometry.length > 1).map(s => ({ p: s.geometry.map(m) })),
    gs = grid(sws);
  const dirs = travelDirections(index, shapes);
  const why = {},
    side = new Map(),
    cands = [];
  const no = r => {
    why[r] = (why[r] ?? 0) + 1;
  };
  for (const l of Object.values(index.locations)) {
    if (platformLocs.has(l.id)) {
      no('platformOrIsland');
      continue;
    }
    const ds = dirs.get(l.id);
    if (!ds?.length) {
      no('noRouteLine');
      continue;
    }
    const u = ds[0];
    if (ds.some((d, i) => ds.some((e, j) => j > i && d[0] * e[0] + d[1] * e[1] < Math.cos(SNAP.shapeAgreeDeg * R)))) {
      no('routeLinesDisagree');
      continue;
    }
    const b = BEAR[l.bearing];
    if (b === undefined) {
      no('noBearing');
      continue;
    }
    if (Math.sin(b * R) * u[0] + Math.cos(b * R) * u[1] < Math.cos(SNAP.bearingAgreeDeg * R)) {
      no('bearingDisagrees');
      continue;
    }
    const p = m([l.lon, l.lat]);
    const near = alongside(gw, ways, p, u, SNAP.roadNearM);
    if (near.some(s => hasBusLane(s.w.t))) {
      no('busLaneNear');
      continue;
    }
    const own = near.filter(s => !(oneWayFwd(s.w.t) && s.cos < 0) && !(oneWayRev(s.w.t) && s.cos > 0)).sort((a, b) => a.d - b.d)[0];
    if (!own || own.d > SNAP.roadMaxM) {
      no('noRoad');
      continue;
    }
    if (own.w.t.highway === 'motorway' || crossingNear(gw, ways, p, u)) {
      no('junctionOrMotorway');
      continue;
    }
    const pinLat = -own.off; // the pin's offset from the centreline, + = right of travel
    side.set(l.id, pinLat);
    const ownOneWay = oneWayFwd(own.w.t) || oneWayRev(own.w.t);
    if (ownOneWay && pinLat < 0) {
      no('leftOfOneWay');
      continue;
    }
    // one half of a dual carriageway: where median stops are (信義路, 南京東路), often with no bus-lane tag in OSM
    if (
      ownOneWay &&
      near.some(s => s.w.id !== own.w.id && (oneWayFwd(s.w.t) || oneWayRev(s.w.t)) && (oneWayFwd(s.w.t) ? s.cos < 0 : s.cos > 0))
    ) {
      no('dualCarriageway');
      continue;
    }
    // the pin must be in this carriageway: one between two roads is not clearly this road's
    if (Math.abs(pinLat) > roadWidthM(own.w.t) / 2 + SNAP.inRoadSlackM) {
      no('notInRoad');
      continue;
    }
    const kerb = alongside(gs, sws, p, u, SNAP.sidewalkNearM)
      .map(s => s.off + pinLat)
      .filter(x => x > SNAP.sidewalkMinM && x < SNAP.sidewalkMaxM)
      .sort((a, b) => a - b)[0];
    if (kerb === undefined) {
      no('noSidewalk');
      continue;
    }
    if (near.some(s => s.w.id !== own.w.id && s.off + pinLat > SNAP.kerbSlackM && s.off + pinLat < kerb - 0.5)) {
      no('carriagewayBetween');
      continue;
    }
    if (pinLat >= kerb - SNAP.kerbSlackM) {
      no('onKerb');
      continue;
    }
    const move = kerb - pinLat;
    if (move > SNAP.maxMoveM) {
      no('tooFar');
      continue;
    }
    cands.push({ l, p, u, pinLat, move });
  }
  const nbrs = new Map();
  for (const seq of Object.values(index.sequences))
    seq.forEach((v, i) => {
      const a = nbrs.get(v.locationId) ?? nbrs.set(v.locationId, new Set()).get(v.locationId);
      if (i) a.add(seq[i - 1].locationId);
      if (i < seq.length - 1) a.add(seq[i + 1].locationId);
    });
  const fixes = [];
  for (const c of cands) {
    const ns = [...(nbrs.get(c.l.id) ?? [])].filter(n => n !== c.l.id && side.has(n)).map(n => side.get(n));
    if (!ns.length) {
      no('noNeighbourEvidence');
      continue;
    }
    if (ns.some(x => x < (c.pinLat < 0 ? 1 : -2))) {
      no('medianCorridor');
      continue;
    }
    if (c.pinLat < 0) {
      const pairLeft = Object.values(index.locations).some(
        o =>
          o.id !== c.l.id &&
          o.name === c.l.name &&
          (side.get(o.id) ?? -1) < 0 && // a same-name stop whose side is unknown blocks the move too
          Math.hypot(m([o.lon, o.lat])[0] - c.p[0], m([o.lon, o.lat])[1] - c.p[1]) < SNAP.pairM,
      );
      if (pairLeft) {
        no('pairAlsoLeft');
        continue;
      }
    }
    const to = back([c.p[0] + c.u[1] * c.move, c.p[1] - c.u[0] * c.move]).map(v => +v.toFixed(6));
    fixes.push({ id: c.l.id, from: [c.l.lon, c.l.lat], to, moveM: +c.move.toFixed(1), wrongSide: c.pinLat < 0 });
  }
  fixes.sort((a, b) => (a.id < b.id ? -1 : 1));
  return { fixes, why };
}
