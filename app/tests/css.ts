import { readFileSync } from 'node:fs';

/** Collapse formatting so stylesheet assertions survive reformatting: one space between tokens, none around
 *  punctuation, and no `;` before `}`. Apply it to both the stylesheet and the expected snippet. */
export const compactCss = (s: string): string =>
  s
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\s+/g, ' ')
    .replace(/\s*([{}:;,>])\s*/g, '$1')
    .replace(/;}/g, '}')
    .trim();

/** The app stylesheet, compacted (see compactCss). */
export const appCss = (): string => compactCss(readFileSync(new URL('../src/style.css', import.meta.url), 'utf8'));
