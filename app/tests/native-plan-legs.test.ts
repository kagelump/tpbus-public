// renderers/native-renderer-client: the journey planner's 'planLeg' highlights reach every native. An Android binary from before the
// planner refuses a transaction with an unknown highlight kind, so for it they cross as 'lane' (drawn as a plain coloured line);
// a binary that reports `planLegs`, and iOS (which draws any kind), get them as they are.
import { describe, expect, it } from 'vitest';
import { RENDERER_PROTOCOL_VERSION, type SemanticHighlight } from '../src/renderer-api';
import { NativeRendererClient, type NativeRendererBridge } from '../src/renderers/native-renderer-client';
import { emptyScene, taipeiCamera } from './fixtures/renderer/scenes';

async function sentKinds(platform: string, planLegs: boolean | undefined): Promise<string[]> {
  const posts: string[] = [];
  const bridge: NativeRendererBridge = {
    initialize: async () => ({
      protocolVersion: RENDERER_PROTOCOL_VERSION,
      closeUpVehicleQuads: true,
      tiltLevels: ['flat'],
      persistentOfflineBasemap: true,
      ...(planLegs === undefined ? {} : { planLegs }),
    }),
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
  await client.initialize({ generation: 1, initialCamera: taipeiCamera, initialScene: emptyScene });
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
  client.update({
    generation: 1,
    revision: 1,
    replace: { context: { routes: [], stops: [], highlights: [leg('planLeg'), leg('approach')] } },
  });
  const sent = JSON.parse(posts.at(-1)!) as { transaction: { replace: { context: { highlights: SemanticHighlight[] } } } };
  return sent.transaction.replace.context.highlights.map(h => h.kind);
}

describe('planLeg highlights on the native renderers', () => {
  it('cross as lanes to an Android binary that does not know them', async () => {
    expect(await sentKinds('android', undefined)).toEqual(['lane', 'approach']);
  });
  it('cross as they are where the native knows them, or draws any kind', async () => {
    expect(await sentKinds('android', true)).toEqual(['planLeg', 'approach']);
    expect(await sentKinds('ios', undefined)).toEqual(['planLeg', 'approach']);
  });
});
