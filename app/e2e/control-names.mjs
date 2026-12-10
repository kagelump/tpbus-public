// tpbus#449: the toggles and the ⋯ menu button are named by text inside them, as Chromium's accessibility tree computes it. Android's
// WebView drops aria-label from a button with aria-pressed or aria-haspopup (TalkBack and UIAutomator saw an unnamed toggle), but keeps
// the button's own text, so each control here must take its name from its contents, never from an aria-label. Desktop Chromium names
// either way; reading the name's source from the tree (CDP Accessibility) is what catches an aria-label coming back.
// Checked: ⋯ (aria-haspopup), the search box's keypad switch, the stop sheet's ☆ and boarding-side buttons, the route list's bell (all
// aria-pressed). The follow FAB (aria-pressed) is named the same way through ui/button-name.ts; tests/follow-controller.test.ts checks it.
// Run through e2e/run.mjs (under ?fixture&ridesim: the bell needs the simulated reminder runtime).
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const url = new URL(process.argv[2]);
url.searchParams.set('fixture', '');
url.searchParams.set('ridesim', '');
const browser = await chromium.launch({
  executablePath: process.env.CHROME,
  headless: true,
  args: ['--no-sandbox', '--use-angle=swiftshader'],
});
const context = await browser.newContext({ locale: 'en-US', viewport: { width: 420, height: 860 } });
const page = await context.newPage();
const errors = [];
page.on('pageerror', error => errors.push(String(error)));
const cdp = await context.newCDPSession(page);
await cdp.send('Accessibility.enable');

/** The accessible role, name and the name's winning source (contents, attribute:aria-label, …) of the one element `selector` matches. */
async function ax(selector) {
  const { root } = await cdp.send('DOM.getDocument', { depth: 0 });
  const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector });
  assert.ok(nodeId, `${selector} is in the page`);
  const { nodes } = await cdp.send('Accessibility.getPartialAXTree', { nodeId, fetchRelatives: false });
  const node = nodes[0];
  const win = node.name?.sources?.find(s => (s.value || s.attributeValue) && !s.superseded);
  return {
    role: node.role?.value,
    name: node.name?.value,
    source: win ? (win.type === 'attribute' ? `attribute:${win.attribute}` : win.type) : undefined,
    pressed: node.properties?.find(p => p.name === 'pressed')?.value?.value,
  };
}
/** `selector` is a button named `name`, by its contents, with no aria-label to lose. */
async function namedByText(selector, name, what) {
  const a = await ax(selector);
  assert.equal(a.role, 'button', `${what}: a button`);
  if (name instanceof RegExp) assert.match(a.name ?? '', name, `${what}: its name`);
  else assert.equal(a.name, name, `${what}: its name`);
  assert.equal(a.source, 'contents', `${what}: named by its text, not ${a.source} (Android's WebView drops aria-label here, #449)`);
  assert.equal(await page.locator(selector).getAttribute('aria-label'), null, `${what}: no aria-label`);
  return a;
}
const ready = () =>
  page.waitForFunction(() => window.__tpbus?.index?.routes && !document.getElementById('loading'), null, { timeout: 60000 });

const id = 'tpe:control-names-fixture';
const names = ['Boarding', 'Middle', 'Get off here'];
const addTestRoute = () =>
  page.evaluate(
    ({ id, names }) => {
      const app = window.__tpbus,
        index = app.index;
      index.routes[id] = { id, name: 'Test route', departure: names[0], destination: names.at(-1), operator: '' };
      index.sequences[`${id}:0`] = names.map((name, i) => {
        const stopId = `${id}:${i}`;
        index.locations[stopId] = { id: stopId, name, lon: 121.532 + i * 0.002, lat: 25.037, address: '', bearing: '' };
        return { routeId: id, stopId, direction: 0, seq: i, locationId: stopId, name };
      });
      app.openRouteDetail(id, 0);
    },
    { id, names },
  );

try {
  await page.goto(url.href);
  await ready();

  // ⋯ (aria-haspopup="menu"): UIAutomator saw only "⋯".
  await namedByText('#menubtn', 'Menu', '⋯ menu button');
  // The search box's keypad/keyboard switch (aria-pressed), shown while the search box has focus.
  await page.locator('#q').focus();
  await page.locator('#q-keys').waitFor();
  await namedByText('#q-keys', /bus keypad|standard keyboard/, 'keypad switch');

  // A stop: its ☆ and boarding-side buttons (aria-pressed).
  await page.locator('#q').fill('信義敦化路口');
  await page.locator('#results .search-hit').first().click();
  await page.waitForFunction(() => window.__tpbus.place && window.__tpbus.selLoc);
  await page.locator('#savestop').waitFor();
  assert.equal((await namedByText('#savestop', 'Add to favorites', '☆')).pressed, 'false');
  await page.locator('#savestop').click();
  await page.waitForFunction(() => document.getElementById('savestop').getAttribute('aria-pressed') === 'true');
  assert.equal((await namedByText('#savestop', 'Remove from favorites', '★')).pressed, 'true', '★ is pressed, under its new name');
  assert.equal(await page.locator('#savestop .star').textContent(), '★');
  const sides = await page.locator('#tabs .tab').count();
  assert.ok(sides >= 1, 'the stop has boarding-side buttons');
  for (let i = 1; i <= sides; i++) await namedByText(`#tabs .tab:nth-child(${i})`, /\S/, `boarding side ${i}`);

  // The route list's bell (aria-pressed): the issue's NAF toggle.
  await addTestRoute();
  const sheet = page.locator('#route-sheet');
  await sheet.locator('.rd-stop[data-occurrence="2"]').click();
  await sheet.locator('.rr-bell[data-occurrence="2"]').waitFor();
  const bell = await namedByText('#route-sheet .rr-bell[data-occurrence="2"]', 'Notify me before this stop · Get off here', 'bell');
  assert.equal(bell.pressed, 'false');

  assert.deepEqual(errors, []);
  console.log('control-names: ok');
} finally {
  await browser.close();
}
