import { describe, expect, it } from 'vitest';
import { iconStyleFor } from '../src/ui/platform-look';

describe('platform icon style', () => {
  it('follows the app platform, and on the web the device', () => {
    expect(iconStyleFor('ios', 'anything')).toBe('ios');
    expect(iconStyleFor('android', 'Mozilla/5.0 (iPhone)')).toBe('material');
    expect(iconStyleFor('web', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)')).toBe('ios');
    expect(iconStyleFor('web', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)')).toBe('ios');
    expect(iconStyleFor('web', 'Mozilla/5.0 (Linux; Android 15; Pixel 9)')).toBe('material');
    expect(iconStyleFor('web', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)')).toBe('material');
  });
});
