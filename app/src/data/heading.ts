// Phone compass heading (the cone on the "you" dot). iOS only releases motion/orientation after a permission request that must come from a
// user gesture, so `armHeadingOnGesture` waits for the first tap; Android and desktop browsers need no prompt. Heading never leaves the device.
import { compassHeading, angleDelta, normDeg, type OrientationLike } from '../core/heading';
import { hasNativeLocationService, watchNativeHeading } from './location';

type OrientationEventCtor = { requestPermission?: () => Promise<'granted' | 'denied'> };
const ctor = (): OrientationEventCtor | null =>
  typeof DeviceOrientationEvent === 'undefined' ? null : (DeviceOrientationEvent as unknown as OrientationEventCtor);
export const headingSupported = (): boolean => typeof window !== 'undefined' && 'DeviceOrientationEvent' in window;

/** Subscribe to heading changes of at least `minDelta` degrees (so a shaky sensor does not repaint 60 times a second). Returns an unsubscribe function. */
function listen(onHeading: (deg: number) => void, minDelta = 2): () => void {
  let last: number | null = null;
  const handle = (e: Event) => {
    const h = compassHeading(e as unknown as OrientationLike);
    if (h === null || (last !== null && Math.abs(angleDelta(last, h)) < minDelta)) return;
    last = normDeg(h);
    onHeading(last);
  };
  // Android Chrome: the absolute event carries north; the plain event is relative to wherever the phone started. iOS only has the plain one, with webkitCompassHeading.
  const abs = 'ondeviceorientationabsolute' in window;
  addEventListener(abs ? 'deviceorientationabsolute' : 'deviceorientation', handle as EventListener, true);
  return () => removeEventListener(abs ? 'deviceorientationabsolute' : 'deviceorientation', handle as EventListener, true);
}

/** Start listening now when no permission is needed, otherwise on the first tap. `onHeading` gets degrees clockwise from north. */
export function armHeadingOnGesture(onHeading: (deg: number) => void): void {
  if (hasNativeLocationService()) {
    let last: number | null = null;
    watchNativeHeading(deg => {
      if (last !== null && Math.abs(angleDelta(last, deg)) < 2) return;
      last = normDeg(deg);
      onHeading(last);
    });
    return;
  }
  if (!headingSupported()) return;
  const c = ctor();
  if (!c?.requestPermission) {
    listen(onHeading);
    return;
  }
  const ask = () => {
    document.removeEventListener('pointerup', ask, true);
    c.requestPermission!().then(
      r => {
        if (r === 'granted') listen(onHeading);
      },
      () => {
        /* denied or unavailable: no cone */
      },
    );
  };
  document.addEventListener('pointerup', ask, true);
}
