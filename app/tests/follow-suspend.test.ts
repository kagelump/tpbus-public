import { describe, expect, it } from 'vitest';
import {
  NO_SUSPEND,
  RESUME_WAIT_MS,
  resumeVerdict,
  suspendFollow,
  suspendOnInput,
  suspendOnRouteMount,
  suspendSummary,
  type FollowMemo,
} from '../src/features/follow/model';

const ride: FollowMemo & { paused: boolean } = {
  routeId: 'tpe:307',
  direction: 0,
  vehicle: 'tpe:KKA-1234',
  zoomOffset: 0.7,
  detent: 'half',
  paused: true,
};
const memo: FollowMemo = { routeId: 'tpe:307', direction: 0, vehicle: 'tpe:KKA-1234', zoomOffset: 0.7, detent: 'half' };
const held = suspendFollow(ride);
const T = 1000;
const armed = suspendOnRouteMount(held, { reason: 'back', routeId: 'tpe:307', direction: 0 }, T);

describe('follow view suspend', () => {
  it('keeps only the memo fields', () => expect(held).toEqual({ kind: 'held', memo }));

  it.each<[Parameters<typeof suspendOnRouteMount>[1], string]>([
    [{ reason: 'back', routeId: 'tpe:307', direction: 0 }, 'armed'],
    [{ reason: 'back', routeId: 'tpe:307', direction: 1 }, 'none'],
    [{ reason: 'back', routeId: 'tpe:308', direction: 0 }, 'none'],
    [{ reason: 'navigate', routeId: 'tpe:307', direction: 0 }, 'none'],
    [{ reason: 'refresh', routeId: 'tpe:307', direction: 0 }, 'none'],
    [{ reason: 'direction', routeId: 'tpe:307', direction: 0 }, 'none'],
    [{ reason: 'close', routeId: 'tpe:307', direction: 0 }, 'none'],
  ])('a route mount %o leaves it %s', (mount, kind) => expect(suspendOnRouteMount(held, mount, T).kind).toBe(kind));

  it('arms with a deadline, and a second mount drops it', () => {
    expect(armed).toEqual({ kind: 'armed', memo, until: T + RESUME_WAIT_MS });
    expect(suspendOnRouteMount(armed, { reason: 'back', routeId: 'tpe:307', direction: 0 }, T)).toBe(NO_SUSPEND);
  });

  it.each<[string, Parameters<typeof resumeVerdict>[1], FollowMemo | null, 'armed' | 'none']>([
    ['the same bus, drawn', { next: 'tpe:KKA-1234', drawn: true, now: T + 10 }, memo, 'none'],
    ['another bus next', { next: 'tpe:OTHER', drawn: true, now: T + 10 }, null, 'none'],
    ['no bus next, ours drawn', { next: undefined, drawn: true, now: T + 10 }, null, 'none'],
    ['nothing named, ours not drawn yet', { next: undefined, drawn: false, now: T + 10 }, null, 'armed'],
    ['ours named but not drawn yet', { next: 'tpe:KKA-1234', drawn: false, now: T + 10 }, memo, 'none'],
    ['another named, ours not drawn', { next: 'tpe:OTHER', drawn: false, now: T + 10 }, null, 'none'],
    ['past the deadline', { next: 'tpe:KKA-1234', drawn: true, now: T + RESUME_WAIT_MS + 1 }, null, 'none'],
  ])('armed, %s', (_, at, resume, kind) => {
    const v = resumeVerdict(armed, at);
    expect(v.resume).toEqual(resume);
    expect(v.state.kind).toBe(kind);
  });

  it('does nothing unless armed', () => {
    const at = { next: 'tpe:KKA-1234' as const, drawn: true, now: T };
    expect(resumeVerdict(held, at)).toEqual({ resume: null, state: held });
    expect(resumeVerdict(NO_SUSPEND, at)).toEqual({ resume: null, state: NO_SUSPEND });
  });

  it('input drops an armed memo, not a held one', () => {
    expect(suspendOnInput(armed)).toBe(NO_SUSPEND);
    expect(suspendOnInput(held)).toBe(held);
  });

  it('summarises without the vehicle', () => {
    expect(suspendSummary(held)).toEqual({ state: 'held', routeId: 'tpe:307', direction: 0 });
    expect(suspendSummary(armed)).toEqual({ state: 'armed', routeId: 'tpe:307', direction: 0 });
    expect(suspendSummary(NO_SUSPEND)).toBeNull();
  });
});
