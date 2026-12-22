// features/plan/screen: when the map is framed on an option, and that each fit asks for the sheet's detent (e2e/plan-trip.mjs
// checks the detent itself, while the sheet moves).
import { describe, expect, it } from 'vitest';
import { PlanScreen, type PlanScreenDeps } from '../src/features/plan/screen';
import type { PlanView } from '../src/features/plan/controller';
import type { Detent, PlanFrame } from '../src/core/navigation';
import { store } from '../src/core/store';

const FROM = { lat: 25.08, lon: 121.55, name: 'A', you: false };
const TO = { lat: 25.02, lon: 121.52, name: 'B', you: false };
const FRAME = { kind: 'plan', origin: null, destination: null, departAt: null, selectedKey: null, detent: 'half' } as unknown as PlanFrame;

function setup() {
  const view = store({ status: 'idle', trip: {}, plan: null, from: null, to: null, rows: [], itineraries: [] } as unknown as PlanView);
  const frames: { points: number; detent: Detent }[] = [];
  let detent: Detent = 'peek';
  const screen = new PlanScreen({
    controller: { view, start: async () => {} },
    view: { render: () => {}, hidden: true },
    trip: { active: false },
    tripView: { hidden: true },
    lang: () => 'en',
    index: () => ({ sequences: {}, locations: {} }),
    shapes: async () => null,
    writeLegs: () => {},
    showSheet: (d: Detent) => (detent = d),
    frame: (points: readonly unknown[], d: Detent) => frames.push({ points: points.length, detent: d }),
    updateFrame: () => {},
    detent: () => detent,
    back: () => {},
  } as unknown as PlanScreenDeps);
  const show = (selectedKey: string) =>
    view.set({ ...view.get(), status: 'live', plan: {}, from: FROM, to: TO, selectedKey } as unknown as PlanView);
  return { screen, frames, show, sheet: (d: Detent) => (detent = d) };
}

describe('PlanScreen framing', () => {
  it('frames each option shown once, at the detent the page gives at that moment', () => {
    const t = setup();
    t.screen.apply(FRAME);
    t.show('w|tpe:R1:0:1-9|w');
    // The live pass picks another option.
    t.show('w|tpe:R2:0:1-9|metro:R:0:0:2-8|w');
    expect(t.frames.map(f => f.detent)).toEqual(['half', 'half']);
    // The same rides boarded elsewhere: a redraw, not another option.
    t.show('w|tpe:R2:0:2-9|metro:R:0:0:2-8|w');
    expect(t.frames).toHaveLength(2);
    t.sheet('peek');
    t.show('w|tpe:R1:0:1-9|w');
    expect(t.frames.at(-1)!.detent).toBe('peek');
  });
});
