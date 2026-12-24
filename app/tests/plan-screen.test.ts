// features/plan/screen: when the map is framed on an option, and that each fit asks for the sheet's detent (e2e/plan-trip.mjs
// checks the detent itself, while the sheet moves).
import { describe, expect, it } from 'vitest';
import { PlanScreen, type PlanScreenDeps } from '../src/features/plan/screen';
import type { PlanView } from '../src/features/plan/controller';
import type { Detent, PlanFrame } from '../src/core/navigation';
import type { SemanticHighlight } from '../src/renderer-api';
import { store } from '../src/core/store';

const FROM = { lat: 25.08, lon: 121.55, name: 'A', you: false };
const TO = { lat: 25.02, lon: 121.52, name: 'B', you: false };
const FRAME = { kind: 'plan', origin: null, destination: null, departAt: null, selectedKey: null, detent: 'half' } as unknown as PlanFrame;

function setup() {
  const view = store({ status: 'idle', trip: {}, plan: null, from: null, to: null, rows: [], itineraries: [] } as unknown as PlanView);
  const frames: { points: number; detent: Detent }[] = [];
  let detent: Detent = 'peek';
  let legs: readonly SemanticHighlight[] = [];
  const screen = new PlanScreen({
    controller: { view, start: async () => {}, release: () => {} },
    view: { render: () => {}, reset: () => {}, hidden: true },
    trip: { active: false },
    tripView: { hidden: true },
    lang: () => 'en',
    index: () => ({ sequences: {}, locations: {} }),
    shapes: async () => null,
    writeLegs: (l: readonly SemanticHighlight[]) => (legs = l),
    showSheet: (d: Detent) => (detent = d),
    frame: (points: readonly unknown[], d: Detent) => frames.push({ points: points.length, detent: d }),
    updateFrame: () => {},
    detent: () => detent,
    back: () => {},
  } as unknown as PlanScreenDeps);
  const show = (selectedKey: string) =>
    view.set({ ...view.get(), status: 'live', plan: {}, from: FROM, to: TO, selectedKey } as unknown as PlanView);
  return {
    screen,
    view,
    drawn: () => legs.map(h => h.id),
    marks: () => legs.filter(h => h.kind === 'planStop'),
    frames,
    show,
    sheet: (d: Detent) => (detent = d),
  };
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

describe("PlanScreen's marks on the map", () => {
  const ride = (from: number, to: number) => {
    const at = (lon: number) => ({ kind: 'stop', lat: 25.05, lon });
    const path = [
      [from, 25.05],
      [to, 25.05],
    ];
    return { legs: [{ kind: 'rail', colour: '#e3002c', from: at(from), to: at(to), path }] };
  };
  it('marks both ends before there is a plan, then the stops of the option shown only, and nothing once closed', () => {
    const t = setup();
    t.screen.apply(FRAME);
    t.view.set({ ...t.view.get(), status: 'planning', from: FROM, to: TO } as unknown as PlanView);
    expect(t.drawn()).toEqual(['plan-start', 'plan-destination']);
    const options = { rows: [{ key: 'a' }, { key: 'b' }], itineraries: [ride(121.5, 121.51), ride(121.6, 121.61)] };
    t.view.set({ ...t.view.get(), ...options, status: 'live', plan: {}, selectedKey: 'b' } as unknown as PlanView);
    expect(t.drawn()).toEqual(['plan-0-plan-0', 'plan-1-plan-0', 'stop-0', 'stop-1', 'plan-start', 'plan-destination']);
    expect(t.marks().map(h => h.points[0]![0])).toEqual([121.6, 121.61]);
    t.screen.release();
    expect(t.drawn()).toEqual([]);
  });
});

describe('a started trip while another screen shows', () => {
  const PLAN = (to: string) => ({ from: { kind: 'you' }, to: { kind: 'place', name: to, lat: 25, lon: 121.5 }, departAt: null });
  function running() {
    const planned = (to: string) =>
      ({
        status: 'live',
        trip: PLAN(to),
        plan: {},
        from: { ...FROM, you: true },
        to: { ...TO, name: to },
        rows: [],
        itineraries: [],
      }) as unknown;
    const view = store(planned('A') as PlanView);
    const trip = store<object | null>(null);
    const log: string[] = [];
    let frame = { ...FRAME } as PlanFrame;
    const tripView = {
      hidden: true,
      focused: false,
      open: () => {},
      again: () => {},
      render: () => {},
      away: (v: unknown) => void log.push(v ? 'pill' : 'no pill'),
    };
    const screen = new PlanScreen({
      controller: {
        view,
        start: async (t: PlanView['trip']) => void log.push(`plan ${(t.to as { name: string } | null)?.name}`),
        select: () => {},
        renamed: (v: PlanView) => v,
        selected: () => ({ row: { key: 'k' }, itinerary: { legs: [] } }),
        release: () => view.set({ status: 'idle', trip: {}, plan: null, rows: [], itineraries: [] } as unknown as PlanView),
      },
      view: { render: () => {}, reset: () => {}, hidden: true },
      trip: {
        view: trip,
        get active() {
          return trip.get() !== null;
        },
        trip: null,
        start: (to: { name: string }) => (log.push(`start ${to.name}`), trip.set({})),
        end: () => (log.push('end'), trip.set(null)),
      },
      tripView,
      lang: () => 'en',
      index: () => ({ sequences: {}, locations: {} }),
      shapes: async () => null,
      writeLegs: () => {},
      showSheet: () => {},
      frame: () => {},
      updateFrame: (fn: (f: PlanFrame) => PlanFrame) => (frame = fn(frame)),
      detent: () => 'half',
      back: () => void log.push('back'),
      openTrip: (f: PlanFrame) => void log.push(`open ${f.trip}`),
      dropTrip: () => {},
      openPlan: (f: PlanFrame) => (log.push('over'), screen.apply((frame = f))),
    } as unknown as PlanScreenDeps);
    const take = () => log.splice(0);
    return { screen, view, trip, tripView, take, frame: () => frame, planned: (to: string) => view.set(planned(to) as PlanView) };
  }

  it('goes on, its pill the way back; only its own frame shows it again', () => {
    const t = running();
    t.screen.apply(FRAME);
    t.planned('A');
    t.screen.startTrip();
    const mine = t.frame();
    t.take();
    t.screen.release();
    expect(t.take()).toEqual(['pill']);
    expect(t.screen.showsTrip).toBe(false);
    t.tripView.open();
    expect(t.take()).toEqual([`open ${mine.trip}`]);
    t.screen.apply(mine);
    expect(t.screen.showsTrip).toBe(true);
    // Another trip is started: the old one's frame, still in the history, shows its plan and not the new trip.
    t.screen.release();
    t.screen.apply(FRAME);
    t.planned('B');
    t.screen.startTrip();
    expect(t.frame().trip).not.toBe(mine.trip);
    t.screen.release();
    t.screen.apply(mine);
    expect(t.screen.showsTrip).toBe(false);
  });
  it('that ends by itself while another plan shows leaves that plan alone; on its own screen it goes back', () => {
    const t = running();
    t.screen.apply(FRAME);
    t.planned('A');
    t.screen.startTrip();
    t.screen.release();
    t.screen.apply(FRAME);
    t.trip.set(null);
    t.take();
    t.screen.tripEnded();
    expect(t.take()).toEqual([]);
    t.planned('A');
    t.screen.startTrip();
    t.take();
    t.screen.tripEnded();
    expect(t.take()).toContain('back');
  });
  it('plans again to its own place, not to the last one looked at', () => {
    const t = running();
    t.screen.apply(FRAME);
    t.planned('A');
    t.screen.startTrip();
    const mine = t.frame();
    t.screen.release();
    t.screen.apply(FRAME);
    t.planned('B');
    t.screen.release();
    t.screen.apply(mine);
    t.trip.set({ now: { kind: 'missed' } });
    t.take();
    t.tripView.again();
    expect(t.take()).toEqual(['end', 'plan A']);
    expect(t.frame().trip).toBeUndefined();
  });
  it('goes on under the new plan while its last bus may still come, until another trip is started', () => {
    const t = running();
    t.screen.apply(FRAME);
    t.planned('A');
    t.screen.startTrip();
    const mine = t.frame();
    t.trip.set({ now: { kind: 'wait' } });
    t.take();
    t.tripView.again();
    expect(t.take()).toEqual(['over', 'pill', 'plan A']);
    expect([t.screen.showsTrip, t.trip.get() !== null, t.frame().trip]).toEqual([false, true, undefined]);
    t.screen.apply(mine); // Back
    expect(t.screen.showsTrip).toBe(true);
    t.tripView.again();
    t.planned('A');
    t.take();
    t.screen.startTrip();
    expect(t.take()).toEqual(['start A']);
    expect(t.frame().trip).not.toBe(mine.trip);
  });
});
