// Shared wire fixtures: representative messages as NativeRendererClient puts them on the bridge, committed under
// tests/fixtures/renderer/wire/ and decoded by both native readers (Android RendererWireFixtureTest.kt, Swift WireFixtureTests.swift).
// A payload change one side does not understand then fails presubmit on that side; this test fails when the committed files no longer
// match the encoder. Regenerate after an intended wire change with `npx vitest run -u tests/renderer-wire-fixtures.test.ts`.
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_STYLE_CONFIG,
  RENDERER_PROTOCOL_VERSION,
  invalidSceneParts,
  type CameraCommand,
  type FleetState,
  type SceneSnapshot,
  type SceneTransaction,
  type SignalState,
  type TransitContext,
} from '../src/renderer-api';
import { NativeRendererClient, type NativeRendererBridge } from '../src/renderers/native-renderer-client';
import { BASE_EPOCH_MS, emptyScene, taipeiCamera } from './fixtures/renderer/scenes';

type Caps = { stopCatalog?: boolean; routeShapes?: boolean; compactMotion?: boolean };
interface WireFixtureMessage {
  name: string;
  /** `initialize` and `resume` are plugin calls with a payload; `post` is the direct channel (update, requestCamera, cancelCamera). */
  channel: 'initialize' | 'post' | 'resume';
  payload: unknown;
}

/** The iOS renderer reads road shapes and knot columns; Android (today) reads neither, so its lines and paths go with their points. */
const PLATFORMS: Record<'ios' | 'android', Caps> = {
  ios: { stopCatalog: true, routeShapes: true, compactMotion: true },
  android: {},
};

const shape = { key: 'tpe:R307:0', token: 'a1b2c3d4', fromVertex: 3, toVertex: 5 };

/** A stop open: the place's sides, its lanes, bay, island and crossing, and boarding-side pills (contextEpoch 2). */
const stopContext: TransitContext = {
  routes: [
    {
      id: 'route-307-0',
      routeId: 'tpe:R307',
      direction: 0,
      points: [
        [121.5171, 25.0478],
        [121.5178, 25.048],
        [121.5185, 25.0483],
      ],
      approximate: false,
      opacity: 0.6,
      shape,
    },
  ],
  stops: [
    {
      placeId: 'tpe:P100',
      locationId: 'tpe:L100',
      coordinate: [121.5171, 25.0478],
      label: '臺北車站',
      secondaryLabel: 'Taipei Main Station',
      role: 'focused',
      weight: 3,
      bearingDeg: 92,
      colorIndex: 0,
      selected: true,
    },
    {
      placeId: 'tpe:P100',
      locationId: 'tpe:L101',
      coordinate: [121.5174, 25.0476],
      label: '臺北車站',
      role: 'relevant',
      bearingDeg: 272,
      colorIndex: 1,
    },
    { placeId: 'ntpc:P9', locationId: 'ntpc:L9', coordinate: [121.519, 25.049], label: '捷運站', role: 'context', glow: true },
  ],
  highlights: [
    {
      id: 'board-L100',
      kind: 'boardingArea',
      points: [[121.5171, 25.0478]],
      polygon: [
        [121.517, 25.0477],
        [121.5172, 25.0477],
        [121.5172, 25.0479],
        [121.517, 25.0477],
      ],
      colorIndex: 0,
      selected: true,
    },
    {
      id: 'lane-L100',
      kind: 'lane',
      points: [
        [121.5165, 25.0478],
        [121.5171, 25.0478],
      ],
      colorIndex: 0,
      towardStart: true,
      widthMetres: 3.2,
    },
    {
      id: 'approach-L100',
      kind: 'approach',
      points: [
        [121.516, 25.0478],
        [121.5171, 25.0478],
      ],
      colorIndex: 0,
    },
    {
      id: 'bay-L100',
      kind: 'bay',
      points: [
        [121.5169, 25.0478],
        [121.5171, 25.0478],
      ],
    },
    {
      id: 'island-1',
      kind: 'island',
      points: [],
      polygon: [
        [121.5173, 25.0477],
        [121.5175, 25.0477],
        [121.5175, 25.0478],
        [121.5173, 25.0477],
      ],
      colorIndex: 1,
    },
    {
      id: 'crossing-1',
      kind: 'crossing',
      points: [
        [121.5172, 25.0476],
        [121.5172, 25.048],
      ],
    },
  ],
  callouts: [
    {
      id: 'side-L100',
      kind: 'boardingSide',
      anchor: [121.5171, 25.0478],
      text: '往 動物園',
      secondaryText: 'To Taipei Zoo',
      colorIndex: 0,
      emphasis: 'selected',
      priority: 10,
      leader: false,
      target: { kind: 'stop', placeId: 'tpe:P100', locationId: 'tpe:L100' },
    },
    {
      id: 'side-L101',
      kind: 'boardingSide',
      anchor: [121.5174, 25.0476],
      text: '往 北投',
      colorIndex: 1,
      emphasis: 'normal',
      priority: 9,
      leader: true,
      target: { kind: 'stop', placeId: 'tpe:P100', locationId: 'tpe:L101' },
    },
    { id: 'name', kind: 'selectedStop', anchor: [121.5172, 25.0479], text: '臺北車站', emphasis: 'muted', priority: 1, leader: false },
  ],
};

