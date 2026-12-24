// A route of four stops in the route list with the journey's bell (features/journey/reminder-ui), for the bell's reply tests.
import { expect, vi } from 'vitest';
import type { JourneyState } from '../../src/core/journey-controller';
import { idleJourney } from '../../src/core/journey-controller';
import { buildRouteDetail } from '../../src/core/route-detail';
import { store } from '../../src/core/store';
import type { StaticIndex, StopLocation } from '../../src/core/types';
import { RideReminderUi, type JourneyHost } from '../../src/features/journey/reminder-ui';
import type { JourneyRuntime } from '../../src/services/journey';

const loc = (id: string, lat: number): StopLocation => ({ id, name: id, address: '', lat, lon: 121.5, bearing: 'N' });
const LOCS = [loc('tpe:L1', 25.0), loc('tpe:L2', 25.01), loc('tpe:L3', 25.02), loc('tpe:L4', 25.03)];
function index(withLocation = true, names?: readonly string[]): StaticIndex {
  const sequence = LOCS.map((l, seq) => ({
    routeId: 'tpe:R1',
    stopId: `tpe:S${seq}`,
    direction: 0,
    seq,
    locationId: !withLocation && seq === 3 ? null : l.id,
    name: names?.[seq] ?? `Stop ${seq}`,
  }));
  return {
    builtAt: 1,
    locations: Object.fromEntries(LOCS.map(l => [l.id, l])),
    routes: { 'tpe:R1': { id: 'tpe:R1', name: '1', departure: 'A', destination: 'B' } },
    sequences: { 'tpe:R1:0': sequence },
    visitsByLocation: {},
  } as unknown as StaticIndex;
}

export function mount(
  state: Partial<JourneyState>,
  withLocation = true,
  selected = 2,
  host: Partial<JourneyHost> = {},
  names?: readonly string[],
) {
  const detail = buildRouteDetail(index(withLocation, names), 'tpe:R1', 'en')!;
  document.body.innerHTML = `<div id="bar"></div><section id="scope"><div class="rd-panel" data-route-id="tpe:R1" data-direction="0"><div class="rd-stops"><ol class="rd-stop-list">${detail.directions[0].stops
    .map(
      s =>
        `<li class="rd-li" data-occurrence="${s.occurrence}"><button class="rd-stop" data-occurrence="${s.occurrence}"><span class="sr-only">${s.name}</span><span class="rd-name">${s.name}</span></button>${
          s.occurrence === selected
            ? '<div class="rd-expand"><div class="rd-expand-actions"><button class="rd-open">Open</button></div></div>'
            : ''
        }</li>`,
    )
    .join('')}</ol></div></div></section><div id="after-list"></div>`;
  const journeyState = store<JourneyState>({ ...idleJourney(0), view: { routeId: 'tpe:R1', direction: 0, lang: 'en' }, ...state });
  const runtime = {
    state: journeyState,
    session: { ready: true, expireUndo() {}, undo: undefined, holdPlate() {}, alertPlan: { steps: 'once' } },
    view: () => journeyState.set({ ...journeyState.get() }),
    prefetch: () => Promise.resolve(),
    destination: () => undefined,
    language: () => {},
  } as unknown as JourneyRuntime;
  const ui = new RideReminderUi(runtime, { bar: document.getElementById('bar')!, language: () => 'en', layout: () => {}, ...host });
  const scope = document.getElementById('scope')!;
  ui.route({ scope, detail, direction: 0, selected, expanded: true });
  return {
    ui,
    runtime,
    journeyState,
    scope,
    row: (occurrence: number) => scope.querySelector<HTMLElement>(`.rd-li[data-occurrence="${occurrence}"]`)!,
  };
}
/** The reply module is loaded once a bell shows; the list repaints when it is in. */
export const settle = (selector: string) => vi.waitFor(() => expect(document.querySelector(selector)).not.toBeNull());
