// The fakes, one per port (docs/architecture/testing-and-simulation.md). Tests, e2e and dev builds only: production code imports sim/
// only from the composition root's dev wiring (src/app/), which ESLint enforces.
export { VirtualClock, FRAME_MS, flushMicrotasks } from './virtual-clock';
export { FakePresence } from './fake-presence';
export { FakeHttp, type FakeReply, type FakeRequest } from './fake-http';
export { MemoryKv, MemorySyncKv } from './memory-kv';
export { FixtureAssets } from './fixture-assets';
export { MemoryLog, type LogLine } from './memory-log';
