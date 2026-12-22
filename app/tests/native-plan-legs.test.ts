// renderers/native-renderer-client: the journey planner's 'planLeg' highlights reach every native. An Android binary from before the
// planner refuses a transaction with an unknown highlight kind, so for it they cross as 'lane' (drawn as a plain coloured line);
// a binary that reports `planLegs`, and iOS (which draws any kind), get them as they are.
import { describe, expect, it } from 'vitest';
import { RENDERER_PROTOCOL_VERSION, type SemanticHighlight } from '../src/renderer-api';
import { NativeRendererClient, type NativeRendererBridge } from '../src/renderers/native-renderer-client';
import { emptyScene, taipeiCamera } from './fixtures/renderer/scenes';

const leg = (kind: SemanticHighlight['kind']): SemanticHighlight => ({
  id: kind,
  kind,
  points: [
    [121.5, 25],
    [121.51, 25.01],
  ],
  colorIndex: 0,
  selected: true,
});

async function sentKinds(
  platform: string,
  planLegs: boolean | undefined,
  planMarks?: boolean,
): Promise<{ init: string[]; update: string[] }> {
  const posts: string[] = [];
  let init = '';
  const bridge: NativeRendererBridge = {
    initialize: async ({ payload }) => (
      (init = payload),
      {
        protocolVersion: RENDERER_PROTOCOL_VERSION,
        closeUpVehicleQuads: true,
        tiltLevels: ['flat'],
        persistentOfflineBasemap: true,
        ...(planLegs === undefined ? {} : { planLegs }),
        ...(planMarks === undefined ? {} : { planMarks }),
      }
    ),
    suspend: async () => {},
    resume: async () => {},
    dispose: async () => {},
    applyStyleConfig: async ({ payload }) => ({ accepted: true, clamped: false, effectiveJson: payload }),
    getDiagnostics: async () => {
      throw new Error('unused');
    },
    resetDiagnostics: async () => {},
    postDirect: json => void posts.push(json),
    subscribeDirect: () => () => {},
  };
  const client = new NativeRendererClient(bridge, { loadBaseStyleJson: async () => undefined, trace: null, platform: () => platform });
  // A renderer recreated over an open plan: its initial scene already holds the legs.
  const initialScene = { ...emptyScene, context: { ...emptyScene.context, highlights: [leg('planLeg'), leg('planStop')] } };
  await client.initialize({ generation: 1, initialCamera: taipeiCamera, initialScene });
  client.update({
    generation: 1,
    revision: 1,
    replace: {
      context: { routes: [], stops: [], highlights: [leg('planLeg'), leg('approach'), leg('planStart'), leg('planDestination')] },
    },
  });
  const sent = JSON.parse(posts.at(-1)!) as { transaction: { replace: { context: { highlights: SemanticHighlight[] } } } };
  const sentInit = JSON.parse(init) as { initialScene: { context: { highlights: SemanticHighlight[] } } };
  return {
    init: sentInit.initialScene.context.highlights.map(h => h.kind),
    update: sent.transaction.replace.context.highlights.map(h => h.kind),
  };
}

describe('planLeg highlights on the native renderers', () => {
  it("cross as lanes to an Android binary that does not know them, without the trip's marks (it would refuse them)", async () => {
    expect(await sentKinds('android', undefined)).toEqual({ init: ['lane'], update: ['lane', 'approach'] });
  });
  it("cross without the trip's marks to an Android binary that knows the lines only", async () => {
    expect(await sentKinds('android', true)).toEqual({ init: ['lane'], update: ['planLeg', 'approach'] });
  });
  it('cross as they are where the native knows them, or draws any kind', async () => {
    // The initial scene goes before the capabilities are known: on Android it always carries lanes (drawn alike).
    const update = ['planLeg', 'approach', 'planStart', 'planDestination'];
    expect(await sentKinds('android', true, true)).toEqual({ init: ['lane'], update });
    expect(await sentKinds('ios', undefined)).toEqual({ init: ['planLeg', 'planStop'], update });
  });
});
