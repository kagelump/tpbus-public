// Native wire contract fixtures, beside the value snapshots in renderer-wire-fixtures.test.ts: the exact payloads NativeRendererClient sends to a native renderer, one file per message in
// tests/fixtures/renderer/wire-contract/. The TypeScript test (tests/renderer-wire-contract.test.ts) keeps the files equal to what the encoder
// writes; the Swift (BusOverlay WireContractTests) and Kotlin (RendererWireContractTest) tests decode the same files through their own
// readers and fail on a key they neither read nor list as ignored. A payload change one side does not understand fails presubmit.
//
// The client talks to a capturing bridge that reports what both native renderers report today: stop catalog, road shapes and compact
// motion. So route lines and paths with a shape reference go without their points, and tracks go with their knots in columns.
import {
  RENDERER_PROTOCOL_VERSION,
  type CameraCommand,
  type FleetState,
  type MotionPath,
  type RendererStyleConfig,
  type SceneSnapshot,
  type SemanticHighlight,
  type TransitContext,
  type VehicleTrack,
} from '../../../src/renderer-api';
import { NativeRendererClient, type NativeRendererBridge } from '../../../src/renderers/native-renderer-client';
import { BASE_EPOCH_MS, emptyScene, taipeiCamera } from './scenes';

/** How a native receives the payload: the plugin method it arrives through. */
export type WireEntry = 'initialize' | 'submit' | 'resume' | 'applyStyleConfig';

export interface WireFixture {
  /** File name in tests/fixtures/renderer/wire-contract/ (without .json). */
  name: string;
  entry: WireEntry;
  /** What the message stands for, for whoever reads the manifest. */
  about: string;
  /** The payload string exactly as the client hands it to the bridge. */
  payload: string;
}

/** A payload both native readers must refuse (made by breaking one field of a valid fixture). */
export interface WireRejectFixture {
  name: string;
  entry: WireEntry;
  about: string;
  payload: string;
  /**
   * The natives that refuse it today, when not both. Each such entry is a decoder difference written down: the other native applies what
   * this one refuses. Tightening or loosening a decoder changes its test result until this list says so.
   */
  rejectedBy?: readonly ('ios' | 'android')[];
}

const GEN = 3;

/** A real road shape key and token (RendererAssetsTest.kt, RouteShapeStoreTests.swift): the natives resolve it from their bundle. */
const SHAPE = { key: 'tpe:R10443:0', token: 'f75bcb7d' } as const;

export const styleConfig: RendererStyleConfig = {
  schemaVersion: 1,
  configRevision: 'wire-fixture-v1',
  appearance: {
    schemaVersion: 1,
    approachColorHex: '#ad480f',
    selectedColorHex: '#c7703a',
    defaultVehicleColorHex: '#26598f',
    dotRadiusPt: { minZoom: 2.5, midZoom: 5, closeZoom: 7.5 },
    vehicle3dMetres: { length: 11.2, width: 2.5, height: 3.3 },
    closeUpZoomThreshold: 15.8,
    minFleetZoom: 12,
    badgeFontSizePt: 11,
  },
  preferences: {
    schemaVersion: 1,
    focusedFleetHz: 20,
    contextFleetHz: 12,
    lowPowerFleetHz: 8,
    normalMaxFps: 60,
    lowPowerMaxFps: 30,
    maxCachedPaths: 160,
  },
};