/** The other side selected: the same context with its emphasis moved (which an emphasis channel now carries). */
const sideSwitchContext: TransitContext = {
  ...stopContext,
  stops: stopContext.stops.map(s =>
    s.locationId === 'tpe:L100'
      ? { ...s, role: 'relevant', selected: false }
      : s.locationId === 'tpe:L101'
        ? { ...s, role: 'focused', selected: true }
        : s,
  ),
  callouts: stopContext.callouts!.map(c => ({
    ...c,
    emphasis: c.id === 'side-L101' ? 'selected' : c.id === 'side-L100' ? 'normal' : c.emphasis,
  })),
};

/**
 * A route open: its line, route-stop occurrences in their own part (context, selected, loop, terminal, ride destination) and next-bus line
 * (contextEpoch 3).
 */
const routeContext: TransitContext = {
  routes: [
    { ...stopContext.routes[0]!, id: 'route-307-0-main', opacity: 1 },
    {
      id: 'route-307-0-branch',
      routeId: 'tpe:R307',
      direction: 0,
      points: [
        [121.5185, 25.0483],
        [121.52, 25.049],
      ],
      approximate: true,
      branch: true,
    },
  ],
  stops: [],
  routeStops: [
    {
      placeId: 'tpe:P100',
      locationId: 'tpe:L100',
      coordinate: [121.5171, 25.0478],
      label: '臺北車站',
      role: 'focused',
      selected: true,
      routeOccurrence: { routeId: 'tpe:R307', direction: 0, occurrence: 0, isSelected: true, isTerminal: true },
    },
    {
      placeId: 'tpe:P101',
      locationId: 'tpe:L102',
      coordinate: [121.5185, 25.0483],
      label: '北門',
      role: 'relevant',
      routeOccurrence: { routeId: 'tpe:R307', direction: 0, occurrence: 1, isContext: true, isLoop: true },
    },
    {
      placeId: 'tpe:P102',
      locationId: 'tpe:L103',
      coordinate: [121.52, 25.049],
      label: '大稻埕',
      role: 'relevant',
      routeOccurrence: { routeId: 'tpe:R307', direction: 0, occurrence: 2, isTerminal: true, isRideDestination: true },
    },
  ],
  highlights: [
    {
      id: 'next-bus',
      kind: 'nextBus',
      points: [
        [121.5178, 25.048],
        [121.5171, 25.0478],
      ],
      selected: true,
    },
  ],
  callouts: [
    {
      id: 'rs-1',
      kind: 'routeStop',
      anchor: [121.5185, 25.0483],
      text: '北門',
      emphasis: 'normal',
      priority: 5,
      leader: false,
      target: { kind: 'routeStop', routeId: 'tpe:R307', direction: 0, occurrence: 1, locationId: 'tpe:L102' },
    },
    {
      id: 'term-2',
      kind: 'terminus',
      anchor: [121.52, 25.049],
      text: '大稻埕',
      emphasis: 'normal',
      priority: 6,
      leader: false,
      target: { kind: 'routeStop', routeId: 'tpe:R307', direction: 0, occurrence: 2, locationId: 'tpe:L103' },
    },
  ],
};

