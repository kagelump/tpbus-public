// features/stop/tab-fit: no English word of a side tab's name broken in two ("Shibawanggon-g"). Where a shown word is wider than its tab,
// all of the stop's names are drawn one size smaller, then two; where that is not enough, the tabs stand in two rows. Every other stop's
// tabs are left alone. Loaded with features/stop/tiles, so the launch bundle carries none of it; the look is in sheet.css.

/** The name's size, of its usual one: 11 px, about 10, about 9 (no smaller). */
const STEPS = [1, 0.91, 0.82] as const;
const WORD = /[\p{Script=Latin}\d][^\s\p{Script=Han}-]*/gu;

/** A word of some tab's name runs on to a second line, and begins on one that shows (a name keeps two). */
export function breaksWord(tabs: HTMLElement): boolean {
  const range = tabs.ownerDocument.createRange();
  for (const name of tabs.querySelectorAll<HTMLElement>('.tab > i')) {
    const text = name.firstChild;
    if (!(text instanceof Text)) continue;
    const { bottom } = name.getBoundingClientRect();
    for (const { index, 0: word } of text.data.matchAll(WORD)) {
      range.setStart(text, index);
      range.setEnd(text, index + word.length);
      const tops = [...range.getClientRects()].map(r => Math.round(r.top));
      if (tops.length > 1 && Math.max(...tops) > Math.min(...tops) && Math.min(...tops) < bottom - 3) return true;
    }
  }
  return false;
}

/** Draw the names as large as holds every shown word whole, in one row of up to five tabs if any size does. */
export function fitTabs(tabs: HTMLElement, breaks = breaksWord): void {
  const draw = (step: number, rows: boolean) => {
    tabs.toggleAttribute('data-fit', step < 1 || rows);
    tabs.toggleAttribute('data-rows', rows);
    tabs.style.setProperty('--tab-step', `${step}`);
    tabs.style.setProperty('--tab-cols', `${Math.ceil(tabs.childElementCount / 2)}`);
  };
  // six or more in a row have no room for a time either
  for (const rows of tabs.childElementCount > 5 ? [true] : [false, true])
    for (const step of STEPS) {
      draw(step, rows);
      if (!breaks(tabs)) return;
    }
}

/** Keep them so: after each render that changes a name, and when the tabs show or change size (a turned phone, larger text). */
export function watchTabs(tabs: HTMLElement): void {
  let fitted = '';
  const fit = () => {
    if (!tabs.clientWidth) return void (fitted = ''); // peeked or closed: once they show
    fitted = names();
    fitTabs(tabs);
  };
  const names = () => [...tabs.querySelectorAll('.tab > i')].map(n => n.textContent).join('\n');
  // Before the next paint. A refresh changes only the times, and measures nothing.
  new MutationObserver(() => names() !== fitted && fit()).observe(tabs, { childList: true, characterData: true, subtree: true });
  // In the next frame: a second row makes the tabs taller, which the browser reports as an error inside the observer itself.
  new ResizeObserver(() => requestAnimationFrame(fit)).observe(tabs);
}
