// @vitest-environment happy-dom
// index.html's inline script: the loading screen's language before the app's code is in is the one the app then picks
// (core/i18n resolveLang), and its words are the ones the app writes there (app/bootstrap localizeStatic).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { htmlLang, LOCALE_STORAGE_KEY, readLang, resolveLang } from '../src/core/i18n';

const html = readFileSync(join(import.meta.dirname, '../index.html'), 'utf8');
const script = /<script>([\s\S]*?)<\/script>/.exec(html)![1]!;
const loading = /<div id="loading">[\s\S]*?<\/div>\s*<\/div>/.exec(html)![0];

/** The page as it stands when the script has run, with `saved` in storage and the phone's `languages`. */
function run(saved: string | null, languages: string[], blocked = false) {
  document.documentElement.lang = 'zh-Hant';
  document.title = '搭巴啦！';
  document.body.innerHTML = loading;
  const localStorage = {
    getItem: (k: string) => {
      if (blocked) throw new Error('blocked');
      return k === LOCALE_STORAGE_KEY ? saved : null;
    },
    setItem: () => {},
  };
  new Function('navigator', 'localStorage', script)({ language: languages[0], languages }, localStorage);
  return { localStorage, text: document.getElementById('loadtext')!.textContent };
}

describe('the loading screen before the app’s code', () => {
  it('follows the saved language, then the phone’s, as the app does', () => {
    for (const saved of [null, 'en', 'zh-Hant', 'fr', ''])
      for (const languages of [['en-US', 'zh-TW'], ['zh-TW', 'en-US'], ['ja-JP', 'en-GB'], ['ja-JP'], ['EN_us'], ['eng'], ['zh-CN'], []]) {
        const { localStorage, text } = run(saved, languages);
        const lang = resolveLang(readLang(localStorage), languages);
        const at = `${saved} ${languages.join()}`;
        expect(document.documentElement.lang, at).toBe(htmlLang(lang));
        expect(document.title, at).toBe(lang === 'en' ? 'Dabala!' : '搭巴啦！');
        expect(text, at).toBe(lang === 'en' ? 'Dabala!Loading map and stop data…' : '搭巴啦！載入地圖與站牌資料…');
      }
  });
  it('still follows the phone when storage is blocked', () => {
    expect(run(null, ['en-US'], true).text).toContain('Loading map');
  });
  it('writes the app’s own words', () => {
    const app = readFileSync(join(import.meta.dirname, '../src/app/bootstrap.ts'), 'utf8');
    for (const words of ["'搭巴啦！', 'Dabala!'", "'載入地圖與站牌資料…', 'Loading map and stop data…'"]) expect(app).toContain(words);
  });
});
