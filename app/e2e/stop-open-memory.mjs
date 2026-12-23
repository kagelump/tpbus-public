// Web view memory (#167, #128): opening and closing a stop again and again gives back what the open took.
// After two warm-up cycles, every close returns the page to the same DOM nodes and JS event listeners, the map to the same style
// sources and layers, and the JS heaps of the page and both workers (the data worker and MapLibre's) stay within a small bound
// across ten more cycles. A stop open that kept its sheet, its arrivals session, a listener or a copy of citywide data would add
// at least that much each time: the leak #167 measured on the old renderer was ~180 MB per open.
// Renderer-neutral except where marked: stops open and close through window.__tpbus.diagnostics.actions; the style's sources and
// layers are counted on the GL JS map (`view.gl`) when there is one.
// The heaps are read over the DevTools protocol (Runtime.getHeapUsage after HeapProfiler.collectGarbage), in every target: the page
// and its workers, which Playwright's own CDP sessions cannot reach.
//   npm run dev -- --host 127.0.0.1 --port 5299 --strictPort
//   node e2e/stop-open-memory.mjs http://127.0.0.1:5299/
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';

const url = new URL(process.argv[2] || 'http://127.0.0.1:5299/');
url.searchParams.delete('fixture'); // the full bundled seed (the city's stop catalog), with live requests blocked below
const WARM = 2,
  CYCLES = 10,
  /** Heap growth allowed over CYCLES open/close cycles, page and workers together. Measured (2026-12-10, dev server, headless
   *  Chromium): 1.6–2.0 MB, nearly all of it V8's own optimised code; none of it app objects. */
  HEAP_BOUND_MB = 6,
  /** Listeners a reading right after a close may still count (a leak of one per cycle shows as CYCLES at the end). */
  LISTENER_SLACK = 4;

const port = await new Promise(resolve => {
  const s = net.createServer().listen(0, '127.0.0.1', () => {
    const p = s.address().port;
    s.close(() => resolve(p));
  });
});
const cached = path.join(os.homedir(), '.cache/ms-playwright/chromium-1228/chrome-linux64/chrome');
const browser = await chromium.launch({
  executablePath: process.env.CHROME || (fs.existsSync(cached) ? cached : undefined),
  headless: true,
  args: ['--no-sandbox', '--use-angle=swiftshader', `--remote-debugging-port=${port}`],
});

/** A raw DevTools connection that attaches to the page and, through auto-attach, to each of its workers. */
async function devtools() {
  const { webSocketDebuggerUrl } = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
  const ws = new WebSocket(webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });
  let next = 0;
  const pending = new Map(),
    targets = new Map();
  const send = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      const id = ++next;
      pending.set(id, m => (m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result)));
      ws.send(JSON.stringify({ id, method, params, sessionId }));
    });
  const fail = () => {
    for (const settle of pending.values()) settle({ error: { message: 'DevTools connection closed' } });
    pending.clear();
  };
  ws.addEventListener('close', fail);
  ws.addEventListener('error', fail);
  ws.addEventListener('message', ev => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
      pending.get(m.id)(m);
      pending.delete(m.id);
    } else if (m.method === 'Target.attachedToTarget') {
      const { sessionId, targetInfo } = m.params;
      targets.set(sessionId, targetInfo);
      void send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, sessionId).catch(() => {});
    } else if (m.method === 'Target.detachedFromTarget') targets.delete(m.params.sessionId);
  });
  return { ws, send, targets };
}

