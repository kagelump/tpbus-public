// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { PlanPicker, type PlanPickerDeps } from '../src/features/plan/picker';
import type { PlaceRow, PlaceState } from '../src/features/search/places';

const ROW: PlaceRow = {
  key: 'a',
  kind: 'address',
  name: '信義路五段7號',
  sub: '臺北市信義區',
  lat: 25.03,
  lon: 121.56,
  approx: true,
  pending: true,
  inArea: true,
  distM: null,
  credit: '',
};

/** The picker with `q` typed, on place data in `state`; `load.end` ends the load it waits for. */
function open(places: { state: PlaceState | 'idle'; rows?: PlaceRow[] }) {
  const load = { end: () => {} };
  const retry = vi.fn(() => void (places.state = 'loading'));
  const el = document.createElement('div');
  document.body.replaceChildren(el);
  const picker = new PlanPicker(el, {
    lang: () => 'en',
    stops: () => [],
    places: {
      get state() {
        return places.state;
      },
      ensure: () => new Promise<void>(r => (load.end = r)),
      rows: () => places.rows ?? [],
      refine: async () => false,
      retry,
      district: () => '',
    },
    storage: null,
    pick: vi.fn(),
    mapMode: vi.fn(),
    cancel: vi.fn(),
    center: () => ({ lat: 25, lon: 121.5 }),
    nameAt: () => ({ name: '', sub: '' }),
  } satisfies PlanPickerDeps);
  picker.show('to', true);
  const input = el.querySelector<HTMLInputElement>('.pk-input')!;
  input.value = '信義路五段7號';
  picker.render();
  return { el, input, places, load, retry, text: () => el.querySelector('.pk-list')!.textContent };
}

describe('places in the planner picker', () => {
  it('says places could not be loaded, not "nothing found", and tries again', async () => {
    const p = open({ state: 'failed' });
    expect(p.text()).toBe('Can’t load places and addresses Try again');
    p.el.querySelector<HTMLElement>('.place-retry')!.click();
    expect(p.retry).toHaveBeenCalledTimes(1);
    expect(p.text()).toBe('Loading places…');
    expect(document.activeElement).toBe(p.input);
    p.places.state = 'ready';
    p.places.rows = [{ ...ROW, pending: false }];
    p.load.end();
    await vi.waitFor(() => expect(p.text()).toContain('信義路五段7號'));
  });

  it('says an address waits for its house numbers, not that it is outside the planning area', () => {
    const loading = open({ state: 'ready', rows: [ROW] });
    expect(loading.text()).toContain('Loading house numbers…');
    expect(loading.text()).not.toContain('Outside planning area');
    const failed = open({ state: 'ready', rows: [{ ...ROW, numbers: 'failed' }] });
    expect(failed.text()).toContain('Can’t load house numbers Try again');
    expect(failed.text()).not.toContain('Outside planning area');
    const hidden = open({ state: 'ready', rows: [{ ...ROW, pending: false, numbers: 'loading' }] });
    expect(hidden.text()).toContain('Loading house numbers…'); // a nearer address may still come
    const outside = open({ state: 'ready', rows: [{ ...ROW, pending: false, inArea: false }] });
    expect(outside.text()).toContain('Outside planning area');
  });
});
