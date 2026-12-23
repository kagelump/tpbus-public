// ui/outside-touch: a touch that may close what is open (the ⋯ menu, search beside its results). It closes at once, except at the screen's
// sides: there the touch may be Android's Back swipe, which the page sees start and then loses (pointercancel). Closing on its start would
// leave Back nothing to close, and it would leave the app. So a touch at a side counts when the finger lifts.

/** Android's Back swipe starts within this of a side: its widest setting, and some. */
const SIDE_PX = 48;

export function onOutsideTouch(doc: Document, close: (target: HTMLElement) => void): void {
  let held: HTMLElement | null = null;
  doc.addEventListener('pointerdown', e => {
    const target = e.target as HTMLElement;
    if (e.pointerType === 'touch' && Math.min(e.clientX, innerWidth - e.clientX) < SIDE_PX) held = target;
    else close(target);
  });
  for (const type of ['pointerup', 'pointercancel'] as const)
    doc.addEventListener(type, () => {
      if (held && type === 'pointerup') close(held);
      held = null;
    });
}
