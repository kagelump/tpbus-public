// Which stop a map tap means. Pure: the adapter hands in the dots near the tap (screen pixels).
export interface TapDot {
  lid: string;
  pid: string;
  x: number;
  y: number;
  r: number;
}
export type TapResult = { kind: 'stop'; lid: string; pid: string } | { kind: 'choose'; options: TapDot[] } | null;
export const EXACT_PAD = 4,
  NEAR_PX = 22,
  AMBIGUOUS_PX = 6;
/** `exact`: only a dot whose body (radius + 4 px) holds the tap counts. `near`: the nearest dot within 22 px. Dots of DIFFERENT places whose distances differ by < 6 px make the user choose (<= 4 options);
 *  sides of the same place open that place at the nearer side. */
export function pickStop(px: number, py: number, dots: TapDot[], mode: 'exact' | 'near'): TapResult {
  const d = dots
    .map(t => ({ t, d: Math.hypot(t.x - px, t.y - py) }))
    .filter(o => (mode === 'exact' ? o.d <= o.t.r + EXACT_PAD : o.d <= NEAR_PX))
    .sort((a, b) => a.d - b.d || a.t.lid.localeCompare(b.t.lid));
  if (!d.length) return null;
  const first = d[0]!,
    rivals = d.filter(o => o.t.pid !== first.t.pid && o.d - first.d < AMBIGUOUS_PX);
  if (rivals.length) {
    const seen = new Set<string>(),
      options: TapDot[] = [];
    for (const o of d)
      if (o.d - first.d < AMBIGUOUS_PX && !seen.has(o.t.pid)) {
        seen.add(o.t.pid);
        options.push(o.t);
        if (options.length === 4) break;
      }
    return { kind: 'choose', options };
  }
  return { kind: 'stop', lid: first.t.lid, pid: first.t.pid };
}
