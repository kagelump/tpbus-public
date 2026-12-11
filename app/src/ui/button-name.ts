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

/**
 * The same, for a renderer's HTML: a button's name as its first child, visually hidden. The button's visible content goes next to it
 * with aria-hidden="true", so the name is read once, and that name must contain every word the button shows (WCAG 2.5.3, label in
 * name: a voice-control user says what they see). tests/a11y.test.ts checks the renderers with `visibleTextInName`.
 */
export const buttonNameHtml = (name: string) =>
  `<span class="sr-only">${name.replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!)}</span>`;