/** The stop view with a boarding side selected: what a stop open sends (now split into channels). */
export const stopContext: TransitContext = {
  routes: [
    {
      id: 'tpe:R10443:0~0',
      routeId: 'tpe:R10443',
      direction: 0,
      points: [
        [121.5171, 25.0478],
        [121.518, 25.0479],
        [121.5189, 25.0482],
      ],
      approximate: false,
      opacity: 0.85,
      shape: { ...SHAPE, fromVertex: 0, toVertex: 2 },
    },
    {
      id: 'tpe:R10443:0~branch',
      routeId: 'tpe:R10443',
      direction: 0,
      points: [
        [121.5189, 25.0482],
        [121.5195, 25.049],
      ],
      approximate: false,
      branch: true,
    },
  ],
  stops: [
    {
      placeId: 'tpe:place-1001',
      locationId: 'tpe:loc-2001',
      coordinate: [121.5172, 25.0477],
      label: '臺北車站',
      secondaryLabel: 'Taipei Main Station',
      role: 'focused',
      weight: 1,
      bearingDeg: 92,
      colorIndex: 0,
      selected: true,
      glow: true,
    },
    {
      placeId: 'tpe:place-1001',
      locationId: 'tpe:loc-2002',
      coordinate: [121.5174, 25.0481],
      label: '臺北車站',
      role: 'relevant',
      weight: 0.6,
      bearingDeg: 272,
      colorIndex: 1,
    },
    {
      placeId: 'ntpc:place-77',
      locationId: 'ntpc:loc-88',
      coordinate: [121.5162, 25.0466],
      label: '北門',
      role: 'context',
    },
  ],
  highlights: [
    {
      id: 'board:tpe:loc-2001',
      kind: 'boardingArea',
      points: [
        [121.5171, 25.0477],
        [121.5173, 25.0477],
      ],
      polygon: [
        [121.5171, 25.0476],
        [121.5173, 25.0476],
        [121.5173, 25.0478],
        [121.5171, 25.0478],
      ],
      colorIndex: 0,
      selected: true,
    },
    {
      id: 'lane:tpe:loc-2001',
      kind: 'lane',
      points: [
        [121.5165, 25.0477],
        [121.5171, 25.0477],
      ],
      colorIndex: 0,
      towardStart: true,
      widthMetres: 4.5,
    },
  ],
  callouts: [
    {
      id: 'side:tpe:loc-2001',
      kind: 'boardingSide',
      anchor: [121.5172, 25.0477],
      text: '往 松山',
      secondaryText: 'To Songshan',
      colorIndex: 0,
      emphasis: 'selected',
      priority: 10,
      leader: false,
      target: { kind: 'stop', placeId: 'tpe:place-1001', locationId: 'tpe:loc-2001' },
    },
    {
      id: 'side:tpe:loc-2002',
      kind: 'boardingSide',
      anchor: [121.5174, 25.0481],
      text: '往 板橋',
      colorIndex: 1,
      emphasis: 'muted',
      priority: 4,
      leader: true,
    },
  ],
};

/** A planner trip (contract §22). */
const tripHighlights: SemanticHighlight[] = [
  {
    id: 'plan-0-plan-1',
    kind: 'planLeg',
    points: [
      [121.5172, 25.0477],
      [121.5185, 25.0481],
    ],
    colorIndex: 0,
    selected: true,
  },
  {
    id: 'plan-0-plan-2',
    kind: 'planLeg',
    points: [
      [121.5185, 25.0481],
      [121.52, 25.05],
    ],
    colorIndex: 1,
    colour: '#e3002c',
    selected: true,
  },
  { id: 'stop-0', kind: 'planStop', points: [[121.5172, 25.0477]], label: '臺北車站', colorIndex: 0 },
  { id: 'stop-1', kind: 'planStop', points: [[121.5185, 25.0481]], label: '西門', colorIndex: 1, colour: '#e3002c' },
  { id: 'plan-start', kind: 'planStart', points: [[121.517, 25.0476]], selected: true },
  { id: 'plan-destination', kind: 'planDestination', points: [[121.5201, 25.0501]] },
];

/**
 * The route view: route stop occurrences (loop, terminal, ride destination) in their own part (protocol 2), the next-bus road and stop
 * and terminus callouts.
 */