const fleet: FleetState = {
  paths: [
    {
      ref: { generation: 1, id: 'p-plain' },
      points: [
        [121.5171, 25.0478],
        [121.518, 25.0478],
      ],
      cumulativeMetres: [0, 90],
    },
    {
      ref: { generation: 1, id: 'p-shape' },
      points: [
        [121.5171, 25.0478],
        [121.5178, 25.048],
        [121.5185, 25.0483],
      ],
      cumulativeMetres: [0, 74, 148],
      shape: { key: shape.key, token: shape.token },
    },
  ],
  tracks: [
    {
      id: 'tpe:bus-307',
      label: '307',
      role: 'focused',
      colorHex: '#ad480f',
      chipText: '2 分 · 2 min',
      feedId: 'tpe',
      validUntilEpochMs: BASE_EPOCH_MS + 90_000,
      correction: 'continuous',
      approachToMetres: 74,
      lastReportEpochMs: BASE_EPOCH_MS - 5_000,
      pathRef: { generation: 1, id: 'p-shape' },
      knots: [
        { atEpochMs: BASE_EPOCH_MS, distanceMetres: 10, speedMetresPerSecond: 5 },
        { atEpochMs: BASE_EPOCH_MS + 4_000, distanceMetres: 30, speedMetresPerSecond: 5 },
        { atEpochMs: BASE_EPOCH_MS + 9_000, distanceMetres: 50, speedMetresPerSecond: 0, breakBefore: true },
      ],
      offsetMetres: [0.5, -1.5],
    },
    {
      id: 'ntpc:bus-920',
      label: '920',
      role: 'context',
      feedId: 'ntpc',
      passed: true,
      muted: true,
      validUntilEpochMs: BASE_EPOCH_MS + 60_000,
      correction: 'snap',
      pathRef: { generation: 1, id: 'p-plain' },
      knots: [{ atEpochMs: BASE_EPOCH_MS, distanceMetres: 20, speedMetresPerSecond: 0 }],
    },
    {
      id: 'tpe:bus-off',
      label: '262',
      role: 'relevant',
      validUntilEpochMs: BASE_EPOCH_MS + 60_000,
      correction: 'snap',
      pointPosition: { coordinate: [121.5175, 25.0481], headingDeg: 85 },
    },
  ],
};

const signals: SignalState = {
  heads: [
    {
      id: 'SHJRJ10:92',
      coordinate: [121.56541, 25.03288],
      bearingDeg: 92,
      phases: [
        { state: 'green', validUntilEpochMs: BASE_EPOCH_MS + 12_000 },
        { state: 'amber', validUntilEpochMs: BASE_EPOCH_MS + 15_000 },
        { state: 'red', validUntilEpochMs: BASE_EPOCH_MS + 60_000 },
      ],
      showCountdown: true,
      arrowLamps: [
        { move: 'L', windows: [{ on: false, validUntilEpochMs: BASE_EPOCH_MS + 15_000 }] },
        {
          move: 'S',
          windows: [
            { on: true, validUntilEpochMs: BASE_EPOCH_MS + 12_000 },
            { on: false, validUntilEpochMs: BASE_EPOCH_MS + 60_000 },
          ],
        },
      ],
      emphasisMove: 'S',
      placement: 'kerbPost',
    },
    {
      id: 'SKAXH10:3',
      coordinate: [121.58689, 25.04675],
      bearingDeg: 3,
      phases: [{ state: 'amber', flashing: true, validUntilEpochMs: BASE_EPOCH_MS + 30_000 }],
    },
  ],
};

