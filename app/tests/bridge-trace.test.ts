import { describe, expect, it } from 'vitest';
import { BridgeTrace } from '../src/renderers/bridge-trace';
import type { SceneTransaction } from '../src/renderer-api';

function harness(verbose = false) {
  let now = 0;
  const lines: [string, Record<string, unknown>][] = [];
  const timers: (() => void)[] = [];
  const trace = new BridgeTrace({
    enabled: () => true,
    now: () => now,
    log: (label, extra) => lines.push([label, extra]),
    setTimer: fn => timers.push(fn),
    verbose: () => verbose,
  });
  return { trace, lines, timers, tick: (ms: number) => (now += ms) };
}

const tx = (revision: number, replace: SceneTransaction['replace']): SceneTransaction => ({ generation: 1, revision, replace });

describe('BridgeTrace', () => {
  it('summarises one interaction: messages by part, bytes, round trips matched by revision, events back', () => {
    const { trace, lines, timers, tick } = harness();
    trace.out('update', 'x'.repeat(2048), 0.5, tx(1, { context: { routes: [], stops: [], highlights: [] } }));
    tick(4);
    trace.in({ kind: 'sceneApplied', generation: 1, revision: 1 });
    trace.out('requestCamera', 'y'.repeat(100), 0.1);
    for (let r = 2; r <= 4; r++) {
      trace.out('update', 'z'.repeat(300), 0.1, tx(r, { viewport: {} as never }));
      tick(2);
      trace.in({ kind: 'sceneApplied', generation: 1, revision: r });
    }
    trace.in({ kind: 'sceneRejected', generation: 1, revision: 9, reason: 'missingRouteShape', recoverable: true });
    expect(lines).toEqual([]); // nothing until the window closes
    expect(timers).toHaveLength(1);
    timers[0]!();
    expect(lines).toEqual([
      [
        'BRIDGE window',
        {
          out: 'update:viewport×3,update:context×1,requestCamera×1',
          outKB: 3,
          maxMsgKB: 2,
          serializeMs: 0.9,
          rttP50: 2,
          rttMax: 4,
          in: 'sceneApplied×4,sceneRejected:missingRouteShape×1',
        },
      ],
    ]);
    expect(trace.records()).toHaveLength(10);
  });

  it('opens a window only on a context update, and logs each message when verbose', () => {
    const quiet = harness();
    quiet.trace.out('update', '{}', 0, tx(1, { profile: {} as never }));
    expect(quiet.timers).toHaveLength(0);
    const loud = harness(true);
    loud.trace.out('update', '{}', 0, tx(1, { profile: {} as never }));
    expect(loud.lines.map(l => l[0])).toEqual(['BRIDGE > update']);
    expect(loud.lines[0]![1]).toMatchObject({ revision: 1, parts: 'profile', bytes: 2 });
  });
});
