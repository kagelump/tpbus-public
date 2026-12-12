// The map backend choice (src/app/platform.ts, step 3.6c): native or gl from `?map=`, the Developer options page's kept choice and VITE_MAP_BACKEND,
// in that order; the default is native where installed, else gl (step 3.6d). `gl-legacy` (MapAdapter) is gone since step 3.7: a kept or
// asked `gl-legacy` names no backend.
import { describe, expect, it } from 'vitest';
import { chooseMapKind, type MapKindInputs } from '../src/app/platform';

const none: MapKindInputs = { url: null, stored: null, env: undefined, perfMap: undefined, nativeAvailable: false, recovering: false };
const choose = (i: Partial<MapKindInputs>) => chooseMapKind({ ...none, ...i });

describe('chooseMapKind', () => {
  it('defaults to native where a native renderer is installed, else gl (GlJsRenderer behind the renderer host)', () => {
    expect(choose({})).toEqual({ kind: 'gl', source: 'default' });
    expect(choose({ nativeAvailable: true })).toEqual({ kind: 'native', source: 'default' });
  });

  it('takes ?map= over the kept choice, and the kept choice over VITE_MAP_BACKEND', () => {
    expect(choose({ url: 'gl', stored: 'native', env: 'native' })).toEqual({ kind: 'gl', source: 'url' });
    expect(choose({ stored: 'gl', env: 'native' })).toEqual({ kind: 'gl', source: 'storage' });
    expect(choose({ env: 'gl' })).toEqual({ kind: 'gl', source: 'env' });
    expect(choose({ nativeAvailable: true, url: 'gl' })).toEqual({ kind: 'gl', source: 'url' });
    expect(choose({ nativeAvailable: true, env: 'gl' })).toEqual({ kind: 'gl', source: 'env' });
  });

  it('skips a value that names no backend, and runs the default for native where none is installed', () => {
    expect(choose({ url: 'webgl', stored: '', env: 'gl' })).toEqual({ kind: 'gl', source: 'env' });
    expect(choose({ url: 'native' })).toEqual({ kind: 'gl', source: 'default' });
    expect(choose({ nativeAvailable: true, url: 'native' })).toEqual({ kind: 'native', source: 'url' });
    // the deleted MapAdapter backend, kept by the Developer options page before step 3.7: the default
    expect(choose({ stored: 'gl-legacy' })).toEqual({ kind: 'gl', source: 'default' });
    expect(choose({ nativeAvailable: true, url: 'gl-legacy' })).toEqual({ kind: 'native', source: 'default' });
  });

  it('runs gl after the native renderer failed this session, whatever was asked for native', () => {
    expect(choose({ nativeAvailable: true, recovering: true })).toEqual({ kind: 'gl', source: 'recovery' });
    expect(choose({ nativeAvailable: true, recovering: true, url: 'native' })).toEqual({ kind: 'gl', source: 'recovery' });
    expect(choose({ nativeAvailable: true, recovering: true, url: 'gl' })).toEqual({ kind: 'gl', source: 'url' });
    // A stale recovery mark where no native renderer is installed: nothing failed here.
    expect(choose({ recovering: true, url: 'native' })).toEqual({ kind: 'gl', source: 'default' });
    expect(choose({ recovering: true })).toEqual({ kind: 'gl', source: 'default' });
  });

  it('runs gl in a perf build that forces GL JS (VITE_PERF_MAP gl or none), over any other choice', () => {
    for (const perfMap of ['gl', 'none'])
      expect(choose({ perfMap, nativeAvailable: true, url: 'native' })).toEqual({ kind: 'gl', source: 'perf' });
    expect(choose({ perfMap: 'native', nativeAvailable: true })).toEqual({ kind: 'native', source: 'default' });
  });
});