export const routeContext: TransitContext = {
  routes: [
    {
      id: 'tpe:R10443:0~0',
      routeId: 'tpe:R10443',
      direction: 0,
      points: [
        [121.5171, 25.0478],
        [121.518, 25.0479],
      ],
      approximate: false,
      shape: { ...SHAPE, fromVertex: 0, toVertex: 1 },
    },
  ],
  stops: [],
  routeStops: [
    {
      placeId: 'tpe:place-1001',
      locationId: 'tpe:loc-2001',
      coordinate: [121.5172, 25.0477],
      label: '臺北車站',
      role: 'focused',
      selected: true,
      routeOccurrence: { routeId: 'tpe:R10443', direction: 0, occurrence: 0, isSelected: true, isTerminal: true },
    },
    {
      placeId: 'tpe:place-1002',
      locationId: 'tpe:loc-2003',
      coordinate: [121.518, 25.0479],
      label: '中山堂',
      role: 'relevant',
      routeOccurrence: { routeId: 'tpe:R10443', direction: 0, occurrence: 1, isLoop: true, isRideDestination: true },
    },
    {
      placeId: 'tpe:place-1003',
      locationId: 'tpe:loc-2004',
      coordinate: [121.5185, 25.0481],
      label: '西門',
      role: 'context',
      routeOccurrence: { routeId: 'tpe:R10443', direction: 0, occurrence: 2, isContext: true },
    },
  ],
  highlights: [
    {
      id: 'next-bus',
      kind: 'nextBus',
      points: [
        [121.5176, 25.0478],
        [121.5172, 25.0477],
      ],
    },
  ],
  callouts: [
    {
      id: 'route-stop:0',
      kind: 'routeStop',
      anchor: [121.5172, 25.0477],
      text: '臺北車站',
      emphasis: 'selected',
      priority: 8,
      leader: false,
      target: { kind: 'routeStop', routeId: 'tpe:R10443', direction: 0, occurrence: 0, locationId: 'tpe:loc-2001' },
    },
    {
      id: 'terminus:0',
      kind: 'terminus',
      anchor: [121.518, 25.0479],
      text: '終點 中山堂',
      emphasis: 'normal',
      priority: 6,
      leader: false,
    },
  ],
};

const plainPath: MotionPath = {
  ref: { generation: GEN, id: 'tpe:R307:1~0' },
  points: [
    [121.5171, 25.0478],
    [121.518, 25.0478],
  ],
  cumulativeMetres: [0, 90],
};

const shapePath: MotionPath = {
  ref: { generation: GEN, id: `${SHAPE.key}~shape` },
  points: [
    [121.5171, 25.0478],
    [121.518, 25.0479],
  ],
  cumulativeMetres: [0, 91],
  shape: SHAPE,
};

const tracks: VehicleTrack[] = [
  {
    id: 'tpe:bus-688',
    label: '688',
    role: 'focused',
    colorHex: '#ad480f',
    chipText: '2 分 · 2 min',
    approachToMetres: 60,
    lastReportEpochMs: BASE_EPOCH_MS - 4_000,
    feedId: 'tpe',
    validUntilEpochMs: BASE_EPOCH_MS + 90_000,
    correction: 'continuous',
    pathRef: shapePath.ref,
    knots: [
      { atEpochMs: BASE_EPOCH_MS, distanceMetres: 10, speedMetresPerSecond: 6 },
      { atEpochMs: BASE_EPOCH_MS + 5_000, distanceMetres: 40, speedMetresPerSecond: 5.5 },
      { atEpochMs: BASE_EPOCH_MS + 9_000, distanceMetres: 52, speedMetresPerSecond: 0, breakBefore: true },
    ],
    offsetMetres: [1.5, -0.5],
  },
  {
    id: 'tpe:bus-307',
    label: '307',
    role: 'context',
    passed: true,
    muted: true,
    feedId: 'tpe',
    validUntilEpochMs: BASE_EPOCH_MS + 90_000,
    correction: 'snap',
    pathRef: plainPath.ref,
    knots: [{ atEpochMs: BASE_EPOCH_MS, distanceMetres: 30, speedMetresPerSecond: 4 }],
  },
  {
    id: 'ntpc:bus-912',
    label: '912',
    role: 'relevant',
    colorHex: '#26598f',
    feedId: 'ntpc',
    validUntilEpochMs: BASE_EPOCH_MS + 60_000,
    correction: 'snap',
    pointPosition: { coordinate: [121.5175, 25.0481], headingDeg: 85 },
  },
];

export const fleet: FleetState = { paths: [plainPath, shapePath], tracks };

export const signals: SceneSnapshot['signals'] = {
  heads: [
    {
      id: 'sig:tpe:1234:N',
      coordinate: [121.5176, 25.0479],
      bearingDeg: 180,
      phases: [
        { state: 'green', validUntilEpochMs: BASE_EPOCH_MS + 20_000 },
        { state: 'amber', validUntilEpochMs: BASE_EPOCH_MS + 23_000 },
        { state: 'red', flashing: true, validUntilEpochMs: BASE_EPOCH_MS + 60_000 },
      ],
      showCountdown: true,
      arrowLamps: [
        {
          move: 'L',
          windows: [
            { on: false, validUntilEpochMs: BASE_EPOCH_MS + 30_000 },
            { on: true, validUntilEpochMs: BASE_EPOCH_MS + 40_000 },
          ],
        },
      ],
      emphasisMove: 'L',
      placement: 'kerbPost',
    },
  ],
};

