// Typing with an input method, in the main search and the trip planner's search, with the browser's own composition events (CDP
// Input.imeSetComposition). Plain letters still being composed (Gboard with TalkBack on, 拼音) are searched after a pause; half a
// character (注音, 倉頡) is not, and leaves the list as it was. Drawing the list neither ends the composition nor takes the focus, and
// committing the text it was drawn for does not draw it again.
//   npm run dev -- --host 127.0.0.1 --port 5199
//   node e2e/search-composing.mjs http://127.0.0.1:5199
import assert from 'node:assert/strict';
import { launch, open } from './stop-journey-lib.mjs';

const browser = await launch();
const errors = [];
const { page } = await open(browser, errors);
const cdp = await page.context().newCDPSession(page);
const compose = text => cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
/** Types letter by letter into the composition, as a keyboard does. */
const composeEach = async (text, before = '') => {
  for (let i = 1; i <= text.length; i++) await compose(before + text.slice(0, i));
};
/** Longer than the pause before composed text is searched. */
const PAUSE = 700;

async function check(name, box, row) {
  const rows = () => page.locator(row).allTextContents();
  const state = () =>
    page.evaluate(
      sel => ({ value: document.querySelector(sel).value, focused: document.activeElement === document.querySelector(sel) }),
      box,
    );
  await page.evaluate(sel => {
    window.__ends = 0;
    document.querySelector(sel).addEventListener('compositionend', () => window.__ends++);
  }, box);
  const ends = () => page.evaluate(() => window.__ends);
  const clear = async () => {
    await page.fill(box, '');
    await page.waitForTimeout(PAUSE);
  };
  await page.focus(box);

  // 1. Latin letters, never committed: found, and the keyboard goes on composing in the box.
  await composeEach('dunhua');
  await page.waitForFunction(([sel]) => /Dunhua|敦化/i.test(document.querySelector(sel)?.textContent ?? ''), [row], { timeout: 5000 });
  assert.deepEqual(await state(), { value: 'dunhua', focused: true });
  await composeEach(' road', 'dunhua');
  assert.deepEqual(await state(), { value: 'dunhua road', focused: true }, `${name}: the composition went on`);
  await compose('dunhua');
  await page.waitForTimeout(PAUSE);
  assert.equal(await ends(), 0, `${name}: drawing the list does not end the composition`);
  // Committed: the same text, so the same rows, not new ones under a screen reader's finger.
  // Once what the first search loads (places, stations) has been drawn too.
  await page.waitForFunction(
    sel => {
      const first = document.querySelector(sel);
      if (first.__since)
        return performance.now() - first.__since > 1500 && !document.querySelector('.place-loading, .pk-list [role="status"]');
      first.__since = performance.now();
      return false;
    },
    row,
    { timeout: 30000, polling: 100 },
  );
  await page.evaluate(sel => (document.querySelector(sel).__kept = true), row);
  await cdp.send('Input.insertText', { text: 'dunhua' });
  await page.waitForTimeout(PAUSE);
  assert.equal(await ends(), 1);
  assert.equal(await page.evaluate(sel => document.querySelector(sel).__kept, row), true, `${name}: the list is not drawn again`);
  console.log(`${name}: Latin letters are searched while composed: passed`);

  // 2. 注音 and 倉頡: the list waits for the character.
  for (const [method, steps, text] of [
    ['注音', ['ㄒ', 'ㄒㄧ', 'ㄒㄧㄣ', '信', '信ㄧ', '信ㄧˋ'], '信義'],
    ['倉頡', ['人', '人卜', '人卜口', '信廿', '信廿土'], '信義'],
  ]) {
    await clear();
    await page.keyboard.type('dunhua');
    await page.waitForTimeout(PAUSE);
    const was = await rows();
    assert.ok(was.length, `${name}: rows before ${method}`);
    await page.evaluate(sel => document.querySelector(sel).select(), box);
    for (const s of steps) {
      await compose(s);
      await page.waitForTimeout(400);
      assert.deepEqual(await rows(), was, `${name}: ${method} ${s} leaves the list`);
    }
    await cdp.send('Input.insertText', { text });
    await page.waitForFunction(([sel, t]) => document.querySelector(sel)?.textContent.includes(t), [row, text], { timeout: 5000 });
    assert.deepEqual(await state(), { value: text, focused: true });
    console.log(`${name}: ${method} waits for the character: passed`);
  }

  // 3. 拼音: whatever the letters found, the list settles on the characters.
  await clear();
  await composeEach('xinyi');
  await page.waitForTimeout(PAUSE);
  await compose("xin'yi");
  await page.waitForTimeout(PAUSE);
  await cdp.send('Input.insertText', { text: '信義' });
  await page.waitForFunction(([sel, t]) => document.querySelector(sel)?.textContent.includes(t), [row, '信義'], { timeout: 5000 });
  assert.deepEqual(await state(), { value: '信義', focused: true });
  await clear();
  console.log(`${name}: 拼音 settles on the characters: passed`);
}

try {
  await check('main search', '#q', '#results .search-hit');
  await page.keyboard.press('Escape');
  await page.evaluate(() => window.__tpbus.openPlan());
  await page.waitForSelector('#plan-picker .pk-input, .pl-end', { timeout: 15000 });
  if (!(await page.locator('.pk-input').isVisible())) await page.locator('.pl-end.is-empty').first().click();
  await page.waitForSelector('.pk-input');
  await check('planner', '.pk-input', '.pk-row');
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
