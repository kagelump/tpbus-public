// WCAG 2.5.3 (label in name) for renderer HTML: a button named by hidden text (ui/button-name `buttonNameHtml`) must say every word it
// shows, so a voice-control user can say what they see. axe's own rule only looks at aria-label, so the renderers' tests check this.
const decode = (s: string) =>
  s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&');
/** Letters and digits only, lower case: spacing, punctuation and symbols (·, ↻, ★) differ between a name and what is drawn. */
const words = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/** Each button in `html`: its name and the visible text pieces that the name leaves out. */
export function labelNotInName(html: string): Array<{ name: string; missing: string[] }> {
  return [...html.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)].map(([, attrs, body]) => {
    // Named by hidden text first in it, by aria-label, or (neither) by its own text, which says what it shows by itself.
    const named = /^\s*<span class="sr-only">([^<]*)<\/span>/.exec(body!);
    const label = /\baria-label="([^"]*)"/.exec(attrs!);
    const name = decode(named?.[1] ?? label?.[1] ?? body!.replace(/<[^>]*>/g, ''));
    const shown = body!
      .slice(named?.[0].length ?? 0)
      .split(/<[^>]*>/)
      .map(t => decode(t).trim())
      .filter(t => words(t));
    return { name, missing: shown.filter(t => !words(name).includes(words(t))) };
  });
}
