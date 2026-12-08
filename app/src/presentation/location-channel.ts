// The location channel's send gate (step 3.1b), moved out of the native map host (renderer-host/renderer-map-host.ts) as it was.
import type { LocationPresentation } from '../renderer-api';

/**
 * A native backend draws the device dot and heading cone from its own location subscription (contract §5): the page's coordinate and
 * heading only seed it. So a device location is sent when its kind changes (shown, hidden, source, heading cone), not on every fix or
 * compass reading (25–50 updates a second on an iPhone). A journey estimate is the page's own: every change goes.
 */
export function locationNeedsSend(prev: LocationPresentation | null | undefined, loc: LocationPresentation): boolean {
  const sameDevice =
    !!prev &&
    loc.source === 'device' &&
    prev.source === 'device' &&
    prev.visibility === loc.visibility &&
    (prev.showHeading ?? false) === (loc.showHeading ?? false);
  return !sameDevice;
}
