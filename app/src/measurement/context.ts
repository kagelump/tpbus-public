export interface MeasurementContext {
  readonly environment: 'production' | 'beta' | 'development' | 'test';
  readonly platform: 'web' | 'ios' | 'android' | 'headless';
  /** Version of the running JS bundle, whether bundled with the binary or delivered OTA. */
  readonly bundle_version: string;
  readonly app_version?: string;
  readonly app_build?: number;
  readonly renderer?: 'gl_js' | 'ios_native' | 'android_native';
  readonly renderer_protocol?: number;
}

const version = (value: unknown): value is string => typeof value === 'string' && /^\d{1,9}\.\d{1,9}\.\d{1,9}$/.test(value);
const positiveInt = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;

/** Project trusted build metadata onto an explicit allowlist; never copy arbitrary host fields. */
export function measurementContext(input: MeasurementContext): MeasurementContext | null {
  const { platform, environment, bundle_version, app_version, app_build, renderer, renderer_protocol } = input;
  if (platform !== 'web' && platform !== 'ios' && platform !== 'android' && platform !== 'headless') return null;
  if (environment !== 'production' && environment !== 'beta' && environment !== 'development' && environment !== 'test') return null;
  if (!version(bundle_version)) return null;
  return Object.freeze({
    platform,
    environment,
    bundle_version,
    ...(version(app_version) ? { app_version } : {}),
    ...(positiveInt(app_build) ? { app_build } : {}),
    ...(renderer === 'gl_js' || renderer === 'ios_native' || renderer === 'android_native' ? { renderer } : {}),
    ...(positiveInt(renderer_protocol) ? { renderer_protocol } : {}),
  });
}
