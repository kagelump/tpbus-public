// Canvas drawings for TSDM signal heads, made on demand from their icon keys (core/signals/heads.ts headKey):
//   dc-<tier>-<L S R light codes>[-m<move>]   chevron head: a small dark body with one arrow per movement the approach has, each in its own colour;
//   dh-<tier>-<L S R arrow lamps>-<ball>[-m<move>][-k]   Taipei-style head (-k: on a kerb post at its left edge): red / amber / green balls, and green arrow lamps under them for protected movements.
//   cd-<g|r>-<seconds>   ride countdown badge: seconds to the route movement's next change, in the colour it is now.
// Light codes: g green, y amber, r red, f flashing amber, F flashing red, u unknown, - absent. Arrow lamps: A lit, o dark, - none.
// Tier outline: v verified (solid green), w weak (solid amber), u unverified (dashed grey), x contradicted by buses (dotted, always unknown). `-mX`: a selected route uses movement X (ringed).

export const SCALE = 3;
const LIGHT: Record<string, string> = { g: '#2EE08F', y: '#FFC21A', r: '#FF4B45', f: '#FFC21A', F: '#FF4B45', u: '#8E979E' };
const BODY = '#2B3138';

/** An arrow glyph for movement m ('L' | 'S' | 'R') centred at (x, y), size s, as seen by the driver (up = ahead). */
function arrow(g: CanvasRenderingContext2D, m: string, x: number, y: number, s: number) {
  g.save();
  g.translate(x, y);
  g.rotate(m === 'L' ? -Math.PI / 2 : m === 'R' ? Math.PI / 2 : 0);
  g.beginPath();
  g.moveTo(0, -s / 2);
  g.lineTo(s * 0.42, -s * 0.05);
  g.lineTo(s * 0.16, -s * 0.05);
  g.lineTo(s * 0.16, s / 2);
  g.lineTo(-s * 0.16, s / 2);
  g.lineTo(-s * 0.16, -s * 0.05);
  g.lineTo(-s * 0.42, -s * 0.05);
  g.closePath();
  g.restore();
}

function canvas(w: number, h: number) {
  const cv = document.createElement('canvas');
  cv.width = Math.ceil(w * SCALE);
  cv.height = Math.ceil(h * SCALE);
  const g = cv.getContext('2d', { willReadFrequently: true })!;
  g.scale(SCALE, SCALE);
  return { g, out: () => g.getImageData(0, 0, cv.width, cv.height) };
}
/** Halo and body shared by both styles; then a stem with its foot at the anchor: bottom centre, or bottom left (`kerb`). */
function frame(g: CanvasRenderingContext2D, w: number, bodyH: number, h: number, kerb = false) {
  const x = kerb ? 1.5 : w / 2 - 1;
  g.fillStyle = BODY;
  g.fillRect(x, bodyH - 1, 2, h - bodyH + 0.5);
  g.strokeStyle = '#fff';
  g.lineWidth = 0.8;
  g.strokeRect(x, bodyH - 1, 2, h - bodyH + 0.5);
  g.beginPath();
  g.roundRect(0.75, 0.75, w - 1.5, bodyH, 5);
  g.fillStyle = '#fff';
  g.fill();
  g.lineWidth = 1;
  g.strokeStyle = 'rgba(0,0,0,0.28)';
  g.stroke();
  g.beginPath();
  g.roundRect(2.25, 2.25, w - 4.5, bodyH - 3, 3.8);
  g.fillStyle = BODY;
  g.fill();
}
function ring(g: CanvasRenderingContext2D, x: number, y: number, r: number) {
  g.beginPath();
  g.arc(x, y, r, 0, Math.PI * 2);
  g.lineWidth = 1.4;
  g.strokeStyle = '#ffffff';
  g.stroke();
}

/** Chevron head: one arrow per movement the approach has, coloured by that movement's light. */
export function drawChevronHead(key: string): ImageData | null {
  const m = /^dc-([vwux])-([gyrfFu-]{3})(?:-m([LSR]))?$/.exec(key);
  if (!m) return null;
  const codes = m[2]!,
    moves = ['L', 'S', 'R'].filter((_, i) => codes[i] !== '-');
  if (!moves.length) moves.push('S');
  const cell = 8.5,
    w = Math.max(18, moves.length * cell + 8),
    bodyH = 15,
    h = 23,
    { g, out } = canvas(w, h);
  frame(g, w, bodyH, h);
  moves.forEach((mv, i) => {
    const code = codes['LSR'.indexOf(mv)] ?? 'u',
      x = w / 2 + (i - (moves.length - 1) / 2) * cell,
      y = 8.4,
      col = LIGHT[code] ?? LIGHT.u!;
    if (code === 'g' || code === 'y' || code === 'r') {
      g.beginPath();
      g.arc(x, y, 4.2, 0, Math.PI * 2);
      g.fillStyle = col + '40';
      g.fill();
    }
    arrow(g, mv, x, y, 7);
    if (code === 'f' || code === 'F') {
      g.lineWidth = 1.1;
      g.strokeStyle = col;
      g.stroke();
    } else {
      g.fillStyle = col;
      g.fill();
    }
    if (m[3] === mv) ring(g, x, y, 4.6);
  });
  return out();
}