const initialScene: SceneSnapshot = { ...emptyScene, contextEpoch: 1, fleet: { tracks: [] } };

const cameraAxes: CameraCommand = {
  id: 'cam-1',
  generation: 1,
  contextEpoch: 2,
  source: 'selection',
  target: { kind: 'axes', axes: { center: [121.5171, 25.0478], zoom: 17.5, bearingDeg: 30, tilt: 'tilted' } },
  framingInsets: { top: 90, right: 0, bottom: 420, left: 0 },
  transition: { kind: 'animate', durationMs: 650 },
};
const cameraFit: CameraCommand = {
  id: 'cam-2',
  generation: 1,
  contextEpoch: 3,
  source: 'smartFollow',
  target: {
    kind: 'fit',
    targets: [
      { priority: 'required', points: [[121.5171, 25.0478]] },
      { priority: 'preferred', points: [[121.5175, 25.0481]] },
    ],
    constraints: {
      mutableAxes: ['center', 'zoom'],
      preferredZoom: 16,
      zoomRange: { min: 13, max: 18 },
      maxAutoZoomOut: 1.5,
      bearingDeg: 0,
      tilt: 'flat',
      marginPt: 24,
    },
  },
  transition: { kind: 'instant' },
};

/** Drive a client through the representative sequence and record what it hands its bridge, in order. */
async function encode(caps: Caps): Promise<WireFixtureMessage[]> {
  const out: WireFixtureMessage[] = [];
  const record = (name: string, channel: WireFixtureMessage['channel'], json: string) =>
    out.push({ name, channel, payload: JSON.parse(json) });
  let next = '';
  const bridge: NativeRendererBridge = {
    async initialize({ payload }) {
      record('initialize', 'initialize', payload);
      return {
        protocolVersion: RENDERER_PROTOCOL_VERSION,
        closeUpVehicleQuads: true,
        tiltLevels: ['flat', 'tilted'],
        persistentOfflineBasemap: true,
        ...caps,
      };
    },
    async suspend() {},
    async resume({ payload }) {
      record('resume', 'resume', payload);
    },
    async dispose() {},
    async applyStyleConfig({ payload }) {
      return { accepted: true, clamped: false, effectiveJson: payload };
    },
    async getDiagnostics() {
      throw new Error('unused');
    },
    async resetDiagnostics() {},
    postDirect(json) {
      record(next, 'post', json);
    },
    subscribeDirect: () => () => {},
  };
  const client = new NativeRendererClient(bridge, { loadBaseStyleJson: async () => undefined, trace: null });
  await client.initialize({ generation: 1, initialCamera: taipeiCamera, initialScene, styleConfig: DEFAULT_STYLE_CONFIG });
  let revision = 0;
  const update = (name: string, replace: Parameters<NativeRendererClient['update']>[0]['replace'], contextEpoch?: number) => {
    next = name;
    client.update({ generation: 1, revision: ++revision, ...(contextEpoch ? { contextEpoch } : {}), replace });
  };
  update('update.context.stopOpen', { context: stopContext }, 2);
  update('update.context.sideSwitch', { context: sideSwitchContext });
  update('update.fleet', { fleet });
  update('update.signals', { signals });
  update('update.context.route', { context: routeContext }, 3);
  update('update.chrome', {
    viewport: { ...emptyScene.viewport, framingInsets: { top: 90, right: 0, bottom: 420, left: 0 } },
    basemap: { theme: 'sage', stopTheme: 'paper', stylized: 1, language: 'en', landmarkPriority: 'subdued' },
    location: {
      source: 'device',
      visibility: 'visible',
      coordinate: [121.5172, 25.0477],
      accuracyMetres: 12,
      headingConeDeg: 40,
      showHeading: true,
    },
    interaction: { pan: true, zoom: true, rotate: true, pitch: true, doubleTapZoom: false, anchorGesturesToCenter: true },
    profile: { power: 'low', visibility: 'visible', detail: 'simplified', motion: 'reduced', labelsAvoidBusPaths: 'near' },
    watches: [
      { id: 'ride-bus', target: { kind: 'vehicle', id: 'tpe:bus-307' }, marginPt: 24 },
      { id: 'stop', target: { kind: 'point', coordinate: [121.5171, 25.0478] }, marginPt: 0 },
    ],
  });
  next = 'requestCamera.axes';
  client.requestCamera(cameraAxes);
  next = 'requestCamera.fit';
  client.requestCamera(cameraFit);
  next = 'cancelCamera';
  client.cancelCamera('cam-2');
  update('update.context.rideAhead', {
    context: { highlights: [{ id: 'ride-ahead', kind: 'approach', points: routeContext.highlights[0]!.points }] },
  });
  update('update.context.close', { context: { routes: [], stops: [], routeStops: [], highlights: [], callouts: [] } }, 4);
  await client.resume({
    revision: revision + 1,
    snapshot: { ...emptyScene, contextEpoch: 3, context: routeContext, fleet, signals },
  });
  return out;
}

