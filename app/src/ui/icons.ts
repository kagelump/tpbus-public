// Small UI icons as inline SVG, sized by the font (1em) and coloured by `color`, in place of text glyphs (⋯ ◎ ✕) that a platform's
// fonts may not have: the iOS 26.3 Simulator draws all three as the missing-glyph box. The button around each one carries its
// accessible name; the icons themselves are hidden from screen readers unless given a label.

export const svg = (body: string, label?: string) =>
  `<svg class="icon" viewBox="0 0 24 24" width="1em" height="1em" ${label ? `role="img" aria-label="${label}"` : 'aria-hidden="true"'} focusable="false">${body}</svg>`;

// "Show where I am" in each platform's own shape (ui/platform-look, `data-icons` on <html> picks one; style.css hides the other):
// Apple Maps' arrow on iOS, Google Maps' crosshair elsewhere. Off you, the arrow is an outline and the crosshair has no centre dot;
// on you (`#locate.centered`) the arrow fills and the dot shows, as in both platforms' maps.
const LOCATE =
  '<g class="ic-ios"><path class="loc-arrow" d="M20.2 3.8 4.3 10.5c-.7.3-.6 1.2.1 1.4l7 1.7 1.7 7c.2.7 1.1.8 1.4.1z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></g>' +
  '<g class="ic-md"><circle cx="12" cy="12" r="7" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><circle class="loc-dot" cx="12" cy="12" r="3.2" fill="currentColor"/></g>';
const CLOSE = '<path d="M6 6 18 18M18 6 6 18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>';

/** ◎ (show where you are): the arrow on iOS, the crosshair elsewhere. */
export const ICON_LOCATE = svg(LOCATE);
/** ◎ struck through (Apple's location.slash, Google's location_disabled): location is off, not allowed or missing. The slash's wide stroke in the button's background cuts the arrow or crosshair so the
 *  strike reads at 24 px without relying on colour. */
export const ICON_LOCATE_OFF = svg(
  `${LOCATE}<path d="M4.5 4.5 19.5 19.5" fill="none" stroke="var(--fab-bg, #fff)" stroke-width="5" stroke-linecap="round"/><path d="M4.5 4.5 19.5 19.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>`,
);
/** Directions: the trip planner's button (index.html draws the same one in the search bar and the stop's header). */
export const ICON_DIRECTIONS = svg(
  '<path fill="currentColor" d="M21.71 11.29l-9-9a.996.996 0 0 0-1.41 0l-9 9a.996.996 0 0 0 0 1.41l9 9c.39.39 1.02.39 1.41 0l9-9a.996.996 0 0 0 0-1.41zM14 14.5V12h-4v3H8v-4c0-.55.45-1 1-1h5V7.5l3.5 3.5-3.5 3.5z"/>',
);
/** ✕ (close). */
export const ICON_CLOSE = svg(CLOSE);
/** ◎ inside running text, read by its name (`label`, already in the text's language and HTML-safe). */
export const inlineLocateIcon = (label: string) => svg(LOCATE, label);

// The tier marks next to a time (core/types EtaTier): live signal arcs (green, two arcs: a city feed; grey, one arc: a relayed feed
// that can lag, told apart by shape as well as colour), and a clock for a timetable time. Colours are CSS (`.tier-high`, `.tier-mid`, `.tier-scheduled`); on a white-on-colour card both arcs turn
// white and the high mark keeps its green dot.
const ARCS =
  '<circle class="tier-dot" cx="6" cy="18" r="2.4" fill="currentColor"/><path d="M5 11.5a7.5 7.5 0 0 1 7.5 7.5M5 5a14 14 0 0 1 14 14" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/>';
const ARC =
  '<circle class="tier-dot" cx="6" cy="18" r="2.4" fill="currentColor"/><path d="M5 11.5a7.5 7.5 0 0 1 7.5 7.5" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/>';
const CLOCK =
  '<circle cx="12" cy="12" r="8.2" fill="none" stroke="currentColor" stroke-width="2.3"/><path d="M12 7.5V12l3 2" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"/>';
// A stand-in time while the live feed's first download is on its way: an open ring that turns (still under reduced motion).
const SPINNER =
  '<circle cx="12" cy="12" r="8.2" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-dasharray="36 16"/>';
/** A tier's mark (HTML, hidden from screen readers: the accessible name says the tier in words); `pending`: the loading spinner. */
export const tierMark = (tier: 'high' | 'mid' | 'scheduled', pending?: boolean) =>
  pending
    ? `<i class="tier tier-loading" aria-hidden="true">${svg(SPINNER)}</i>`
    : `<i class="tier tier-${tier}" aria-hidden="true">${svg(tier === 'scheduled' ? CLOCK : tier === 'mid' ? ARC : ARCS)}</i>`;
