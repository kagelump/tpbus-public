import type { MeasurementContext } from '../../src/measurement/context';

export function recordingSink<T>() {
  const records: { record: T; context: MeasurementContext }[] = [];
  return {
    records,
    sink(record: T, context: MeasurementContext) {
      records.push({ record, context });
    },
  };
}

export const measurementTestContext: MeasurementContext = {
  environment: 'test',
  platform: 'ios',
  app_version: '1.1.4',
  app_build: 1010400,
  bundle_version: '1.1.5',
  renderer: 'ios_native',
  renderer_protocol: 1,
};