/** Every scene part populated: what initialize and resume carry. */
export const fullScene: SceneSnapshot = {
  contextEpoch: 4,
  viewport: emptyScene.viewport,
  basemap: { theme: 'sage', stopTheme: 'paper', stylized: 0.4, language: 'zh-Hant', landmarkPriority: 'subdued' },
  context: stopContext,
  fleet,
  signals,
  location: { source: 'estimatedJourney', visibility: 'visible', coordinate: [121.5172, 25.0478], accuracyMetres: 12 },
  interaction: { pan: true, zoom: true, rotate: true, pitch: true, doubleTapZoom: false, anchorGesturesToCenter: true },
  profile: { power: 'low', visibility: 'visible', detail: 'simplified', motion: 'reduced', labelsAvoidBusPaths: 'near' },
  watches: [
    { id: 'watch:bus', target: { kind: 'vehicle', id: 'tpe:bus-688' }, marginPt: 24 },
    { id: 'watch:stop', target: { kind: 'point', coordinate: [121.5172, 25.0477] }, marginPt: 0 },
  ],
};

const fitCommand: CameraCommand = {
  id: 'cam-fit-1',
  generation: GEN,
  contextEpoch: 5,
  source: 'selection',
  target: {
    kind: 'fit',
    targets: [
      { points: [[121.5172, 25.0477]], priority: 'required' },
      {
        points: [
          [121.518, 25.0479],
          [121.5185, 25.0481],
        ],
        priority: 'preferred',
      },
    ],
    constraints: {
      mutableAxes: ['center', 'zoom'],
      preferredZoom: 17,
      zoomRange: { min: 14, max: 18 },
      maxAutoZoomOut: 1.5,
      bearingDeg: 0,
      tilt: 'flat',
      marginPt: 16,
    },
  },
  framingInsets: { top: 90, right: 8, bottom: 320, left: 8 },
  transition: { kind: 'animate', durationMs: 450 },
};

const axesCommand: CameraCommand = {
  id: 'cam-axes-2',
  generation: GEN,
  contextEpoch: 5,
  source: 'recenter',
  target: { kind: 'axes', axes: { center: [121.5171, 25.0478], zoom: 16.5, bearingDeg: 30, tilt: 'tilted' } },
  transition: { kind: 'instant' },
};

/** A bridge that records what the client sends and answers initialize as both natives do today. */
function capturingBridge(sent: { entry: WireEntry; payload: string }[]): NativeRendererBridge {
  return {
    async initialize({ payload }) {
      sent.push({ entry: 'initialize', payload });
      return {
        protocolVersion: RENDERER_PROTOCOL_VERSION,
        closeUpVehicleQuads: true,
        tiltLevels: ['flat', 'tilted'],
        persistentOfflineBasemap: true,
        stopCatalog: true,
        routeShapes: true,
        compactMotion: true,
      };
    },
    async suspend() {},
    async resume({ payload }) {
      sent.push({ entry: 'resume', payload });
    },
    async dispose() {},
    async applyStyleConfig({ payload }) {
      sent.push({ entry: 'applyStyleConfig', payload });
      return { accepted: true, clamped: false, effectiveJson: payload };
    },
    getDiagnostics: () => Promise.reject(new Error('not in fixtures')),
    resetDiagnostics: async () => {},
    postDirect(payload) {
      sent.push({ entry: 'submit', payload });
    },
    subscribeDirect: () => () => {},
  };
}