describe('renderer wire fixtures (shared with the native decoders)', () => {
  for (const [platform, caps] of Object.entries(PLATFORMS)) {
    it(`${platform}: the committed fixture is what the client sends`, async () => {
      const messages = await encode(caps);
      // One message per line, so a wire change shows as a diff of the messages it touches.
      const head = {
        note: 'Generated by app/tests/renderer-wire-fixtures.test.ts (npx vitest run -u tests/renderer-wire-fixtures.test.ts); do not edit.',
        platform,
        capabilities: caps,
      };
      const body = Object.entries(head).map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)},`);
      const text = ['{', ...body, '  "messages": [', messages.map(m => `    ${JSON.stringify(m)}`).join(',\n'), '  ]', '}', ''].join('\n');
      expect(JSON.parse(text)).toEqual({ ...head, messages });
      await expect(text).toMatchFileSnapshot(`./fixtures/renderer/wire/${platform}.json`);
    });
  }

  it('every recorded update passes scene validation and uses the protocol version', async () => {
    for (const caps of Object.values(PLATFORMS)) {
      for (const m of await encode(caps)) {
        const p = m.payload as { protocolVersion?: number; kind?: string; transaction?: SceneTransaction };
        if (m.channel === 'post') expect(p.protocolVersion).toBe(RENDERER_PROTOCOL_VERSION);
        if (p.kind === 'update') expect(invalidSceneParts(p.transaction!.replace), m.name).toBe(false);
      }
    }
  });

  it('sends road stretches and paths by reference only to a renderer with the road shapes, and knots as columns only to one that reads them', async () => {
    const ios = await encode(PLATFORMS.ios);
    const android = await encode(PLATFORMS.android);
    const by = (ms: WireFixtureMessage[], name: string) =>
      ms.find(m => m.name === name)!.payload as {
        transaction: { replace: { context?: TransitContext; fleet?: { paths: { points: unknown[] }[]; tracks: object[] } } };
      };
    expect(by(ios, 'update.context.stopOpen').transaction.replace.context!.routes[0]!.points).toEqual([]);
    expect(by(android, 'update.context.stopOpen').transaction.replace.context!.routes[0]!.points).toHaveLength(3);
    expect(by(ios, 'update.fleet').transaction.replace.fleet!.paths.map(p => p.points.length)).toEqual([2, 0]);
    expect(by(android, 'update.fleet').transaction.replace.fleet!.paths.map(p => p.points.length)).toEqual([2, 3]);
    expect(by(ios, 'update.fleet').transaction.replace.fleet!.tracks[0]).toHaveProperty('motion');
    expect(by(android, 'update.fleet').transaction.replace.fleet!.tracks[0]).toHaveProperty('knots');
  });
});
