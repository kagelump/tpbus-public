// Dev builds only: say in the log when this page replaced one that never unloaded. A page that is reloaded or navigated away fires
// `pagehide`; one whose web content process iOS killed (usually for memory) does not, and Capacitor then loads a fresh page in its place
// (or the next launch does, if it was killed in the background). Each page keeps a heartbeat in localStorage and marks it ended on
// pagehide; the next page reads it. Nothing leaves the device but the dev log line. main.ts imports this only when import.meta.env.DEV.
const KEY = 'tpbus.dev.page';
const BEAT_MS = 5000;

export interface PageBeat {
  /** When this page loaded, and when it last beat (epoch ms). */
  startedAt: number;
  at: number;
  /** Set on pagehide: the page unloaded normally. */
  ended?: boolean;
}

/** What to log about the previous page, read at this page's start; null when it unloaded normally (or there was none). */
export function previousPageNote(prev: PageBeat | null, now: number): string | null {
  if (!prev || prev.ended || !Number.isFinite(prev.at) || !Number.isFinite(prev.startedAt)) return null;
  const ago = Math.round((now - prev.at) / 1000),
    lived = Math.round((prev.at - prev.startedAt) / 1000);
  // Within a few beats: this page replaced it at once (Capacitor reloading after the process died). Longer: it died in the background.
  const how =
    ago <= (BEAT_MS * 3) / 1000
      ? 'replaced without unloading (iOS likely killed the web view process, usually for memory)'
      : `stopped beating ${ago}s ago without unloading (killed while in the background, or the app was force-quit)`;
  return `[tpbus] previous page ${how}; it had run ${lived}s`;
}

function read(): PageBeat | null {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as PageBeat) : null;
  } catch {
    return null;
  }
}
function write(beat: PageBeat) {
  try {
    localStorage.setItem(KEY, JSON.stringify(beat));
  } catch {
    /* unavailable: no note next time */
  }
}

/** The phone app only: desktop tabs share localStorage and would overwrite each other's beats. */
const native = !!(globalThis as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor?.isNativePlatform?.();
if (native && typeof addEventListener === 'function') {
  const startedAt = Date.now();
  const note = previousPageNote(read(), startedAt);
  // After devlog has had a moment to connect, so the line reaches the dev terminal.
  if (note) setTimeout(() => console.warn(note), 1500);
  const beat = () => write({ startedAt, at: Date.now() });
  beat();
  setInterval(beat, BEAT_MS);
  addEventListener('pagehide', () => write({ startedAt, at: Date.now(), ended: true }));
  // Back from the background (bfcache or a resumed app): beating again.
  addEventListener('pageshow', beat);
}
