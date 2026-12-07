import { describe, expect, it } from 'vitest';
import { locationNeedsSend } from '../src/presentation/location-channel';
import type { LocationPresentation } from '../src/renderer-api';

const loc = (o: Partial<LocationPresentation>): LocationPresentation =>
  ({ source: 'device', visibility: 'visible', coordinate: [121.5, 25.05], ...o }) as LocationPresentation;

describe('locationNeedsSend', () => {
  it('the first location always goes', () => {
    expect(locationNeedsSend(null, loc({}))).toBe(true);
  });
  it('a device fix of the same kind does not', () => {
    expect(locationNeedsSend(loc({}), loc({ coordinate: [121.6, 25.1] }))).toBe(false);
    expect(locationNeedsSend(loc({ showHeading: false }), loc({}))).toBe(false);
  });
  it('a change of kind goes', () => {
    expect(locationNeedsSend(loc({}), loc({ visibility: 'hidden' }))).toBe(true);
    expect(locationNeedsSend(loc({}), loc({ showHeading: true }))).toBe(true);
    expect(locationNeedsSend(loc({ source: 'estimatedJourney' }), loc({}))).toBe(true);
  });
  it('every change of a journey estimate goes', () => {
    expect(locationNeedsSend(loc({ source: 'estimatedJourney' }), loc({ source: 'estimatedJourney' }))).toBe(true);
  });
});
