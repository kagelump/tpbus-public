// Synthetic live-bus feed for the follow-a-bus benchmark (`npm run perf:ride`). The functions live in src/core/synthetic-fleet.ts, shared
// with perf scenario builds; Node imports the TypeScript directly (type stripping).
export { taipeiTime, busPlan, busAt, pathPoint, busRow, shiftRows } from '../../src/core/synthetic-fleet.ts';
