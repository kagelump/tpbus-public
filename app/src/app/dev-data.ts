// `?replay=<name>&speed=<n>` and `?record` (Phase 4 step 4.7, docs/architecture/testing-and-simulation.md#recorded-sessions): the page's
// data on a recorded session, or on the live feeds with every download recorded. Dev and test builds only: main.ts imports this module
// lazily behind `__FIXTURES__`, so a store, OTA or web build carries none of it and ignores both parameters.
//
// Both run the data core in the page (an InProcessWorker, not the worker thread) on a fresh in-memory cache, so the replay shares the
// page's clock and neither touches the device's stored index. The page's bus GPS and stop-event pollers read the same feeds (`feeds`).
//   ?replay=<name>   app/fixtures/sessions/<name>.tpsession.json(.gz), served by the dev server; the page's clock starts at the session's
//                    start (src/app/replay-clock.ts). `speed` is 0.1–100, default 1. Everything shown is labelled simulated.
//                    `?replay=journey` is the Active Journey scenario (sim/journey-scenario.ts), built in the page; with `&ridesim` its
//                    device track rides the simulated reminder (src/app/dev-ride-reminder.ts).
//   ?record          the live feeds, recorded from the first download; the Debug tab's "Save session" downloads the recording.
import type { DataCoreDeps } from '../data/data-core';
import { InProcessWorker } from '../data/in-process-worker';
import type { WorkerHost } from '../data/client';
import { fetchJsonGz } from '../data/gunzip';
import { liveFeeds, type TransitFeeds } from '../data/transit-feeds';
import { liveClock, liveScheduler } from '../platform/clock';
import { liveLog } from '../platform/log';
import {
  JOURNEY_SESSION,
  MemoryKv,
  ReplayFeeds,
  SessionRecorder,
  journeySession,
  parseSession,
  sessionStart,
  type TpSession,
} from '../sim';
import { installReplayClock, REPLAY_SPEED_MAX, REPLAY_SPEED_MIN, type ReplayClock } from './replay-clock';
import { recordingTransitFeeds, replayTransitFeeds } from './session-feeds';

export type DevDataMode = { kind: 'replay'; name: string; speed: number } | { kind: 'record' };

/** The mode a page URL asks for, or null. Throws on a session name that is not a plain file name, or a speed out of range. */
export function devDataMode(q: URLSearchParams): DevDataMode | null {
  const name = q.get('replay');
  if (name !== null) {
    if (!/^[\w.-]+$/.test(name) || name.startsWith('.'))
      throw new Error(`?replay=${name}: give a session's file name, without the extension`);
    const raw = q.get('speed'),
      speed = raw === null || raw === '' ? 1 : Number(raw);
    if (!(speed >= REPLAY_SPEED_MIN && speed <= REPLAY_SPEED_MAX))
      throw new Error(`?speed=${raw}: a number from ${REPLAY_SPEED_MIN} to ${REPLAY_SPEED_MAX}`);
    return { kind: 'replay', name, speed };
  }
  return q.has('record') ? { kind: 'record' } : null;
}

export interface DevData {
  readonly mode: DevDataMode;
  /** The page's feeds: the data core's, and the bus GPS and stop events the page polls. */
  readonly feeds: TransitFeeds;
  /** The data core, in the page. */
  readonly worker: WorkerHost;
  readonly replay: { feeds: ReplayFeeds; clock: ReplayClock } | null;
  readonly recorder: SessionRecorder | null;
  /** The recording so far (record), or the session being replayed. */
  session(): TpSession;
}

/** Each start is a fresh core over `feeds` and an empty in-memory cache (a restart begins again, as a new worker does). */
const inPageHost = (feeds: TransitFeeds, seed: DataCoreDeps['seed']): WorkerHost => ({
  start: () => new InProcessWorker({ clock: liveClock, scheduler: liveScheduler, kv: new MemoryKv(), log: liveLog, feeds, seed }),
});
/** No bundled seed: the index is built from the feeds' static download, so it is in the recording, or comes from the session. */
const noSeed: DataCoreDeps['seed'] = async () => null;

/** A session from app/fixtures/sessions/, gzipped or not; `journey` is the built-in journey scenario. */
export async function loadSession(sessionsUrl: string, name: string): Promise<TpSession> {
  if (name === JOURNEY_SESSION) return parseSession(journeySession());
  const base = new URL(`${name}.tpsession.json`, sessionsUrl).href;
  const raw = await fetchJsonGz<unknown>(`${base}.gz`).catch(() => fetchJsonGz<unknown>(base));
  return parseSession(raw);
}

/** `sessionsUrl`: where the dev server serves app/fixtures/sessions/ (with a trailing slash). */
export async function startDevData(mode: DevDataMode, sessionsUrl: string): Promise<DevData> {
  if (mode.kind === 'record') {
    const recorder = new SessionRecorder(liveClock, { source: 'dev recorder' });
    const feeds = recordingTransitFeeds(liveFeeds(), recorder);
    console.info('[tpbus] recording every feed download (Debug tab: Save session)');
    return { mode, feeds, worker: inPageHost(feeds, noSeed), replay: null, recorder, session: () => recorder.session() };
  }
  const session = await loadSession(sessionsUrl, mode.name);
  // From here the page's Date is the session's: before the core starts, so its index and every ETA are judged on the session's clock.
  const clock = installReplayClock(sessionStart(session), mode.speed);
  const replay = new ReplayFeeds(session, liveClock);
  const feeds = replayTransitFeeds(replay);
  console.info(
    `[tpbus] replaying ${mode.name} from ${session.recordedAt} at ×${mode.speed}: ${session.feeds.length} downloads, ${replay.cities().join(', ') || 'no cities'}`,
  );
  // A session with Taipei's static tables builds its own index; without, the core starts from the bundled seed.
  const seed = replay.has('tpe', 'static') ? noSeed : undefined;
  return { mode, feeds, worker: inPageHost(feeds, seed), replay: { feeds: replay, clock }, recorder: null, session: () => session };
}

/** `2026-12-02T08-10-00.tpsession.json.gz`: the session gzipped, as a file download. */
export async function saveSession(session: TpSession): Promise<void> {
  const json = new Blob([JSON.stringify(session)]).stream().pipeThrough(new CompressionStream('gzip'));
  const blob = await new Response(json).blob(),
    a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${session.recordedAt.slice(0, 19).replace(/:/g, '-')}.tpsession.json.gz`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}
