// measurement/startup-state `rendererStartup.onFailed`: the app root reports each time the map renderer goes down (renderer_failed).
import { afterEach, describe, expect, it } from 'vitest';
import { rendererStartup } from '../src/measurement/startup-state';

describe('renderer failure report', () => {
  afterEach(() => {
    rendererStartup.state(true, { phase: 'ready', basemap: 'usable' });
    rendererStartup.onFailed = null;
  });

  it('reports once per failure, not on every status while down', () => {
    let reports = 0;
    rendererStartup.onFailed = () => void reports++;
    rendererStartup.state(true, { phase: 'ready', basemap: 'usable' });
    rendererStartup.state(true, { phase: 'failed', basemap: 'unavailable' });
    rendererStartup.state(true, { phase: 'failed', basemap: 'unavailable' });
    expect(reports).toBe(1);
    rendererStartup.state(true, { phase: 'ready', basemap: 'usable' }); // replaced
    rendererStartup.state(false, null, true); // the replacement failed too
    expect(reports).toBe(2);
  });
});
