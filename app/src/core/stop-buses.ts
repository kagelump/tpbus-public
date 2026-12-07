// Which buses matter to an open stop, for the stop view that draws every bus on screen (owner, 2026-12-01). Pure.
import type { Id } from './types';
import type { VehicleKey } from './prediction/types';

/** How much less a bus that does not matter to the open stop is drawn: its opacity is multiplied by this, and it has no route label. */
export const MUTED_BUS_ALPHA = 0.4;
/** The pale map tone a muted bus drawn in solid faces is blended toward (faces at a lower opacity would show the far side through). */
export const MUTED_BUS_BG = '#e9efe8';

/** `hex` drawn at `alpha` over `bg`, as one opaque colour (#rrggbb in and out; anything else is returned as is). */
export function mutedHex(hex: string, alpha = MUTED_BUS_ALPHA, bg = MUTED_BUS_BG): string {
  const ok = /^#[0-9a-f]{6}$/i;
  if (!ok.test(hex) || !ok.test(bg)) return hex;
  const a = parseInt(hex.slice(1), 16),
    b = parseInt(bg.slice(1), 16),
    ch = (sh: number) => Math.round(((a >> sh) & 255) * alpha + ((b >> sh) & 255) * (1 - alpha));
  return '#' + ((ch(16) << 16) | (ch(8) << 8) | ch(0)).toString(16).padStart(6, '0');
}

/**
 * Whether a bus heads for the open stop: its selected side, or any of its sides while none is selected. `sides` is the bus view's
 * `approachingSides` (the side each approaching bus is heading for), null when no stop is open, and then so is the answer.
 */
export function headsForStop(
  sides: ReadonlyMap<VehicleKey, Id | ''> | null,
  selectedLoc: string | null,
  vehicle: VehicleKey,
): boolean | null {
  if (!sides) return null;
  const side = sides.get(vehicle);
  return side !== undefined && (!selectedLoc || side === selectedLoc);
}