/** Builds every fixture by driving the real client. Deterministic: the same encoder gives the same files. */
export async function buildWireFixtures(): Promise<WireFixture[]> {
  const sent: { entry: WireEntry; payload: string }[] = [];
  // Android attaches its compiled base style to initialize and resume (native-android-renderer.ts); iOS gets it from the loader.
  const client = new NativeRendererClient(capturingBridge(sent), {
    loadBaseStyleJson: async () => JSON.stringify({ version: 8, sources: {}, layers: [] }),
    trace: null,
  });
  const out: WireFixture[] = [];
  const take = (name: string, about: string) => {
    const last = sent.at(-1)!;
    out.push({ name, entry: last.entry, about, payload: last.payload });
  };

  await client.initialize({ generation: GEN, initialCamera: taipeiCamera, initialScene: fullScene, styleConfig });
  take('initialize', 'initialize: every scene part populated, style config and a compiled base style; route points still inline');

  let revision = 1;
  const update = (replace: Parameters<NativeRendererClient['update']>[0]['replace'], contextEpoch?: number) =>
    client.update({ generation: GEN, revision: revision++, ...(contextEpoch ? { contextEpoch } : {}), replace });

  update({ context: stopContext }, 5);
  take('update-context-stop', 'stop open: a boarding side selected (routes by shape reference, stops, highlights, callouts)');
  update({ context: routeContext }, 6);
  take('update-context-route', 'route view: route stop occurrences, next-bus road, route stop and terminus callouts');
  update({
    context: { highlights: [{ ...routeContext.highlights[0]!, points: [[121.5178, 25.0478], routeContext.highlights[0]!.points[1]!] }] },
  });
  take('update-context-parts', 'one part alone (a next-bus or ride-ahead redraw): the parts it leaves out are unchanged');
  update({ context: { routes: [], stops: [], routeStops: [], highlights: [], callouts: [] } }, 7);
  take('update-context-close', 'close: every part cleared with an empty list');
  update({ context: { highlights: tripHighlights } });
  take(
    'update-context-trip',
    "a planner trip: a bus and a train leg, the stops they use by name, the start's ring and the destination's pin",
  );
  update({ fleet });
  take('update-fleet', 'fleet: a path by road shape reference, a path with points, compact route-matched and off-route tracks');
  update({ fleet: { tracks: [] } });
  take('update-fleet-empty', 'fleet: no buses, no paths');
  update({ signals });
  take('update-signals', 'signal heads: ball phases, an arrow lamp, emphasis and kerb placement');
  update({
    viewport: fullScene.viewport,
    basemap: { theme: 'night', language: 'en', landmarkPriority: 'normal' },
    location: { source: 'device', visibility: 'visible', showHeading: true, headingConeDeg: 40 },
    interaction: emptyScene.interaction,
    profile: emptyScene.profile,
    watches: [],
  });
  take('update-chrome', 'viewport, basemap, device location, interaction, profile and cleared watches together');

  update({
    metro: {
      visible: true,
      selected: {
        at: [121.5203, 25.0527],
        name: '中山',
        exits: [
          { at: [121.5206, 25.053], label: '2', near: true },
          { at: [121.5199, 25.0523], label: '4' },
        ],
      },
    },
  });
  take('update-metro-station', 'the MRT layer in full with a station open: its ring, name and exits');

  client.requestCamera(fitCommand);
  take('camera-fit', 'camera: fit required and preferred targets with constraints and insets, animated');
  client.requestCamera(axesCommand);
  take('camera-axes', 'camera: set every axis, instant');
  client.cancelCamera(fitCommand.id);
  take('camera-cancel', 'camera: cancel a command');

  await client.resume({ revision: revision++, snapshot: { ...fullScene, context: routeContext } });
  take('resume', 'resume: a whole scene replay (route lines by shape reference)');
  await client.applyStyleConfig(styleConfig);
  take('style-config', 'applyStyleConfig: the style config alone');
  return out;
}

/** Breaks one field of a fixture. */
function broken(
  base: WireFixture,
  name: string,
  about: string,
  edit: (o: Record<string, unknown>) => void,
  rejectedBy?: WireRejectFixture['rejectedBy'],
): WireRejectFixture {
  const o = JSON.parse(base.payload) as Record<string, unknown>;
  edit(o);
  return { name, entry: base.entry, about, payload: JSON.stringify(o), ...(rejectedBy ? { rejectedBy } : {}) };
}

type Json = Record<string, any>;

