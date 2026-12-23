// Splits the browser flows across CI jobs (`run.mjs --shard=i/n`). Every job gets the same split for the same flow list, so the
// shards together run each flow exactly once.

// Typical seconds per flow on a GitHub-hosted runner, for flows well over the ~10 s most take, on their first attempt (a retry,
// `run.mjs --retries`, is not counted). It only balances the shards: a stale or missing entry makes them uneven, never wrong.
// Room for retries: each of the six shards is ~210 s of first attempts, so every flow in a shard failing once and passing on its
// retry is ~7 min, with ~3 min of setup well inside the job's 25 min (public CI). A hang is cut at E2E_FLOW_TIMEOUT_S (360 s there)
// and never retried; several hangs in one shard could still outlast the job, as they could without retries.
export const FLOW_COST_S = {
  'style-rebuild': 210,
  'stop-events': 130,
  'empty-overlay-sources': 100,
  'data-failures': 85,
  'smart-follow': 70,
  'stop-bus-feed-recovery': 48,
  'zero-state-sheet': 47,
  'failed-tile-retry': 45,
  'focus-loss': 43,
  'keyboard-journey': 40,
  'route-detents': 39,
  'stop-open-memory': 35,
  'label-stability': 33,
  'direction-switch': 33,
  'route-camera': 29,
  'back-vs-close': 27,
  'route-rows': 25,
  'ota-hold-back': 25,
  'search-composing': 25,
  'route-keypad': 24,
  'a11y-axe': 20,
};
const DEFAULT_COST_S = 10;

/** Parses "i/n" (1-based). Throws on anything else. */
export function parseShard(spec) {
  const m = /^(\d+)\/(\d+)$/.exec(spec);
  const index = m ? Number(m[1]) : NaN;
  const count = m ? Number(m[2]) : NaN;
  if (!(count >= 1 && index >= 1 && index <= count)) throw new Error(`--shard wants i/n with 1 <= i <= n, not "${spec}"`);
  return { index, count };
}

/**
 * The flows of shard `spec` ("i/n"): longest first, each to the shard with the least work so far. Flows keep their list order
 * within a shard.
 * @template {[string, ...unknown[]]} F
 * @param {F[]} flows
 * @param {string} spec
 * @param {Record<string, number>} [cost]
 * @returns {F[]}
 */
export function shardOf(flows, spec, cost = FLOW_COST_S) {
  const { index, count } = parseShard(spec);
  const load = Array(count).fill(0);
  const owner = new Map();
  const byCost = flows.map((f, i) => ({ f, i, s: cost[f[0]] ?? DEFAULT_COST_S })).sort((a, b) => b.s - a.s || a.i - b.i);
  for (const { f, s } of byCost) {
    const k = load.indexOf(Math.min(...load));
    load[k] += s;
    owner.set(f, k);
  }
  return flows.filter(f => owner.get(f) === index - 1);
}
