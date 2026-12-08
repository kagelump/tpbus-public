// The L3 kernel (src/app/kernel.ts) on the app's `?fixture` files (public/fixtures/*.json), read from disk once per test file.
import { readFileSync } from 'node:fs';
import { createKernel, createKernelUnloaded, type Kernel, type KernelFixtures, type KernelOptions } from '../../src/app/kernel';

/** The options besides the data. */
type Extra = Pick<KernelOptions, 'start' | 'lang'>;

const read = (name: string): unknown => JSON.parse(readFileSync(new URL(`../../public/fixtures/${name}.json`, import.meta.url), 'utf8'));
let cached: KernelFixtures | null = null;
/** The four fixture files, as the kernel's FakeHttp serves them. */
export function kernelFixtures(): KernelFixtures {
  cached ??= {
    GetStopLocation: read('GetStopLocation'),
    GetStop: read('GetStop'),
    GetRoute: read('GetRoute'),
    GetEstimateTime: read('GetEstimateTime'),
  };
  return cached;
}

export const fixtureKernel = (o: Extra = {}): Promise<Kernel> => createKernel({ fixtures: kernelFixtures(), ...o });
export const unloadedFixtureKernel = (o: Extra = {}): Kernel => createKernelUnloaded({ fixtures: kernelFixtures(), ...o });

/** The fixture's ETA file's URL pattern (a test fails or hangs it with `k.http`). */
export const ETA = /fixtures\/GetEstimateTime\.json$/;
