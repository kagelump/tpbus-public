// TSDM signal heads (docs/signal-heads-design.md): at the 信義路五段 / 松智路 junction (SHJRJ10) the map draws a head for each approach
// from the signal gate's zoom 15.5 (TOKENS.signal, none below it; chevrons at z18, realistic heads at z19+), tapping a head opens the
// approach card (heading, movements, confidence, plan, source and the "model estimate" note) and rings it, and nothing throws. The heads
// are the scene's (the host's signal coordinator picks them; the GL map draws them with their look, `signalDetail`). Card text is asserted structurally, not by its countdown or the plan in force, which change with the clock.
// Uses ?fixture bus data and the bundled signal data; base map tiles are not needed. Optional second argument: a directory for
// a screenshot of each step (default: none). The route-aware dimming (BL5 at SHJRJ10) needs a live route and is not asserted here.
//   npm run dev -- --host 127.0.0.1 --port 5191 --strictPort
//   node e2e/tsdm-signal-heads.mjs http://127.0.0.1:5191/ [shots-dir]
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';

const url = new URL(process.argv[2] || 'http://127.0.0.1:5191/');
url.searchParams.set('fixture', '');
const shots = process.argv[3];
if (shots) fs.mkdirSync(shots, { recursive: true });
const cached = path.join(os.homedir(), '.cache/ms-playwright/chromium-1228/chrome-linux64/chrome');
const browser = await chromium.launch({
  executablePath: process.env.CHROME || (fs.existsSync(cached) ? cached : undefined),
  headless: true,
  args: ['--no-sandbox', '--use-angle=swiftshader'],
});
const errors = [];
try {
  const page = await browser.newPage({ viewport: { width: 420, height: 860 }, deviceScaleFactor: 2 });
  page.on('pageerror', e => errors.push(String(e)));
  page.on('console', m => {
    if (m.type() === 'error' && !/Failed to load resource|tiles\.openfreemap|net::ERR/.test(m.text())) errors.push(m.text());
  });
  // The cards need the junction in its modelled state, which the wall clock decides: planContext() (core/signals/direction.ts) gives Unknown
  // movements on the bundle's non-standard days (holidays, e.g. 2026-12-25), for one cycle after each plan change, and past the bundle's
  // calendarThrough (2027-12-31). Pin the clock (it keeps running) to a mid-plan weekday inside the bundle's calendar: Wed 2026-12-02 10:30 Taipei.
  // Re-pick the date if the bundle's calendar moves past it.
  await page.clock.install({ time: new Date('2026-12-02T02:30:00Z') });
  await page.goto(url.href);
  await page.waitForFunction(() => window.__tpbus?.view?.loaded() && !document.getElementById('loading'), null, {
    timeout: 90000,
  });
  await page.evaluate(() => window.__tpbus.syncSignals(true));
  await page.waitForFunction(() => window.__tpbus.view.signalsLoaded(), null, {
    timeout: 60000,
  });

  // The TSDM heads (live-source features with a `d:` id) of one kind on screen now. GL-specific: how GL JS drew them, by layer id
  // (`view.gl` is the raw GL JS map); a native backend needs its own drawn-feature query here.
  const headCount = k =>
    page.evaluate(
      k =>
        window.__tpbus.view.gl
          .queryRenderedFeatures({ layers: ['sig-live'] })
          .filter(f => f.properties.k === k && String(f.properties.id).startsWith('d:')).length,
      k,
    );
  const SH = [121.56541, 25.03288]; // 信義路五段 / 松智路 (SHJRJ10)
  const at = async (name, zoom) => {
    await page.evaluate(
      ([lon, lat, z]) => window.__tpbus.view.jumpTo({ center: [lon, lat], zoom: z, pitch: 0, bearing: 0 }),
      [...SH, zoom],
    );
    for (let i = 0; i < 40 && !(await headCount('h')); i++) await page.waitForTimeout(500);
    if (shots) await page.screenshot({ path: `${shots}/${name}.png` });
  };

  // The gate (TOKENS.signal): the layer's own heads, as the signals channel picks them, are none just below zoom 15.5 and some just above
  // it. Asked of the layer (diagnostics.signalFeatures), not of the drawn map: `sig-live`'s minzoom alone would hide heads below 15.5.
  const gated = zoom =>
    page.evaluate(
      ([lon, lat, z]) => {
        const t = window.__tpbus;
        t.view.jumpTo({ center: [lon, lat], zoom: z, pitch: 0, bearing: 0 });
        const heads = t.diagnostics.signalFeatures();
        if (!heads) throw new Error('diagnostics.signalFeatures() is null: no signal layer whose heads it can read');
        return heads.filter(f => f.k === 'h' && f.id === 'd:SHJRJ10').length;
      },
      [...SH, zoom],
    );
  assert.equal(await gated(15.4), 0, 'the gate gives no heads below zoom 15.5');
  assert.ok((await gated(15.6)) >= 2, 'the gate gives the junction its heads from zoom 15.5');
  for (const [name, zoom] of [
    ['1-gate-z15.6', 15.6],
    ['2-chevrons-z18', 18.2],
    ['3-realistic-z19', 19.4],
  ]) {
    await at(name, zoom);
    assert.ok((await headCount('h')) >= 2, `${name}: approach heads are drawn for the junction`);
  }

  const tap = async (k, zoom, shot) => {
    await page.evaluate(z => window.__tpbus.view.jumpTo({ zoom: z }), zoom);
    let pt = null;
    for (let i = 0; i < 40 && !pt; i++) {
      await page.waitForTimeout(500);
      // A head under the map's controls (the attribution, ◎) would take the click away from the map: tap one the map itself has at its
      // point, else bring the first one to the centre and look again.
      pt = await page.evaluate(k => {
        const view = window.__tpbus.view,
          found = view.gl // GL-specific, as headCount
            .queryRenderedFeatures({ layers: ['sig-live'] })
            .filter(f => f.properties.k === k && String(f.properties.id).startsWith('d:'));
        for (const f of found) {
          const q = view.project(f.geometry.coordinates),
            at = { x: q.x, y: q.y - 10 };
          if (document.elementFromPoint(at.x, at.y)?.classList.contains('maplibregl-canvas')) return at;
        }
        if (found[0]) view.jumpTo({ center: found[0].geometry.coordinates });
        return null;
      }, k);
    }
    assert.ok(pt, `a '${k}' head is on screen at z${zoom}`);
    await page.mouse.click(pt.x, pt.y);
    await page.waitForFunction(() => !!document.getElementById('mapcard')?.innerText?.trim(), null, { timeout: 10000 });
    if (shots) await page.screenshot({ path: `${shots}/${shot}.png` });
    const text = (await page.evaluate(() => document.getElementById('mapcard').innerText)).replace(/\s+/g, ' ');
    // the open card's head is ringed (GL-specific, as headCount)
    for (
      let i = 0;
      i < 20 && !(await page.evaluate(() => window.__tpbus.view.gl.queryRenderedFeatures({ layers: ['sig-sel'] }).length));
      i++
    )
      await page.waitForTimeout(250);
    assert.ok(
      await page.evaluate(() => window.__tpbus.view.gl.queryRenderedFeatures({ layers: ['sig-sel'] }).length),
      'the head is ringed',
    );
    await page.evaluate(() => document.querySelector('#mapcard .mc-close')?.click());
    await page.waitForTimeout(500);
    return text;
  };

  const approach = await tap('h', 19.4, '4-approach-card');
  assert.match(approach, /^Signal heading (north|east|south|west)/, `approach card names its heading: ${approach}`);
  assert.match(approach, /信義路五段松智路/, 'approach card names the junction');
  assert.match(approach, /Red|Green|Yellow|Amber|Flashing/, `approach card shows a movement state: ${approach}`);
  assert.match(approach, /Confidence/);
  assert.match(approach, /Plan in force #\d+ · cycle \d+ s/);
  assert.match(approach, /Source Taipei published plan/);
  assert.match(approach, /A model estimate, not live signal data/, 'approach card says it is an estimate');

  // The bundle going away takes its heads off the map. GL-specific, as headCount.
  await page.evaluate(() => window.__tpbus.view.jumpTo({ zoom: 18.2 }));
  for (let i = 0; i < 40 && !(await headCount('h')); i++) await page.waitForTimeout(500);
  assert.ok((await headCount('h')) >= 2, 'heads are drawn before the bundle goes');
  await page.evaluate(() => window.__tpbus.diagnostics.actions.dropSignalDirections());
  for (let i = 0; i < 20 && (await headCount('h')); i++) await page.waitForTimeout(250);
  assert.equal(await headCount('h'), 0, 'no heads are left once the bundle is gone');

  assert.deepEqual(errors, [], 'no page errors');
  console.log('tsdm-signal-heads ok');
} finally {
  await browser.close();
}
