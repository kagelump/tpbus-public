// Bus buddy, the app's mascot (also the LINE support account's picture): a friendly bus face drawn as inline SVG, so it needs no
// image asset and stays sharp at any size. It appears only where the app talks to the rider or has nothing to show (feedback,
// empty lists, a plan with no bus, the startup error, About), never on the map or next to arrival times.
//
// The artwork's master copy and its generator live with the design files; keep the geometry here in step with them.

export type MascotMood = 'default' | 'happy' | 'sorry' | 'puzzled';
export type MascotBubble = 'dots' | 'heart' | 'none';

export interface MascotOptions {
  /** The speech bubble at the top right: typing dots (the support bot), a heart (thanks) or none. Default: none. */
  bubble?: MascotBubble;
  /** Extra class on the <svg> (sizes and placement are set in CSS). */
  className?: string;
}

const Y = 250; // the bus body's top edge in artwork units
const EYE_Y = Y + 240;
const EYES = [430, 594] as const;
const WHITE = '#fff';
const DARK = '#0c4a37';
const YELLOW = '#f5b83d';
// Outline width in artwork units: about 1.5 px at the smallest size the app shows (48 px wide with a bubble), so the near-white body
// still has an edge on the app's pale mint and white surfaces.
// The no-bubble viewBox leaves 14 units above the body, so keep this at 28 or less or move the viewBox too.
const OUTLINE = 22;
const BUBBLE_OUTLINE = 11; // thinner, so the dots inside are not crowded at 48 px

function eyes(mood: MascotMood): string {
  const parts: string[] = [];
  for (const x of EYES) {
    if (mood === 'happy') {
      // Closed, smiling eyes: an upturned arc.
      parts.push(
        `<path d="M${x - 32} ${EYE_Y + 10} Q${x} ${EYE_Y - 44} ${x + 32} ${EYE_Y + 10}" stroke="${WHITE}" stroke-width="20" fill="none" stroke-linecap="round"/>`,
      );
      continue;
    }
    const ry = mood === 'puzzled' && x === EYES[1] ? 42 : 50;
    const [dx, dy] = mood === 'sorry' ? [0, 16] : mood === 'puzzled' ? [-10, -12] : [9, -12];
    const pr = mood === 'sorry' ? 20 : 22;
    parts.push(
      `<ellipse cx="${x}" cy="${EYE_Y}" rx="38" ry="${ry}" fill="${WHITE}"/>`,
      `<circle cx="${x + dx}" cy="${EYE_Y + dy}" r="${pr}" fill="#0a3d2e"/>`,
      `<circle cx="${x + dx + 8.8}" cy="${EYE_Y + dy - 8.8}" r="7" fill="${WHITE}"/>`,
    );
  }
  if (mood === 'sorry')
    // Worried brows: inner ends raised.
    parts.push(`<path d="M396 432 L460 412 M628 432 L564 412" stroke="${WHITE}" stroke-width="14" fill="none" stroke-linecap="round"/>`);
  if (mood === 'puzzled')
    // One brow raised over the smaller eye.
    parts.push(`<path d="M562 416 Q594 394 626 410" stroke="${WHITE}" stroke-width="14" fill="none" stroke-linecap="round"/>`);
  return parts.join('');
}

function mouth(mood: MascotMood): string {
  const my = Y + 328;
  switch (mood) {
    case 'happy':
      return (
        `<path d="M462 ${my - 10} Q512 ${my + 62} 562 ${my - 10} Z" fill="${WHITE}" stroke="${WHITE}" stroke-width="10" stroke-linejoin="round"/>` +
        `<ellipse cx="512" cy="${my + 22}" rx="22" ry="11" fill="#ff8f7a"/>`
      );
    case 'sorry':
      return `<path d="M480 ${my + 22} Q512 ${my} 544 ${my + 22}" stroke="${WHITE}" stroke-width="16" fill="none" stroke-linecap="round"/>`;
    case 'puzzled':
      return `<path d="M478 ${my + 10} Q495 ${my - 2} 512 ${my + 10} Q529 ${my + 22} 546 ${my + 10}" stroke="${WHITE}" stroke-width="14" fill="none" stroke-linecap="round"/>`;
    default:
      return `<path d="M468 ${my} Q512 ${my + 37} 556 ${my}" stroke="${WHITE}" stroke-width="18" fill="none" stroke-linecap="round"/>`;
  }
}

