// The fakes, one per port (docs/architecture/testing-and-simulation.md). Tests, e2e and dev builds only: production code imports sim/
// only from the composition root's dev wiring (src/app/), which ESLint enforces.
export { VirtualClock, FRAME_MS, flushMicrotasks } from './virtual-clock';
export { FakePresence } from './fake-presence';
export { FakeHttp, type FakeReply, type FakeRequest } from './fake-http';
export { MemoryKv, MemorySyncKv } from './memory-kv';
export { FixtureAssets } from './fixture-assets';
export { MemoryLog, type LogLine } from './memory-log';
export {
  SessionRecorder,
  parseSession,
  sessionStart,
  isoWithOffset,
  SESSION_FORMAT,
  SESSION_CITIES,
  SESSION_FEEDS,
  RECORDER_MAX_ENTRIES,
  type TpSession,
  type SessionEntry,
  type SessionFailure,
  type SessionFix,
} from './session';
export { ReplayFeeds, ReplayGapError, REPLAY_FETCH_LOG, type ReplayFetch } from './replay-feeds';
export { SimulatedRideReminder, pointAlong, type SimulatedRideFix, type SimulatedRideLocation } from './ride-reminder';
export { playDeviceTrack, type DeviceTrackFix } from './device-track';
export { JOURNEY_SCENARIO, JOURNEY_SESSION, journeyScenarioPatterns, journeySession } from './journey-scenario';
