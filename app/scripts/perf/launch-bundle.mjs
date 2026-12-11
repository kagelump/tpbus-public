// What the page parses before boot starts (tpbus#150), read from a production build's index.html: its entry script, every chunk the
// entry imports statically (modulepreload links), and its stylesheets. Pure parts here; scripts/launch-budget.mjs checks a build.

/** The launch files a built index.html names: scripts (the entry and its static imports) and stylesheets, as paths from the site root. */
export function launchFiles(html) {
  const attr = (tag, name) => tag.match(new RegExp(`\\s${name}="([^"]+)"`))?.[1];
  const scripts = [],
    styles = [];
  for (const tag of html.match(/<(script|link)\b[^>]*>/g) ?? []) {
    if (tag.startsWith('<script') && attr(tag, 'type') === 'module' && attr(tag, 'src')) scripts.push(attr(tag, 'src'));
    if (tag.startsWith('<link') && attr(tag, 'rel') === 'modulepreload' && attr(tag, 'href')) scripts.push(attr(tag, 'href'));
    if (tag.startsWith('<link') && attr(tag, 'rel') === 'stylesheet' && attr(tag, 'href')) styles.push(attr(tag, 'href'));
  }
  return { scripts, styles };
}

/** Over-budget findings: [{ what, value, limit }] for the launch's script and style bytes and any chunk named that launch must not load. */
export function checkLaunchBundle({ scripts, styles }, sizeOf, budget) {
  const total = list => list.reduce((n, f) => n + sizeOf(f), 0);
  const over = [];
  const js = total(scripts),
    css = total(styles);
  if (js > budget.scriptBytes) over.push({ what: 'launch script bytes', value: js, limit: budget.scriptBytes });
  if (css > budget.styleBytes) over.push({ what: 'launch style bytes', value: css, limit: budget.styleBytes });
  for (const f of [...scripts, ...styles])
    for (const name of budget.notAtLaunch)
      if (f.split('/').pop().startsWith(`${name}-`)) over.push({ what: `${f} loads at launch`, value: f, limit: 'a lazy chunk' });
  return over;
}
