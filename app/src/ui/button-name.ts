// A toggle's accessible name as visually hidden text inside it, never aria-label: on Android's WebView a button with aria-pressed
// or aria-haspopup loses its aria-label in the accessibility tree, so TalkBack and UIAutomator see an unnamed toggle (tpbus#449).
// The visible content (an icon or a glyph) stays aria-hidden next to it.

/** Set `b`'s name to `name` through its `.sr-only` child (created first when missing), and drop any aria-label. */
export function setButtonName(b: HTMLElement, name: string) {
  let s = b.querySelector<HTMLElement>(':scope > .sr-only');
  if (!s) {
    s = document.createElement('span');
    s.className = 'sr-only';
    b.prepend(s);
  }
  if (s.textContent !== name) s.textContent = name;
  b.removeAttribute('aria-label');
}
