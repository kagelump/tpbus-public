// @vitest-environment happy-dom
// Whether a full sheet marks the map as obscured (ui/controller.ts render → buses.setObscured). On iOS an obscured map is hidden
// outright, so only a sheet that really covers the map may mark it: the stop sheet at full does; a sheet in the route geometry (the
// route, plan, place search and trip sheets) always leaves a band of map above it, which must not turn black.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ROUTE_GEOMETRY_LISTS, SceneController, geometryCell, type SceneMapHost } from '../src/ui/controller';
import { CameraDirector } from '../src/presentation/camera-director';
import { resizeSheetKind, sheetGeometry } from '../src/shell/layout';
import type { Camera, SceneFrame } from '../src/core/scene';
import type { CameraOutcome } from '../src/renderer-api';

const STOP: Camera = { center: [121.5, 25.03], zoom: 18, pitch: 60, bearing: 0 };
const FREE: Camera = { center: [121.5, 25.03], zoom: 15, pitch: 0, bearing: 0 };
const M = { vp: { w: 390, h: 844 }, safeTop: 47, searchBarBottom: 112, journeyBottom: 0, tabsPaddingBottom: 34 };

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  vi.stubGlobal('requestAnimationFrame', () => 0);
  vi.stubGlobal('cancelAnimationFrame', () => {});
});
afterEach(() => vi.unstubAllGlobals());

function setup(kind: 'stop' | 'route') {
  let live: Camera = { ...FREE };
  const obscured: boolean[] = [];
  const host: SceneMapHost = {
    apply: (f: SceneFrame) => void (live = f.camera),
    camera: () => live,
    setRouteMode() {},
    setMarchPaused() {},
    animateCamera: (f: SceneFrame, _ms: number, onEnd: (o: CameraOutcome) => void) => {
      live = f.camera;
      onEnd('completed');
    },
    stopCamera() {},
    buses: { setObscured: on => void obscured.push(on) },
  };
  const ctl = new SceneController(host, geometryCell(sheetGeometry(kind, M)), new CameraDirector({ port: () => null }));
  ctl.enterStop(STOP, FREE, 0);
  return { ctl, obscured };
}

describe('a full sheet obscures the map only when it covers it', () => {
  it('the stop sheet at full hides the map (the power saving)', () => {
    const { ctl, obscured } = setup('stop');
    ctl.setP(-1);
    ctl.render();
    expect(obscured.at(-1)).toBe(true);
    ctl.setP(0);
    ctl.render();
    expect(obscured.at(-1)).toBe(false);
  });

  it('the plan, place search and trip sheets at full (route geometry, no route band) leave the map shown', () => {
    const { ctl, obscured } = setup('route');
    ctl.setP(-1);
    ctl.render();
    expect(obscured.length).toBeGreaterThan(0);
    expect(obscured.every(on => !on)).toBe(true);
  });

  it('the route geometry says its full sheet leaves map; the stop geometry does not', () => {
    expect(sheetGeometry('route', M).fullLeavesMap).toBe(true);
    expect(sheetGeometry('stop', M).fullLeavesMap).toBeUndefined();
  });

  it('a resize or rotation keeps the route geometry for the route and the planner', () => {
    expect(resizeSheetKind('plan')).toBe('route');
    expect(resizeSheetKind('route')).toBe('route');
    expect(resizeSheetKind('stop')).toBe('stop');
    expect(resizeSheetKind('map')).toBe('stop');
  });

  it("the sheet's list gesture finds the shown planner list, not only the route's stops", () => {
    document.body.innerHTML = `<div id="sheet"><div id="route-sheet" hidden><ol class="rd-stops"></ol></div>
<div id="plan-sheet"><div class="pl-scroll"></div></div><div id="plan-picker" hidden></div><div id="trip-sheet" hidden><div class="tp-panel"></div></div></div>`;
    const find = () => document.querySelector(ROUTE_GEOMETRY_LISTS);
    expect(find()?.className).toBe('pl-scroll');
    document.getElementById('plan-sheet')!.hidden = true;
    document.getElementById('plan-picker')!.hidden = false;
    expect(find()?.id).toBe('plan-picker');
    document.getElementById('plan-picker')!.hidden = true;
    document.getElementById('trip-sheet')!.hidden = false;
    expect(find()?.className).toBe('tp-panel');
    document.getElementById('trip-sheet')!.hidden = true;
    document.getElementById('route-sheet')!.hidden = false;
    expect(find()?.className).toBe('rd-stops');
  });
});
