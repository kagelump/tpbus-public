// Dev builds only: forward console output and uncaught errors to the vite dev server (/__log), so a device's logs show up in the
// terminal running `npm run dev`. Nothing is sent in production builds (main.ts imports this only when import.meta.env.DEV).
import { takeEarlyLines } from '../perf';
/** Which page a line came from: several (a phone, desktop tabs) often share one dev server terminal. */
const ua = navigator.userAgent,
  who = `${/iPhone|iPad/.test(ua) ? 'iOS' : /Android/.test(ua) ? 'Android' : /Mac OS X/.test(ua) ? 'Mac' : 'web'}-${Math.random().toString(36).slice(2, 5)}`;
const send = (level: string, msg: string) => {
  try {
    const body = JSON.stringify({ level, msg: `[${who}] ${msg}` });
    if (!navigator.sendBeacon?.('/__log', body)) void fetch('/__log', { method: 'POST', body, keepalive: true }).catch(() => {});
  } catch {
    /* ignore */
  }
};
const fmt = (a: unknown): string => {
  if (typeof a === 'string') return a;
  if (a instanceof Error) return `${a.message}\n${a.stack ?? ''}`;
  try {
    return JSON.stringify(a);
  } catch {
    return String(a);
  }
};
let last = '',
  repeat = 0;
for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
  const orig = console[level].bind(console);
  console[level] = (...args: unknown[]) => {
    orig(...args);
    const msg = args.map(fmt).join(' ');
    if (msg === last) {
      if (++repeat > 3) return;
    } else {
      last = msg;
      repeat = 0;
    } // a render loop must not flood the terminal
    send(level, msg);
  };
}
addEventListener('error', e => send('error', `uncaught: ${e.message} @ ${e.filename}:${e.lineno}`));
addEventListener('unhandledrejection', e => send('error', `unhandled rejection: ${fmt((e as PromiseRejectionEvent).reason)}`));
send('info', `devlog connected (${navigator.userAgent.slice(0, 80)})`);
for (const line of takeEarlyLines()) send('info', `${line} (logged before devlog connected)`);
export {};
