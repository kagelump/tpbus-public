// The journey planner's marks on the GL JS map (contract §22): what is drawn, and when the map shows the trip's stops only.
import { describe, expect, it } from 'vitest';
import { planMarkFeatures } from '../src/backends/gl-js/plan-marks-layer';
import { isPlanHighlight, tripOpen, type SemanticHighlight } from '../src/renderer-api';

const mark = (kind: SemanticHighlight['kind'], more: Partial<SemanticHighlight> = {}): SemanticHighlight => ({
  id: kind,
  kind,
  points: [[121.5, 25]],
  ...more,
});

describe('the trip on the map', () => {
  it('is open with a line of it, or with both its ends', () => {
    expect(tripOpen([])).toBe(false);
    expect(tripOpen([mark('planLeg')])).toBe(true);
    expect(tripOpen([mark('planStart', { selected: false }), mark('planDestination')])).toBe(true);
  });
  it('is not open with one end chosen, or with highlights of a stop view', () => {
    expect(tripOpen([mark('planDestination')])).toBe(false);
    expect(tripOpen([mark('planStart')])).toBe(false);
    expect(tripOpen([mark('lane'), mark('approach')])).toBe(false);
    expect([mark('lane'), mark('planStop')].map(isPlanHighlight)).toEqual([false, true]);
  });
  it("draws each mark as a point in its ride's colour, and neither the lines nor a start at the rider's own location", () => {
    const drawn = planMarkFeatures(
      [
        mark('planLeg'),
        mark('planStop', { label: 'City Hall', colour: '#0070bd' }),
        mark('planStart', { selected: false }),
        mark('planDestination'),
      ],
      h => h.colour ?? '#000000',
    );
    expect(drawn.features.map(f => [f.properties!.kind, f.properties!.label, f.properties!.color])).toEqual([
      ['planStop', 'City Hall', '#0070bd'],
      ['planDestination', '', '#000000'],
    ]);
    expect(planMarkFeatures([mark('planStart', { selected: true })], () => '').features).toHaveLength(1);
  });
});
