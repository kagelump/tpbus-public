// Chinese map labels are drawn upright, in the Traditional Chinese faces data/base-style.ts names (withLocalCjk). MapLibre draws CJK
// text on the device with a canvas font built from the layer's text-font names, weight and style read from the first name; with
// OpenFreeMap's stacks the POI and water names came out as `italic 48px "Noto Sans Italic", sans-serif`. Latin text keeps its bundled
// glyph files. This reads the canvas fonts from MapLibre's GlyphManager (internal: check again on a MapLibre upgrade).
// Needs live base map tiles (tiles.openfreemap.org; `?fixture&tiles` keeps the live base map, bus data comes from the fixture): without
// them there are no base labels, and the flow reports itself not run (exit 77, e2e/flow-report.mjs): skipped, never a pass.
//   npm run dev -- --host 127.0.0.1 --port 5197 --strictPort
//   node e2e/cjk-label-fonts.mjs http://127.0.0.1:5197
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { NOT_RUN_EXIT } from './flow-report.mjs';

const url = new URL(process.argv[2] || 'http://127.0.0.1:5197/');
url.searchParams.set('fixture', '');
url.searchParams.set('tiles', ''); // the live base map: this flow checks it
const cached = path.join(os.homedir(), '.cache/ms-playwright/chromium-1228/chrome-linux64/chrome');
const browser = await chromium.launch({
  executablePath: process.env.CHROME || (fs.existsSync(cached) ? cached : undefined),
  headless: true,
  args: ['--no-sandbox', '--use-angle=swiftshader'],
});
const errors = [];
const glyphFiles = new Set();

try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, locale: 'zh-TW' });
  page.on('pageerror', e => errors.push(String(e)));
  page.on('request', r => {
    const u = new URL(r.url());
    if (/\/fonts\//.test(u.pathname)) glyphFiles.add(u.host === url.host ? u.pathname : u.href);
  });
  await page.goto(url.href);
  await page.waitForFunction(() => window.__tpbus && !document.getElementById('loading'), null, { timeout: 90000 });
  // Shops and a pond near Taipei Main Station: POI and water names (the italic layers) and road names (regular).
  const fonts = {};
  for (const [lon, lat, zoom] of [
    [121.5205, 25.0505, 17.2],
    [121.5163, 25.0418, 16.4],
  ]) {
    Object.assign(
      fonts,
      await page.evaluate(
        async ([lon, lat, zoom]) => {
          // The glyphs GL JS loaded are GL-specific (`view.gl`, #391); the camera and the waits are renderer-neutral.
          const view = window.__tpbus.view,
            m = view.gl;
          view.jumpTo({ center: [lon, lat], zoom, pitch: 0, bearing: 0 });
          await view.whenBaseShown(20000);
          await new Promise(requestAnimationFrame); // let the jump request its tiles before asking whether the map is idle
          await view.whenIdle(10000);
          const out = {};
          for (const [stack, e] of Object.entries(m.style.glyphManager.entries)) {
            const local = Object.keys(e.glyphs.default).filter(ch => /\p{Script=Han}/u.test(ch));
            if (!local.length) continue;
            const t = await (e.tinySDF ?? e.ideographTinySDF);
            out[stack] = { font: t?.ctx?.font ?? null, sample: local.slice(0, 6).join('') };
          }
          return out;
        },
        [lon, lat, zoom],
      ),
    );
  }
  console.log(JSON.stringify({ fonts, glyphFiles: [...glyphFiles] }, null, 1));
  if (!Object.keys(fonts).length) {
    console.log('not-run: no Chinese base map labels drawn; this check needs tiles.openfreemap.org');
    await browser.close();
    process.exit(NOT_RUN_EXIT);
  }
  const stacks = Object.keys(fonts);
  assert.ok(
    stacks.some(s => s.endsWith('Noto Sans Italic')),
    `the POI and water layers should have drawn Chinese text: ${stacks.join(' | ')}`,
  );
  for (const [stack, { font, sample }] of Object.entries(fonts)) {
    assert.ok(font, `${stack}: no canvas font`);
    // style and weight come before the size: `italic 48px "Noto Sans Italic", …` was the slanted one
    assert.doesNotMatch(font.split(/\d+px/)[0], /italic|oblique/i, `${stack} draws ${sample} slanted: ${font}`);
    assert.match(font, /"PingFang TC", "Noto Sans CJK TC"/, `${stack} draws ${sample} without the Traditional Chinese faces: ${font}`);
    assert.equal(/^bold /.test(font), / Bold$/.test(stack), `${stack}: weight ${font}`);
  }
  for (const f of glyphFiles) assert.match(f, /^\/map\/fonts\/Noto%20Sans%20(Regular|Bold|Italic)\/\d+-\d+\.pbf$/, `glyph file ${f}`);
  assert.deepEqual(errors, []);
  console.log('ok: Chinese labels are drawn upright in the Traditional Chinese faces; Latin glyphs come from the bundled files');
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  await browser.close();
}
