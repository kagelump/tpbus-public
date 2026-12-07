// Small UI icons as inline SVG, sized by the font (1em) and coloured by `color`, in place of text glyphs (⋯ ◎ ✕) that a platform's
// fonts may not have: the iOS 26.3 Simulator draws all three as the missing-glyph box (#451). The button around each one carries its
// accessible name; the icons themselves are hidden from screen readers unless given a label.

const svg = (body: string, label?: string) =>
  `<svg class="icon" viewBox="0 0 24 24" width="1em" height="1em" ${label ? `role="img" aria-label="${label}"` : 'aria-hidden="true"'} focusable="false">${body}</svg>`;

const LOCATE =
  '<circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="12" cy="12" r="4" fill="none" stroke="currentColor" stroke-width="2"/>';
const CLOSE = '<path d="M6 6 18 18M18 6 6 18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>';

/** ◎ (show where you are). */
export const ICON_LOCATE = svg(LOCATE);
/** ✕ (close). */
export const ICON_CLOSE = svg(CLOSE);
/** ◎ inside running text, read by its name (`label`, already in the text's language and HTML-safe). */
export const inlineLocateIcon = (label: string) => svg(LOCATE, label);