/**
 * Taipei-style head: three balls (red, amber, green; one lit), then a row of arrow lamps for movements the approach ever gets on an arrow.
 * A `-k` suffix stands the head on a kerb post at its left edge (the follow view anchors it bottom-left, so the head never covers the road).
 */
export function drawRealHead(key: string): ImageData | null {
  const m = /^dh-([vwux])-([Ao-]{3})-([gyrfFu])(?:-m([LSR]))?(-k)?$/.exec(key);
  if (!m) return null;
  const lamps = m[2]!,
    ball = m[3]!,
    arrows = ['L', 'S', 'R'].filter((_, i) => lamps[i] !== '-');
  const cell = 8,
    w = Math.max(3, arrows.length) * cell + 8,
    bodyH = arrows.length ? 22.5 : 14.5,
    h = bodyH + 8,
    { g, out } = canvas(w, h);
  frame(g, w, bodyH, h, !!m[5]);
  const lit = ball === 'r' || ball === 'F' ? 0 : ball === 'y' || ball === 'f' ? 1 : ball === 'g' ? 2 : -1;
  const balls: [string, string][] = [
    ['#FF4B45', '#4A2B2B'],
    ['#FFC21A', '#4A412B'],
    ['#2EE08F', '#1F4A38'],
  ];
  balls.forEach(([on, off], i) => {
    const x = w / 2 + (i - 1) * cell,
      y = 8.3;
    if (i === lit) {
      g.beginPath();
      g.arc(x, y, 3.9, 0, Math.PI * 2);
      g.fillStyle = on + '66';
      g.fill();
    }
    g.beginPath();
    g.arc(x, y, 3, 0, Math.PI * 2);
    if (i === lit && (ball === 'f' || ball === 'F')) {
      g.fillStyle = off;
      g.fill();
      g.lineWidth = 1.2;
      g.strokeStyle = on;
      g.stroke();
    } else {
      g.fillStyle = i === lit ? on : ball === 'u' ? '#3a4047' : off;
      g.fill();
    }
  });
  arrows.forEach((mv, i) => {
    const on = lamps['LSR'.indexOf(mv)] === 'A',
      x = w / 2 + (i - (arrows.length - 1) / 2) * cell,
      y = 16.3;
    g.beginPath();
    g.arc(x, y, 3.3, 0, Math.PI * 2);
    g.fillStyle = '#161a1e';
    g.fill();
    if (on) {
      g.beginPath();
      g.arc(x, y, 4, 0, Math.PI * 2);
      g.fillStyle = '#2EE08F55';
      g.fill();
    }
    arrow(g, mv, x, y, 5.4);
    g.fillStyle = on ? '#2EE08F' : '#1F4A38';
    g.fill();
    if (m[4] === mv) ring(g, x, y, 4.3);
  });
  if (m[4] && !arrows.includes(m[4])) ring(g, w / 2 + (lit < 0 ? 0 : lit - 1) * cell, 8.3, 3.9); // the route's movement runs on the balls
  return out();
}

/** Parts of a countdown key `cd-<g|r>-<seconds>` (g: green now, r: red now), or null. */
export function parseCountdownKey(key: string): { go: boolean; s: number } | null {
  const m = /^cd-([gr])-([1-9]\d{0,2})$/.exec(key);
  return m ? { go: m[1] === 'g', s: Number(m[2]) } : null;
}
export const countdownKey = (go: boolean, s: number) => `cd-${go ? 'g' : 'r'}-${s}`;
/** Countdown badge over a ride head, like the countdown displays on Taipei signals: a dark pill, digits in the light's colour. */
export function drawCountdown(key: string): ImageData | null {
  const k = parseCountdownKey(key);
  if (!k) return null;
  const digits = String(k.s),
    wide = digits.length >= 3,
    w = wide ? 36 : 28,
    h = 20,
    { g, out } = canvas(w, h),
    col = k.go ? LIGHT.g! : LIGHT.r!;
  g.beginPath();
  g.roundRect(0.75, 0.75, w - 1.5, h - 1.5, 5);
  g.fillStyle = '#fff';
  g.fill();
  g.lineWidth = 1;
  g.strokeStyle = 'rgba(0,0,0,0.28)';
  g.stroke();
  g.beginPath();
  g.roundRect(2.25, 2.25, w - 4.5, h - 4.5, 3.8);
  g.fillStyle = BODY;
  g.fill();
  g.font = '700 14px system-ui, -apple-system, "Helvetica Neue", sans-serif';
  g.textBaseline = 'middle';
  g.fillStyle = col;
  g.textAlign = 'center';
  g.fillText(digits, w / 2, h / 2 + 0.5);
  return out();
}

/** Either head style, or a countdown badge, from its key (null: not one of these keys). */
export const drawHeadImage = (key: string): ImageData | null =>
  key.startsWith('dc-')
    ? drawChevronHead(key)
    : key.startsWith('dh-')
      ? drawRealHead(key)
      : key.startsWith('cd-')
        ? drawCountdown(key)
        : null;