/** The speech bubble: one outline (circle plus a curved tail pointing down-left at the bus). */
function bubble(kind: MascotBubble): string {
  if (kind === 'none') return '';
  const [cx, cy, r] = [772, 262, 102];
  const pt = (deg: number) => {
    const a = (deg * Math.PI) / 180;
    return `${(cx + r * Math.cos(a)).toFixed(1)} ${(cy + r * Math.sin(a)).toFixed(1)}`;
  };
  const p1 = pt(100);
  const d = `M${p1} Q${cx - 0.38 * r} ${cy + 1.12 * r} ${cx - 0.98 * r} ${cy + 1.36 * r} Q${cx - 0.86 * r} ${cy + 0.92 * r} ${pt(150)} A${r} ${r} 0 1 1 ${p1}Z`;
  const inner =
    kind === 'heart'
      ? `<path d="M${cx} ${cy + 40} C${cx - 72} ${cy - 4} ${cx - 27} ${cy - 54} ${cx} ${cy - 16} C${cx + 27} ${cy - 54} ${cx + 72} ${cy - 4} ${cx} ${cy + 40}Z" fill="#e05a47"/>`
      : [-46, 0, 46].map(dx => `<circle cx="${cx + dx}" cy="${cy}" r="17" fill="${DARK}"/>`).join('');
  return `<path d="${d}" fill="${YELLOW}" stroke="${DARK}" stroke-width="${BUBBLE_OUTLINE}" stroke-linejoin="round"/>${inner}`;
}

/**
 * The mascot as an SVG string, decorative (hidden from screen readers: the text next to it says what matters). It uses no gradients,
 * clip paths or ids: several can share a page, and one inside a closed (display: none) dialog cannot break another's fills. Pure: the
 * same arguments give the same string.
 */
export function mascotSvg(mood: MascotMood = 'default', opts: MascotOptions = {}): string {
  const kind = opts.bubble ?? 'none';
  // Frame: the full body (mirrors and wheels); with a bubble, also the room it needs above and to the right.
  const viewBox = kind === 'none' ? '164 236 696 616' : '150 140 740 740';
  const cls = ['mascot', `mascot-${mood}`, opts.className].filter(Boolean).join(' ');
  const blush = `<ellipse cx="350" cy="${Y + 332}" rx="32" ry="17" fill="#ff8f7a" fill-opacity=".8"/><ellipse cx="674" cy="${Y + 332}" rx="32" ry="17" fill="#ff8f7a" fill-opacity=".8"/>`;
  return (
    `<svg class="${cls}" xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" aria-hidden="true" focusable="false">` +
    // wheels, mirrors, body (white above the stripes, mint below them)
    `<rect x="284" y="${Y + 502}" width="100" height="88" rx="30" fill="#0b1f18"/><rect x="640" y="${Y + 502}" width="100" height="88" rx="30" fill="#0b1f18"/>` +
    `<path d="M236 ${Y + 102} H206 V${Y + 126} M768 ${Y + 102} H818 V${Y + 126}" stroke="${DARK}" stroke-width="14" fill="none" stroke-linejoin="round"/>` +
    `<rect x="180" y="${Y + 116}" width="40" height="84" rx="16" fill="${DARK}"/><rect x="804" y="${Y + 116}" width="40" height="84" rx="16" fill="${DARK}"/>` +
    `<rect x="232" y="${Y}" width="540" height="540" rx="110" fill="#f7fbf8"/>` +
    `<path d="M232.7 ${Y + 442} H771.3 A110 110 0 0 1 662 ${Y + 540} H342 A110 110 0 0 1 232.7 ${Y + 442}Z" fill="#dcece2"/>` +
    `<rect x="232" y="${Y + 414}" width="540" height="16" fill="#146d50"/><rect x="232.7" y="${Y + 434}" width="538.6" height="8" fill="${YELLOW}"/>` +
    // outline over the body's edge (and the tops of the wheels), drawn after its fills so the mint lower part cannot cover it
    `<rect x="232" y="${Y}" width="540" height="540" rx="110" fill="none" stroke="${DARK}" stroke-width="${OUTLINE}"/>` +
    // destination sign, windshield and its glint
    `<rect x="322" y="${Y + 38}" width="380" height="68" rx="24" fill="${DARK}"/><rect x="350" y="${Y + 58}" width="324" height="28" rx="14" fill="${YELLOW}"/>` +
    `<rect x="282" y="${Y + 136}" width="440" height="254" rx="62" fill="#0e4a37"/>` +
    `<path d="M306 ${Y + 300} L392 ${Y + 164}" stroke="#fff" stroke-opacity=".08" stroke-width="40" stroke-linecap="round"/>` +
    // face
    eyes(mood) +
    blush +
    mouth(mood) +
    // headlights and grille
    `<circle cx="316" cy="${Y + 478}" r="32" fill="${YELLOW}"/><circle cx="708" cy="${Y + 478}" r="32" fill="${YELLOW}"/><rect x="432" y="${Y + 464}" width="160" height="30" rx="15" fill="#a9cdb8"/>` +
    bubble(kind) +
    `</svg>`
  );
}
