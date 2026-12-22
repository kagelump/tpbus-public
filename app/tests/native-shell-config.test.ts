import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const list = (plist: string, key: string) => {
  const array = plist.split(`<key>${key}</key>`)[1]?.split('</array>')[0] ?? '';
  return [...array.matchAll(/<string>UIInterfaceOrientation(\w+)<\/string>/g)].map(m => m[1]);
};

describe('the native shells and the screen', () => {
  it('holds iPhones in portrait and lets iPads rotate', () => {
    const plist = readFileSync('ios/App/App/Info.plist', 'utf8');
    expect(list(plist, 'UISupportedInterfaceOrientations')).toEqual(['Portrait']);
    expect(list(plist, 'UISupportedInterfaceOrientations~ipad')).toHaveLength(4);
  });

  it('keeps the Android app open when the text size, display size, fold or orientation changes', () => {
    const manifest = readFileSync('android/app/src/main/AndroidManifest.xml', 'utf8');
    const handled = /android:configChanges="([^"]+)"/.exec(manifest)?.[1]?.split('|');
    expect(handled).toEqual(
      expect.arrayContaining(['fontScale', 'density', 'orientation', 'screenSize', 'smallestScreenSize', 'screenLayout', 'colorMode']),
    );
    expect(manifest).not.toContain('screenOrientation'); // it would hold tablets too; ScreenPolicy.kt decides at run time
  });
});
