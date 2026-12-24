// @vitest-environment happy-dom
// A tapped light's card before its renderers are in (ui/signal-card, a chunk of its own): it opens once they arrive, unless the rider
// has moved on. Each test starts with a fresh module, so the chunk is not loaded yet.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PickedLight } from '../src/backends/gl-js/signal-layer';

const light = (id: string, name: string): PickedLight => ({
  id,
  kind: 'a',
  ax: 0,
  heading: 180,
  lon: 121.5,
  lat: 25,
  name,
  details: [{ state: 'green', tier: 'high', axis: 0, nextChangeS: 3, source: 'official' }] as unknown as PickedLight['details'],
});

async function card() {
  vi.resetModules();
  const { MapCard, loadSignalCard } = await import('../src/ui/map-card');
  const el = document.createElement('div');
  el.hidden = true;
  document.body.append(el);
  // Settles once the chunk is in and every waiting tap has run.
  return { el, mc: new MapCard(el), loaded: () => loadSignalCard().then(() => new Promise(r => setTimeout(r))) };
}

describe('a light tapped before the signal card has loaded', () => {
  beforeEach(() => document.body.replaceChildren());

  it('opens when it arrives, for the last light tapped', async () => {
    const { el, mc, loaded } = await card();
    mc.showSignal(light('a', 'First'), 'en');
    mc.showSignal(light('b', 'Second'), 'en');
    expect(mc.isOpen()).toBe(false);
    await loaded();
    expect(mc.kind).toBe('signal');
    expect(el.textContent).toContain('Second');
    mc.close();
  });

  it('does not replace a card opened meanwhile, nor open after a close', async () => {
    const a = await card();
    const closed = (a.mc.onClose = vi.fn());
    a.mc.showSignal(light('a', 'First'), 'en');
    a.mc.showChooser([{ lid: 'l', pid: 'p', name: 'Stop' }], 'en');
    await a.loaded();
    expect(a.mc.kind).toBe('chooser');
    expect(closed).toHaveBeenCalledOnce(); // the light is let go of
    const b = await card();
    b.mc.showSignal(light('a', 'First'), 'en');
    const dropped = (b.mc.onClose = vi.fn());
    b.mc.close();
    expect(dropped).toHaveBeenCalledOnce();
    await b.loaded();
    expect(b.mc.isOpen()).toBe(false);
  });
});
