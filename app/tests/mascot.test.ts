import { describe, expect, it } from 'vitest';
import { mascotSvg, type MascotBubble, type MascotMood } from '../src/ui/mascot';

const moods: MascotMood[] = ['default', 'happy', 'sorry', 'puzzled'];
const bubbles: MascotBubble[] = ['none', 'dots', 'heart'];

describe('mascotSvg', () => {
  it('is decorative and hidden from screen readers', () => {
    const svg = mascotSvg();
    expect(svg).toMatch(/^<svg class="mascot mascot-default"/);
    expect(svg).toContain('aria-hidden="true"');
    expect(svg).toContain('focusable="false"');
    expect(svg).not.toMatch(/<title|<text/);
  });

  it('is pure and uses no ids, so copies on one page (or in a hidden dialog) cannot clash', () => {
    for (const mood of moods)
      for (const bubble of bubbles) {
        const svg = mascotSvg(mood, { bubble });
        expect(mascotSvg(mood, { bubble })).toBe(svg);
        expect(svg).not.toMatch(/\bid=|url\(#|<defs/);
        expect(svg.endsWith('</svg>')).toBe(true);
      }
  });

  it('draws a different face for each mood', () => {
    const faces = new Set(moods.map(m => mascotSvg(m)));
    expect(faces.size).toBe(moods.length);
    expect(mascotSvg('happy')).not.toContain('<ellipse cx="430"'); // closed eyes
    expect(mascotSvg('sorry')).toContain('M396 432 L460 412'); // worried brows
  });

  it('frames the speech bubble only when one is asked for', () => {
    expect(mascotSvg()).toContain('viewBox="164 236 696 616"');
    expect(mascotSvg('default', { bubble: 'dots' })).toContain('viewBox="150 140 740 740"');
    expect(mascotSvg('default', { bubble: 'dots' }).match(/r="17"/g)).toHaveLength(3);
    expect(mascotSvg('happy', { bubble: 'heart' })).toContain('#e05a47');
    expect(mascotSvg('default', { className: 'about-mascot' })).toContain('class="mascot mascot-default about-mascot"');
  });
});
