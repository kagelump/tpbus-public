import { describe, expect, it, vi } from 'vitest';
import { createObservability, noopObservability, type Observation } from '../src/observability';
import { failureSource, fetchCause, loadCause, namedFailure } from '../src/measurement/failures';
import { measurementTestContext as context, recordingSink } from './support/measurement';

const allow = { allowed: () => true };

describe('observability port', () => {
  it('times asynchronous success and failure without changing the result or transmitting the thrown value', async () => {
    const recording = recordingSink<Observation>();
    let now = 5;
    const diagnostics = createObservability(context, allow, () => now, recording.sink);
    const result = { data: 'private' };
    await expect(
      diagnostics.measure('startup', async () => {
        await Promise.resolve();
        now = 20;
        return result;
      }),
    ).resolves.toBe(result);
    const error = new Error('failed at private URL');
    await expect(
      diagnostics.measure('search_response', async () => {
        await Promise.resolve();
        now = 24;
        throw error;
      }),
    ).rejects.toBe(error);
    expect(recording.records.map(({ record }) => record)).toEqual([
      { kind: 'timing', name: 'startup', duration_ms: 15, outcome: 'ok' },
      { kind: 'timing', name: 'search_response', duration_ms: 4, outcome: 'failed' },
    ]);
  });

  it('accepts only named bounded metrics, and counts an unknown error code as unclassified without sending it', async () => {
    const recording = recordingSink<Observation>();
    const diagnostics = createObservability(context, allow, () => 0, recording.sink);
    diagnostics.metric('feed_age_seconds', 1e12);
    diagnostics.metric('feed_age_seconds', NaN);
    diagnostics.metric('feed_age_seconds', -1);
    diagnostics.metric('private_stop_id' as 'feed_age_seconds', 1234);
    diagnostics.error('feed_unavailable');
    diagnostics.error('unredacted URL' as 'feed_unavailable');
    await Promise.resolve();
    expect(recording.records.map(({ record }) => record)).toEqual([
      { kind: 'metric', name: 'feed_age_seconds', value: 86400 },
      { kind: 'error', code: 'feed_unavailable' },
      { kind: 'error', code: 'unclassified', cause: 'other' },
    ]);
    expect(JSON.stringify(recording.records)).not.toContain('unredacted');
  });

  it('skips timing when disabled and preserves feature results if the clock or policy fails', async () => {
    const recording = recordingSink<Observation>();
    const clock = vi.fn(() => {
      throw new Error('clock failed');
    });
    const disabled = createObservability(context, { allowed: () => false }, clock, recording.sink);
    const brokenPolicy = createObservability(
      context,
      {
        allowed: () => {
          throw new Error('policy failed');
        },
      },
      clock,
      recording.sink,
    );
    const enabled = createObservability(context, allow, clock, recording.sink);
    const work = async () => 42;
    await expect(disabled.measure('startup', work)).resolves.toBe(42);
    await expect(brokenPolicy.measure('startup', work)).resolves.toBe(42);
    await expect(noopObservability.measure('startup', work)).resolves.toBe(42);
    expect(clock).not.toHaveBeenCalled();
    await expect(enabled.measure('startup', work)).resolves.toBe(42);
    expect(recording.records).toEqual([]);
  });
});

describe('failure causes and sources', () => {
  it('reads a bounded cause from a failed download, never sending its text', () => {
    expect(
      [
        new Error('HTTP 429'),
        new DOMException('signal timed out', 'TimeoutError'),
        new Error('tc: HTTP 503'),
        new TypeError('Failed to fetch'),
        new SyntaxError('Unexpected token < in JSON'),
        'something else',
      ].map(fetchCause),
    ).toEqual(['rate_limited', 'timeout', 'http', 'offline', 'payload', 'other']);
    expect([new Error('gov.NWT.addresses.tar: HTTP 404'), new SyntaxError('bad JSON'), null].map(loadCause)).toEqual([
      'fetch',
      'payload',
      'other',
    ]);
  });

  it('keeps a known source and counts anything else as other', () => {
    expect(['tpe', 'tb', 'walk', 'mars', undefined, 3].map(failureSource)).toEqual(['tpe', 'tb', 'walk', 'other', 'other', 'other']);
    expect(namedFailure('feed', new Error('HTTP 502'), 'hz')).toEqual(['feed_unavailable', 'http', 'hz']);
    expect(namedFailure('data', new TypeError('Failed to fetch'), 'places')).toEqual(['static_data_failed', 'fetch', 'places']);
  });
});
