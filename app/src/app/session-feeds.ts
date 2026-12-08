// Recorded sessions as the app's feeds registry (Phase 4 step 4.7): the composition root's half of sim/replay-feeds.ts and
// sim/session.ts, since sim/ may not import data/. `replayTransitFeeds` is what `?replay=` (src/app/dev-data.ts) and the headless kernel
// give DataCore and the fleet; `recordingTransitFeeds` is what `?record` gives them.
import { createTransitFeeds, type SourceFeeds, type TransitFeeds } from '../data/transit-feeds';
import type { ReplayFeeds, SessionRecorder } from '../sim';

/**
 * The feeds of a session's cities, Taipei always (DataCore's provider needs it; with no Taipei data its fetches fail as a gap would).
 * Simulated: replayed data is never presented as live (the arrivals carry `simulated`, and the sheet says so).
 */
export function replayTransitFeeds(replay: ReplayFeeds): TransitFeeds {
  const cities = ['tpe' as const, ...replay.cities().filter(c => c !== 'tpe')];
  return createTransitFeeds(
    cities.map((id): SourceFeeds => ({
      id,
      static: replay.feed(id, 'static'),
      eta: replay.feed(id, 'eta'),
      // A feed the session never recorded is absent, as for a source without it: no buses, no stop events, rather than a failure.
      ...(replay.has(id, 'gps') ? { gps: replay.feed(id, 'gps') } : {}),
      ...(replay.has(id, 'events') ? { events: replay.feed(id, 'events') } : {}),
    })),
    { simulated: true },
  );
}

/** `feeds` with every download and failure of every feed appended to `recorder`. */
export function recordingTransitFeeds(feeds: TransitFeeds, recorder: SessionRecorder): TransitFeeds {
  return createTransitFeeds(
    feeds.all().map((s): SourceFeeds => ({
      id: s.id,
      static: recorder.wrap(s.id, 'static', s.static),
      eta: recorder.wrap(s.id, 'eta', s.eta),
      ...(s.gps ? { gps: recorder.wrap(s.id, 'gps', s.gps) } : {}),
      ...(s.events ? { events: recorder.wrap(s.id, 'events', s.events) } : {}),
    })),
    { simulated: feeds.simulated },
  );
}
