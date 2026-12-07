// Dev builds only: on a phone, hold Vite's automatic page reloads and show a Refresh button instead.
// The vite.config.ts plugin `tpbus-hold-reload` routes the dev client's two reloads through globalThis.__tpbusHoldReload:
// 'edit' (a saved file that cannot hot-update) and 'reconnect' (the dev server answers again after the socket dropped, which iOS
// does to every app it suspends, so each return from the background used to restart the app). The desktop browser keeps
// reloading on its own. main.ts imports this only when import.meta.env.DEV.
type Why = 'edit' | 'reconnect';
declare global {
  var __tpbusHoldReload: ((why: Why) => boolean) | undefined;
}

export {};

const native = !!(globalThis as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor?.isNativePlatform?.();
const LABEL: Record<Why, string> = { edit: 'Code changed', reconnect: 'Dev server back' };

let btn: HTMLButtonElement | null = null;
function show(why: Why) {
  if (!btn) {
    btn = document.createElement('button');
    btn.type = 'button';
    btn.style.cssText =
      'position:fixed;left:50%;transform:translateX(-50%);top:calc(env(safe-area-inset-top) + 64px);z-index:2147483647;' +
      'padding:10px 16px;border-radius:22px;border:0;background:#222;color:#fff;font:600 15px system-ui;box-shadow:0 2px 12px #0006';
    btn.addEventListener('click', () => location.reload());
    document.body.append(btn);
  }
  // An edit is the more useful reason to show once both have happened.
  if (why === 'edit' || !btn.dataset.why) btn.dataset.why = why;
  btn.textContent = `↻ Refresh · ${LABEL[btn.dataset.why as Why]}`;
}

if (native) {
  globalThis.__tpbusHoldReload = why => {
    console.info(`[tpbus] dev reload held (${why}): tap Refresh to reload`);
    show(why);
    return true;
  };
}
