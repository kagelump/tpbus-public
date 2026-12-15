// The MRT layer on the native map (contract §21): its source and style layers go into the base style the page compiles for the native
// renderer at each start (compileNativeBaseStyle), since that map takes its style once. The app registers how to make them (the network
// read from the bundle, in the UI language, only where the layer is allowed and switched on); the code that builds them is in the MRT
// chunk, so the launch bundle carries only this hook.

import type { NativeMetroInjector } from '../core/metro-style';
export type { NativeMetroInjector };

let provider: (() => Promise<NativeMetroInjector | null>) | null = null;

/** How the next native style gets its MRT layer (null: none). */
export function provideNativeMetro(fn: (() => Promise<NativeMetroInjector | null>) | null): void {
  provider = fn;
}

/** The injector for the style being compiled now, or null: none registered, not allowed, switched off, unreadable, or not ready within
 *  `timeoutMs` (the map then starts without the MRT layer rather than wait; it has it from its next start). */
export async function nativeMetroInjector(timeoutMs = 1500): Promise<NativeMetroInjector | null> {
  const p = provider;
  if (!p) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([p().catch(() => null), new Promise<null>(r => (timer = setTimeout(() => r(null), timeoutMs)))]);
  } finally {
    clearTimeout(timer);
  }
}