let cdp;
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.route('http**://**/*', r => (new URL(r.request().url()).origin === url.origin ? r.continue() : r.abort()));
  cdp = await devtools();
  const { targetInfos } = await cdp.send('Target.getTargets');
  const pageTarget = targetInfos.find(t => t.type === 'page' && t.url === 'about:blank');
  assert.ok(pageTarget, 'found the page among the DevTools targets');
  await cdp.send('Target.attachToTarget', { targetId: pageTarget.targetId, flatten: true });
  await page.goto(url.href);
  await page.waitForFunction(
    () =>
      window.__tpbus?.view &&
      window.__tpbus.diagnostics &&
      window.__tpbus.index?.visitsByLocation &&
      window.__tpbus.places.length > 0 &&
      !document.getElementById('loading'),
    null,
    { timeout: 90000 },
  );
  await page.evaluate(() => window.__tpbus.view.whenIdle(8000));
  // Let the boot's idle work (the search index pre-warm, scheduled regions) run before the baseline.
  await page.waitForTimeout(2500);

  const pageSession = [...cdp.targets].find(([, t]) => t.targetId === pageTarget.targetId)?.[0];
  assert.ok(pageSession, 'attached to the page');
  /** After a full collection in every target: the DOM counters, the map's style and each target's used JS heap in MB. */
  async function measure() {
    for (let i = 0; i < 2; i++) for (const [sid] of cdp.targets) await cdp.send('HeapProfiler.collectGarbage', {}, sid).catch(() => {});
    const heaps = {};
    for (const [sid, t] of cdp.targets) {
      const r = await cdp.send('Runtime.getHeapUsage', {}, sid).catch(() => null);
      if (r) heaps[`${t.type === 'page' ? 'page' : t.url.split('/').pop().split('?')[0] || t.type}#${sid.slice(0, 6)}`] = r.usedSize / 1e6;
    }
    const { nodes, jsEventListeners } = await cdp.send('Memory.getDOMCounters', {}, pageSession);
    // GL JS only (marked): the style's sources and layers.
    const style = await page.evaluate(() => {
      const s = window.__tpbus.view.gl?.getStyle();
      return s ? { sources: Object.keys(s.sources).length, layers: s.layers.length } : null;
    });
    return { nodes, jsEventListeners, style, heaps, heapMB: Object.values(heaps).reduce((a, b) => a + b, 0) };
  }

  // The stop with the most route visits: the heaviest sheet, arrivals session and stop scene the city has.
  const stop = await page.evaluate(() => {
    const { places, index } = window.__tpbus;
    let best = null,
      most = -1;
    for (const p of places) {
      const n = p.locations.reduce((a, l) => a + (index.visitsByLocation[l.id]?.length ?? 0), 0);
      if (n > most) [best, most] = [p, n];
    }
    return { id: best.id, visits: most };
  });
  assert.ok(stop.visits >= 10, `a busy stop to open (${stop.visits} route visits)`);

  const actions = 'window.__tpbus.diagnostics.actions';
  async function cycle() {
    await page.evaluate(`${actions}.openStop(${JSON.stringify(stop.id)})`);
    await page.waitForFunction(id => window.__tpbus.diagnostics.stop()?.placeId === id, stop.id);
    await page.evaluate(() => window.__tpbus.view.whenIdle(8000));
    await page.evaluate(`${actions}.closeToMap()`);
    await page.waitForFunction(() => !window.__tpbus.diagnostics.stop());
    await page.evaluate(() => window.__tpbus.view.whenIdle(8000));
    await page.waitForTimeout(300);
  }

  for (let i = 0; i < WARM; i++) await cycle();
  // Late boot work on a slow machine could still add nodes or listeners: take the baseline once two readings agree.
  let base = await measure();
  for (let i = 0; i < 5; i++) {
    await page.waitForTimeout(500);
    const again = await measure();
    const same = again.nodes === base.nodes && again.jsEventListeners === base.jsEventListeners;
    base = again;
    if (same) break;
  }
  const after = [];
  for (let i = 0; i < CYCLES; i++) {
    await cycle();
    // A busy machine can read the close's last listeners (about 54, with no DOM node of theirs left) up to 250 ms before they go. Read
    // again: a leaked one stays, and still fails below.
    let m = await measure();
    for (let k = 0; k < 4 && Math.abs(m.jsEventListeners - base.jsEventListeners) > LISTENER_SLACK; k++) {
      await page.waitForTimeout(250);
      m = await measure();
    }
    after.push(m);
  }
  const last = after.at(-1);
  const grew = last.heapMB - base.heapMB;
  const line = m => `${m.heapMB.toFixed(1)} MB, ${m.nodes} nodes, ${m.jsEventListeners} listeners`;
  console.log(
    `baseline after ${WARM} cycles: ${line(base)} ${JSON.stringify(Object.fromEntries(Object.entries(base.heaps).map(([k, v]) => [k, +v.toFixed(1)])))}`,
  );
  console.log(`after ${CYCLES} more: ${line(last)}; heap ${grew >= 0 ? '+' : ''}${grew.toFixed(2)} MB`);

  const measured = Object.keys(base.heaps).join(', ');
  for (const want of [/^page#/, /^worker[^#]*#/, /^maplibre[^#]*#/])
    assert.ok(
      Object.keys(base.heaps).some(k => want.test(k)),
      `measured the page, the data worker and MapLibre's worker (${measured})`,
    );
  // A reading right after a close can catch a listener or two still on their way out (CI saw 392 for 390 in one cycle, 390 at the
  // end). A leak grows with every cycle, so: each cycle within LISTENER_SLACK, and the last one, once settled, exactly the baseline.
  let settled = last;
  for (let i = 0; i < 5 && settled.jsEventListeners !== base.jsEventListeners; i++) {
    await page.waitForTimeout(500);
    settled = await measure();
  }
  assert.equal(
    settled.jsEventListeners,
    base.jsEventListeners,
    `after ${CYCLES} cycles: every JS event listener the stop added is removed on close`,
  );
  for (const [i, m] of after.entries()) {
    assert.ok(
      Math.abs(m.jsEventListeners - base.jsEventListeners) <= LISTENER_SLACK,
      `cycle ${i + 1}: the stop's JS event listeners are removed on close (${m.jsEventListeners} vs ${base.jsEventListeners})`,
    );
    assert.ok(
      Math.abs(m.nodes - base.nodes) <= 25,
      `cycle ${i + 1}: the stop's DOM is released on close (${m.nodes} nodes vs ${base.nodes})`,
    );
    assert.deepEqual(m.style, base.style, `cycle ${i + 1}: the map's sources and layers are back as they were (GL JS)`);
  }
  assert.ok(
    grew < HEAP_BOUND_MB,
    `${CYCLES} stop open/close cycles grew the JS heaps by ${grew.toFixed(1)} MB (bound ${HEAP_BOUND_MB} MB)`,
  );
  assert.deepEqual(errors, []);
  console.log(`ok: ${CYCLES} open/close cycles of ${stop.id} (${stop.visits} route visits) release their DOM, listeners and map state`);
} finally {
  cdp?.ws.close();
  await browser.close();
}