/** Payloads both natives must refuse: a decoder that starts accepting one of these has lost a check. */
export function buildRejectFixtures(valid: readonly WireFixture[]): WireRejectFixture[] {
  const by = (name: string) => valid.find(f => f.name === name)!;
  const replace = (o: Json) => o.transaction.replace as Json;
  return [
    broken(by('update-context-stop'), 'reject-stop-role', 'a stop with an unknown role', o => {
      replace(o).context.stops[0].role = 'spotlight';
    }),
    // iOS checks stop coordinates when it draws (a bad one is skipped), not when it decodes the transaction.
    broken(
      by('update-context-stop'),
      'reject-stop-coordinate',
      'a stop coordinate with one number',
      o => {
        replace(o).context.stops[0].coordinate = [121.5];
      },
      ['android'],
    ),
    // iOS reads a highlight kind as a string and draws an unknown one in the generic highlight style; Android refuses the transaction.
    broken(
      by('update-context-stop'),
      'reject-highlight-kind',
      'a highlight of an unknown kind',
      o => {
        replace(o).context.highlights[0].kind = 'parking';
      },
      ['android'],
    ),
    broken(by('update-context-route'), 'reject-occurrence-missing', 'a route stop occurrence without its index', o => {
      delete replace(o).context.routeStops[0].routeOccurrence.occurrence;
    }),
    // A transaction may leave a context part out (unchanged), a snapshot may not: it is always whole (contract §19 C1).
    broken(by('initialize'), 'reject-stops-missing', 'a snapshot context without its stops', o => {
      delete (o as Json).initialScene.context.stops;
    }),
    broken(by('update-context-stop'), 'reject-context-part-null', 'a context part sent as null (clear one with an empty list)', o => {
      replace(o).context.stops = null;
    }),
    broken(by('update-context-stop'), 'reject-protocol-1', 'a protocol 1 message (whole contexts only): an older bundle', o => {
      (o as Json).protocolVersion = 1;
    }),
    broken(by('update-fleet'), 'reject-track-role', 'a track with an unknown role', o => {
      replace(o).fleet.tracks[0].role = 'ghost';
    }),
    broken(by('update-fleet'), 'reject-tracks-missing', 'a fleet without tracks', o => {
      delete replace(o).fleet.tracks;
    }),
    broken(by('update-signals'), 'reject-signal-bearing', 'a signal head without a bearing', o => {
      delete replace(o).signals.heads[0].bearingDeg;
    }),
    broken(by('camera-fit'), 'reject-camera-zoom-range', 'a fit without a zoom range', o => {
      delete (o as Json).command.target.constraints.zoomRange;
    }),
    // Past decoding: the checks the natives run on a decoded scene (SceneValidation.invalidParts, RendererWire.kt's require calls).
    broken(by('update-context-stop'), 'reject-callout-duplicate-id', 'two callouts with one id', o => {
      const c = replace(o).context.callouts;
      c[1].id = c[0].id;
    }),
    broken(by('update-context-stop'), 'reject-callout-empty-text', 'a callout with empty text', o => {
      replace(o).context.callouts[0].text = '';
    }),
    broken(by('update-context-stop'), 'reject-callout-color', 'a callout colour index past the palette', o => {
      replace(o).context.callouts[0].colorIndex = 5;
    }),
    broken(by('update-signals'), 'reject-signal-phase-order', 'signal phases out of time order', o => {
      replace(o).signals.heads[0].phases.reverse();
    }),
    broken(by('update-signals'), 'reject-signal-lamp-duplicate', 'two arrow lamps for one move', o => {
      const lamps = replace(o).signals.heads[0].arrowLamps;
      lamps.push(lamps[0]);
    }),
    broken(by('update-chrome'), 'reject-watch-duplicate-id', 'two framing watches with one id', o => {
      const w = { id: 'watch:x', target: { kind: 'point', coordinate: [121.5, 25.0] }, marginPt: 0 };
      replace(o).watches = [w, w];
    }),
    broken(by('update-chrome'), 'reject-watch-margin', 'a framing watch with a negative margin', o => {
      replace(o).watches = [{ id: 'watch:x', target: { kind: 'point', coordinate: [121.5, 25.0] }, marginPt: -1 }];
    }),
    // iOS wraps a colour index into the palette (`% 5`) when it draws.
    broken(
      by('update-context-stop'),
      'reject-stop-color',
      'a stop colour index past the palette',
      o => {
        replace(o).context.stops[0].colorIndex = 5;
      },
      ['android'],
    ),
    // iOS FleetStore keeps the last track with an id.
    broken(
      by('update-fleet'),
      'reject-track-duplicate-id',
      'two tracks with one id',
      o => {
        const t = replace(o).fleet.tracks;
        t[1].id = t[0].id;
      },
      ['android'],
    ),
    broken(by('update-fleet'), 'reject-compact-motion-columns', 'compact motion columns of different lengths', o => {
      replace(o).fleet.tracks[0].motion.s.pop();
    }),
    broken(by('update-fleet'), 'reject-path-metres-descending', 'path metres that go backwards', o => {
      replace(o).fleet.paths[0].cumulativeMetres = [90, 0];
    }),
  ];
}
