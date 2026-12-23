import { describe, expect, it } from 'vitest';
import { launchStep, LAUNCH_FRESH_MS, LAUNCH_REFINE_MS, LAUNCH_START } from '../src/core/launch';

const now = 1_000_000,
  here = { lat: 25.033, lon: 121.5654 };
const preview = (fix: Parameters<typeof launchStep>[1], state = LAUNCH_START, at = now) => {
  const step = launchStep(state, fix, at);
  if (step.kind !== 'preview') throw new Error(`expected preview, got ${step.kind}`);
  return step.state;
};

describe('launch centring on progressively better fixes', () => {
  it('settles at once on an accurate, recent fix', () => {
    expect(launchStep(LAUNCH_START, { ...here, accuracy: 20, takenAt: now - 5000 }, now).kind).toBe('settle');
    expect(launchStep(LAUNCH_START, { ...here, accuracy: null }, now).kind).toBe('settle');
  });
  it('shows a coarse fix without settling on it', () => {
    expect(preview({ ...here, accuracy: 900 })).toEqual({ centred: here, deadline: now + LAUNCH_REFINE_MS });
  });
  it('shows a stale cached fix without settling on it, however accurate it claims to be', () => {
    expect(launchStep(LAUNCH_START, { ...here, accuracy: 10, takenAt: now - LAUNCH_FRESH_MS - 1 }, now).kind).toBe('preview');
  });
  it('moves again only when a rough fix has moved noticeably, then settles on a good one', () => {
    const state = preview({ ...here, accuracy: 900 });
    expect(launchStep(state, { lat: here.lat + 0.0001, lon: here.lon, accuracy: 800 }, now + 1000).kind).toBe('wait');
    const moved = preview({ lat: here.lat + 0.005, lon: here.lon, accuracy: 400 }, state, now + 2000);
    expect(moved.deadline).toBe(state.deadline);
    expect(launchStep(moved, { ...here, accuracy: 15, takenAt: now + 3000 }, now + 3000).kind).toBe('settle');
  });
  it('stops moving the map when refinement comes too late', () => {
    const state = preview({ ...here, accuracy: 900 });
    expect(launchStep(state, { ...here, accuracy: 15 }, now + LAUNCH_REFINE_MS + 1).kind).toBe('expire');
  });
  it('too late to refine, still goes where a fix far from what is shown says, and refines there', () => {
    const state = preview({ ...here, accuracy: 900 }),
      late = now + LAUNCH_REFINE_MS + 1,
      far = { lat: 24.162, lon: 120.6483 };
    expect(launchStep(state, { ...far, accuracy: 15, takenAt: late }, late).kind).toBe('settle');
    expect(preview({ ...far, accuracy: 900 }, state, late)).toEqual({ centred: far, deadline: late + LAUNCH_REFINE_MS });
    // about 3 km off, by a fix no better than that: not evidence of being elsewhere
    expect(launchStep(state, { lat: here.lat + 0.027, lon: here.lon, accuracy: 2000, takenAt: late }, late).kind).toBe('expire');
  });
  it('an old position arriving late neither moves the map nor ends the wait for a real one', () => {
    const state = preview({ ...here, accuracy: 900 }),
      late = now + LAUNCH_REFINE_MS + 1;
    expect(launchStep(state, { ...here, accuracy: 15, takenAt: now - 60_000 }, late).kind).toBe('wait');
    expect(launchStep(state, { ...here, accuracy: 15, saved: true }, late).kind).toBe('wait');
  });
  it('never settles on the position saved at the last launch, however recent and accurate', () => {
    expect(launchStep(LAUNCH_START, { ...here, accuracy: 10, takenAt: now - 1000, saved: true }, now).kind).toBe('preview');
  });
  it('still settles on a first fix that arrives late, when nothing has moved the map yet', () => {
    expect(launchStep(LAUNCH_START, { ...here, accuracy: 15 }, now + 10 * LAUNCH_REFINE_MS).kind).toBe('settle');
  });
});
