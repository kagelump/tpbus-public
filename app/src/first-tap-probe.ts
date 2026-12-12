// Scratch probe (not for main): times each tap on the search box, from touchstart to focus, the end of the focus task, and every
// frame for 2 s after. Shows the result on screen (#ftp) and logs it with console.info('[firsttap] ...').
const out = document.createElement('div');
out.id = 'ftp';
out.style.cssText =
  'position:fixed;left:4px;right:4px;top:40%;z-index:99999;background:#000c;color:#fff;font:12px/1.3 monospace;padding:6px;pointer-events:none;white-space:pre-wrap';
const lines: string[] = [];
let n = 0;
document.addEventListener(
  'touchstart',
  e => {
    const q = document.getElementById('q');
    if (!q || !(e.target instanceof Node) || !q.contains(e.target)) return;
    const tap = ++n,
      t0 = performance.now();
    let tFocus = -1,
      tTaskEnd = -1;
    q.addEventListener(
      'focus',
      () => {
        tFocus = performance.now();
        const mc = new MessageChannel();
        mc.port1.onmessage = () => (tTaskEnd = performance.now());
        mc.port2.postMessage(0);
      },
      { once: true, capture: true },
    );
    const frames: number[] = [];
    const tick = (ts: number) => {
      frames.push(ts);
      if (ts - t0 < 2000) requestAnimationFrame(tick);
      else {
        let gap = 0,
          at = 0;
        let prev = t0;
        for (const f of frames) {
          if (f - prev > gap) {
            gap = f - prev;
            at = prev - t0;
          }
          prev = f;
        }
        const r = (x: number) => (x < 0 ? 'none' : Math.round(x - t0));
        const line = `tap${tap}: focus=${r(tFocus)} taskEnd=${r(tTaskEnd)} frame1=${r(frames[0] ?? -1)} maxGap=${Math.round(gap)}@${Math.round(at)} frames=${frames.length} inputmode=${q.getAttribute('inputmode')}`;
        console.info('[firsttap] ' + line);
        lines.push(line);
        out.textContent = lines.join('\n');
        if (!out.isConnected) document.body.append(out);
      }
    };
    requestAnimationFrame(tick);
  },
  { capture: true, passive: true },
);
