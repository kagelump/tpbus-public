// The 3D dial inside the compass button (stop view): a disc with the four directions that tips and turns with the camera (core/compass).
import { dialPose } from '../core/compass';

const LETTERS = { zh: ['北', '東', '南', '西'], en: ['N', 'E', 'S', 'W'] } as const;
const AT = [
  [0, -21],
  [21, 0],
  [0, 21],
  [-21, 0],
] as const;

const SVG =
  `<svg viewBox="-32 -32 64 64" aria-hidden="true"><circle class="face" r="30.5"/><circle class="ring" r="12.5"/>` +
  `<path class="north" d="M0 -13 5 0h-10z"/><path class="south" d="M0 13 -5 0h10z"/>` +
  AT.map(([x, y], i) => `<text x="${x}" y="${y}"${i ? '' : ' class="n"'}></text>`).join('') +
  `</svg>`;

/** Adds the dial to the button and returns how to pose it; writes the DOM only when something changed. */
export function mountCompassDial(button: HTMLElement): (pitch: number, bearing: number, lang: string) => void {
  const dial = document.createElement('span');
  dial.className = 'dial';
  dial.innerHTML = SVG;
  button.appendChild(dial);
  const letters = [...dial.querySelectorAll('text')];
  let written = '';
  return (pitch, bearing, lang) => {
    const { tilt, spin } = dialPose(pitch, bearing),
      key = `${tilt}|${spin}|${lang}`;
    if (key === written) return;
    written = key;
    dial.style.transform = `perspective(200px) rotateX(${tilt}deg) rotateZ(${spin}deg)`;
    letters.forEach((t, i) => {
      t.textContent = LETTERS[lang === 'en' ? 'en' : 'zh'][i]!;
      t.setAttribute('transform', `rotate(${-spin} ${AT[i]![0]} ${AT[i]![1]})`); // each letter stays upright on the disc
    });
  };
}
