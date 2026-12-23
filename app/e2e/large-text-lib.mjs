// Large text, for the large-text flow and the native display-settings flow.

/**
 * The text size an Android rider set (Settings → Display → Font size), as the app's WebView applies it: `WebSettings.textZoom` multiplies
 * every font size and every fixed line height, and nothing else. A box sized in `em` does not grow: it is measured from the font size
 * before the zoom. Chromium has no switch for it on a desktop, so this rewrites them in each stylesheet, and in those the app adds later
 * (a screen's chunk brings its own). The native flow checks the real one.
 * Self-contained: it runs in the page, from its source.
 */
export function zoomText(scale) {
  const done = new WeakSet();
  const LENGTH = /\d(px|rem|vw|vh)/; // em, % and unitless follow the parent's size by themselves
  const zoom = (style, prop) => {
    const v = style.getPropertyValue(prop);
    if (LENGTH.test(v)) style.setProperty(prop, `calc((${v}) * ${scale})`, style.getPropertyPriority(prop));
  };
  const BOX =
    /^((min-|max-)?(width|height|inline-size|block-size)|(margin|padding|inset)(-.+)?|top|right|bottom|left|(row|column)-gap|border-.+-radius)$/;
  const unzoomBoxes = style => {
    for (const prop of [...style]) {
      if (!BOX.test(prop)) continue;
      const v = style.getPropertyValue(prop);
      if (/\dem\b/.test(v))
        style.setProperty(
          prop,
          v.replace(/-?[\d.]+em\b/g, em => `calc(${em} / ${scale})`),
          style.getPropertyPriority(prop),
        );
    }
  };
  const walk = rules => {
    for (const rule of rules) {
      if (rule.style) unzoomBoxes(rule.style);
      if (rule.style) for (const prop of ['font-size', 'line-height']) zoom(rule.style, prop);
      if (rule.cssRules) walk(rule.cssRules);
    }
  };
  const sheets = () => {
    for (const sheet of document.styleSheets) {
      if (done.has(sheet)) continue;
      done.add(sheet);
      walk(sheet.cssRules);
    }
  };
  // What no rule sizes: the page's own default, and the browser's for a control (13.333px).
  const defaults = document.createElement('style');
  defaults.textContent = ':where(html) { font-size: 16px } :where(button, input, select, textarea) { font-size: 13.333px }';
  document.head.prepend(defaults);
  sheets();
  new MutationObserver(sheets).observe(document.head, { childList: true });
  dispatchEvent(new Event('resize')); // as MainActivity does once the new size is in
}

/** Where each screen shows a time. A home pill's state in words ("Not departed") may be cut; a time may not. */
export const TIMES = {
  home: '#home .he:not(.st) :is(b, i), #home .hr-eta',
  stop: '#cards .bus .time, #tabs .tab .t',
  route: '#route-sheet .rd-eta',
  plan: '#plan-sheet :is(.pl-dur, .pl-arrive, .pl-rwhen, .pl-at)',
};

/**
 * The times under `selector` that a rider cannot read whole: text that runs out of a box that cuts it (`overflow` hidden or clip), or off
 * the side of the screen. What a scroller holds beyond its edge is not cut: it scrolls
 * there, and so do the two lists that a drag raises before it scrolls them (hidden overflow until the sheet is up). Self-contained, as `zoomText`.
 * @returns {{ seen: number, cut: string[] }}
 */
export function cutTimes(selector) {
  const cut = [];
  let seen = 0;
  for (const el of document.querySelectorAll(selector)) {
    if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
    const range = document.createRange();
    range.selectNodeContents(el);
    const text = range.getBoundingClientRect();
    if (!el.textContent.trim() || text.width < 1) continue;
    seen++;
    let scrollsX = false,
      scrollsY = false;
    for (let box = el; box && box !== document.documentElement; box = box.parentElement) {
      const cs = getComputedStyle(box);
      const r = box.getBoundingClientRect();
      const say = side => cut.push(`"${el.textContent.trim()}" is cut at the ${side} by ${box.id ? `#${box.id}` : `.${box.className}`}`);
      if (/auto|scroll/.test(cs.overflowX)) scrollsX = true;
      else if (cs.overflowX !== 'visible' && !scrollsX && (text.right > r.right + 1 || text.left < r.left - 1)) say('side');
      if (/auto|scroll/.test(cs.overflowY) || box.matches('#cards, #home-glance')) scrollsY = true;
      // a line box is taller than its digits: 3 px of it may go before a digit does
      else if (cs.overflowY !== 'visible' && !scrollsY && (text.bottom > r.bottom + 3 || text.top < r.top - 3)) say('bottom or top');
    }
    if (!scrollsX && (text.right > innerWidth + 1 || text.left < -1)) cut.push(`"${el.textContent.trim()}" runs off the screen`);
  }
  return { seen, cut: [...new Set(cut)] };
}
