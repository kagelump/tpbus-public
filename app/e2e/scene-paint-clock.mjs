import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';

const url = new URL(process.argv[2] || 'http://127.0.0.1:5197/');
url.searchParams.set('fixture', '');
const cached = path.join(os.homedir(), '.cache/ms-playwright/chromium-1228/chrome-linux64/chrome');
const browser = await chromium.launch({
  executablePath: process.env.CHROME || (fs.existsSync(cached) ? cached : undefined),
  headless: true,
  args: ['--no-sandbox', '--use-angle=swiftshader'],
});
const errors = [];
// The base map's labels are in the full base style, which comes with its sprite and fonts (public/map); the public repo's stand-in style
// has none (no symbol layers), and there the label fade is not checked.
const BASE_LABELS = fs.existsSync(new URL('../public/map', import.meta.url));
/** Drawn minus channel allowed on a frame: float noise only (a 0.1 step of the channel is 100 times this). */
const EPS = 0.001;
/** The base labels' fade (core/theme.ts LABEL_FADE), plus slack for a loaded machine between the frame's start and this sample. */
const LABEL_FADE_MS = 150,
  LABEL_SLACK_MS = 120;

try {
  const page = await browser.newPage({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true });
  page.on('pageerror', e => errors.push(String(e)));
  await page.goto(url.href);
  await page.waitForFunction(() => window.__tpbus && !document.getElementById('loading'), null, { timeout: 90000 });
  const settle = () =>
    page.evaluate(async () => {
      const v = window.__tpbus.view;
      await v.whenBaseShown(15000);
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); // a drawn frame: whenIdle returns at once while still
      await v.whenIdle(8000);
      // whenIdle returns at once between AppCamera's per-frame jumps (the map is not moving between frames): wait for the tween itself
      const t0 = performance.now();
      while (window.__tpbus.diagnostics.cameraAnimating()) {
        if (performance.now() - t0 > 8000) throw new Error('the app camera is still animating');
        await new Promise(r => requestAnimationFrame(r));
      }
    });
  await settle();
  // the GL JS map's layers are up
  await page.waitForFunction(() => window.__tpbus.diagnostics.scenePaint() !== null, null, { timeout: 15000 });

  /** Runs `action` and records, on every drawn frame, each scene-driven value as drawn next to the channel value the app set. GL-specific:
   *  the drawn values are GL JS's paint (`view.gl` is the raw GL JS map), the channels the GL JS map's (`diagnostics.scenePaint()`). */
  const watch = action =>
    page.evaluate(
      action =>
        new Promise(resolve => {
          const t = window.__tpbus,
            paint = () => t.diagnostics.scenePaint(),
            m = t.view.gl,
            out = [],
            t0 = performance.now();
          const drawn = (id, prop) => {
            const v = m.style._layers[id]?.paint.get(prop);
            return typeof v === 'number' ? v : v?.value?.kind === 'constant' ? v.value.value : NaN;
          };
          const first = paint();
          if (!first) throw new Error('scenePaint() is null: the GL JS map is gone');
          const { buildingLayer, labelLayers } = first;
          const bStops = m.getPaintProperty(buildingLayer, 'fill-extrusion-opacity'); // ['interpolate', ['linear'], G, 0, o0, 1, o1]
          const label = labelLayers.find(id => m.getLayer(id) && m.getLayoutProperty(id, 'visibility') !== 'none');
          const on = () => {
            const p = paint() ?? { stylized: NaN, labels: NaN, markers: NaN }, // NaN: not set (a style rebuild), skipped as the sentinel is
              st = p.stylized;
            out.push({
              ms: Math.round(performance.now() - t0),
              st,
              zebra: drawn('zebra', 'line-opacity') / 0.92,
              building: (drawn(buildingLayer, 'fill-extrusion-opacity') - bStops[4]) / (bStops[6] - bStops[4]),
              labels: p.labels,
              label: label ? drawn(label, 'text-opacity') : null,
              markers: p.markers,
              stopLabel: drawn('stop-label', 'text-opacity'),
            });
          };
          on(); // the stationary map may render nothing until the detent commits
          m.on('render', on);
          if (action === 'open') {
            const [lng, lat] = t.view.camera().center;
            let best = null,
              bd = Infinity;
            for (const p of t.places) {
              const d = Math.hypot(p.lon - lng, p.lat - lat);
              if (d < bd && t.index.visitsByLocation[p.locations[0].id]) [bd, best] = [d, p];
            }
            t.selectPlace(best.id);
          } else t.closePlace();
          setTimeout(() => {
            m.off('render', on);
            resolve(out);
          }, 3000);
        }),
      action,
    );

  const check = (what, frames, end) => {
    assert.ok(frames.length > 1, `${what}: no render after the initial sample`);
    assert.notEqual(frames[0].st, end, `${what}: the paint test started at the destination detent`);
    assert.ok(
      frames.some(f => f.st === end),
      `${what}: the stylized channel never reached ${end}`,
    );
    const bad = [];
    for (const f of frames)
      for (const [k, ch] of [
        ['zebra', 'st'],
        ['building', 'st'],
        ['stopLabel', 'markers'],
      ]) {
        if (!(f[ch] >= 0)) continue; // the map's "not set yet" sentinel before the first scene frame
        if (!(Math.abs(f[k] - f[ch]) <= EPS)) bad.push(`${f.ms} ms: ${k} drawn ${(+f[k]).toFixed(3)}, ${ch} channel ${f[ch]}`);
      }
    // Base labels: a fade that starts on the switch, moves only toward the channel and ends within LABEL_FADE_MS.
    assert.equal(
      frames.every(f => f.label !== null),
      BASE_LABELS,
      `${what}: a visible base label layer ${BASE_LABELS ? 'missing' : 'in a style without labels'}`,
    );
    let prev = null,
      switchMs = -Infinity;
    for (const f of BASE_LABELS ? frames : []) {
      if (!(f.labels >= 0)) continue;
      if (prev && f.labels !== prev.labels) switchMs = f.ms;
      const lo = Math.min(prev ? prev.label : f.labels, f.labels) - EPS,
        hi = Math.max(prev ? prev.label : f.labels, f.labels) + EPS;
      if (!(f.label >= lo && f.label <= hi))
        bad.push(`${f.ms} ms: label drawn ${(+f.label).toFixed(3)} moved away from channel ${f.labels}`);
      if (f.ms - switchMs > LABEL_FADE_MS + LABEL_SLACK_MS && !(Math.abs(f.label - f.labels) <= EPS))
        bad.push(`${f.ms} ms: label drawn ${(+f.label).toFixed(3)}, channel ${f.labels} since ${switchMs} ms`);
      prev = f;
    }
    console.log(`${what}: ${frames.length} frames, ${bad.length} values drawn off the channel`);
    assert.deepEqual(bad.slice(0, 12), [], `${what}: the map drew values the scene had already left`);
  };

  check('open', await watch('open'), 1);
  await settle();
  check('close', await watch('close'), 0);
  assert.deepEqual(errors, []);
  console.log('ok: scene-driven paint is drawn on the frame the app sets it');
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  await browser.close();
}
