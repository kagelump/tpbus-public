import { describe, expect, it } from 'vitest';
import { utf8Bytes } from '../src/renderers/bridge-trace';
import { BridgeMeter, isCatalogSide } from '../src/renderers/bridge-meter';
import type { NativeRendererBridge } from '../src/renderers/native-renderer-client';
import type { StopPresentation } from '../src/renderer-api';

describe('utf8Bytes', () => {
  it('counts the bytes of the UTF-8 encoding, CJK and astral characters included', () => {
    for (const s of ['', 'abc', '中山北路三段', 'Zhongshan Rd. 中山 🚌', 'é', '\ud800 lone surrogate'])
      expect(utf8Bytes(s), s).toBe(Buffer.byteLength(s, 'utf8'));
  });
});

const side = (id: string, extra: Partial<StopPresentation> = {}): StopPresentation => ({
  placeId: `p-${id}`,
  locationId: id,
  coordinate: [121.5, 25.03],
  label: '市府站',
  role: 'context',
  ...extra,
});

describe('BridgeMeter', () => {
  function harness() {
    const posted: string[] = [];
    const inner = { postDirect: (json: string) => posted.push(json) } as unknown as NativeRendererBridge;
    let t = 0;
    const meter = new BridgeMeter(() => (t += 5));
    return { meter, bridge: meter.wrap(inner), posted };
  }
  const update = (revision: number, replace: Record<string, unknown>) =>
    JSON.stringify({ protocolVersion: 1, kind: 'update', generation: 1, transaction: { generation: 1, revision, replace } });

  it('counts exact bytes and commits by channel, unchanged channels and neutral catalog sides, and passes messages on', async () => {
    const { meter, bridge, posted } = harness();
    const ctx = (stops: StopPresentation[]) => ({ stops, routes: [], highlights: [], callouts: [] });
    const first = update(1, { context: ctx([side('a'), side('b', { role: 'focused', selected: true, colorIndex: 0 })]) });
    const m1 = await meter.measure(
      'open',
      () => bridge.postDirect(first),
      () => ({ walks: 3 }),
    );
    expect(posted).toEqual([first]);
    expect(m1).toMatchObject({
      label: 'open',
      messages: 1,
      updates: 1,
      contextCommits: 1,
      bytes: Buffer.byteLength(first),
      catalogSides: 1,
    });
    expect(m1.catalogBytes).toBe(Buffer.byteLength(JSON.stringify(side('a'))) + 1);
    expect(m1.channels['context.stops']).toMatchObject({ commits: 1, items: 2, unchanged: 0 });
    expect(m1.unchangedEmissions).toBe(0); // the renderer held nothing yet
    expect(m1.jsMs).toBe(5);
    expect(m1.counters).toEqual({ walks: 0 });

    // The same stops again with one new highlight: stops, routes and callouts are unchanged emissions.
    const second = update(2, {
      context: { ...ctx([side('a'), side('b', { role: 'focused', selected: true, colorIndex: 0 })]), highlights: [{ id: 'h' }] },
    });
    const m2 = await meter.measure('lanes', () => bridge.postDirect(second));
    expect(m2.unchangedEmissions).toBe(3);
    expect(Object.entries(m2.channels).map(([k, c]) => [k, c.unchanged])).toEqual([
      ['context.stops', 1],
      ['context.routes', 1],
      ['context.highlights', 0],
      ['context.callouts', 1],
    ]);

    // A camera command is a message but no transaction; nothing counts outside a window.
    bridge.postDirect(JSON.stringify({ kind: 'requestCamera', command: {} }));
    const m3 = await meter.measure('camera', () => bridge.postDirect(JSON.stringify({ kind: 'requestCamera', command: {} })));
    expect([m3.messages, m3.updates, m3.cameraMessages]).toEqual([1, 0, 1]);
    expect(meter.log.map(m => m.label)).toEqual(['open', 'lanes', 'camera']);
  });

  it('splits the fleet into tracks and paths, and does not call a repeated path delivery unchanged', async () => {
    const { meter, bridge } = harness();
    const fleet = { tracks: [{ id: 't1' }], paths: [{ ref: { generation: 1, id: 'p' } }] };
    await meter.measure('on', () => bridge.postDirect(update(1, { fleet })));
    const again = await meter.measure('again', () => bridge.postDirect(update(2, { fleet })));
    expect(again.channels['fleet.paths']).toMatchObject({ commits: 1, unchanged: 0 });
    expect(again.channels['fleet.tracks']).toMatchObject({ commits: 1, unchanged: 1 });
  });

  it('takes a side with any open-state look out of the catalog', () => {
    expect(isCatalogSide(side('a'))).toBe(true);
    for (const extra of [{ role: 'relevant' as const }, { colorIndex: 2 }, { selected: true }, { glow: true }])
      expect(isCatalogSide(side('a', extra)), JSON.stringify(extra)).toBe(false);
    expect(isCatalogSide(side('a', { routeOccurrence: { routeId: 'r', direction: 0, occurrence: 1 } }))).toBe(false);
  });
});
