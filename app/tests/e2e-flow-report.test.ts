import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  failureLine,
  flowStatus,
  markdown,
  markdownFile,
  notRunReasons,
  NOT_RUN_EXIT,
  parseRetries,
  summarize,
  summaryText,
  // @ts-expect-error The standalone Node e2e runner is plain JavaScript.
} from '../e2e/flow-report.mjs';

const pass = (seconds = 10) => ({ ok: true, seconds });
const fail = (seconds = 20, why = 'page.waitForFunction: Timeout 20000ms exceeded.') => ({ ok: false, seconds, why });

describe('e2e flow report', () => {
  it('parses --retries, defaulting to none and rejecting anything but a whole number', () => {
    expect(parseRetries([])).toBe(0);
    expect(parseRetries(['--shard=1/6', '--retries=1'])).toBe(1);
    expect(parseRetries(['--retries=0'])).toBe(0);
    for (const bad of ['--retries', '--retries=', '--retries=-1', '--retries=1.5', '--retries=a', '--retries1'])
      expect(() => parseRetries([bad])).toThrow(/--retries/);
  });

  it('is pass only on the first attempt, flaky when a retry passed, fail when none did', () => {
    expect(flowStatus([pass()])).toBe('pass');
    expect(flowStatus([fail(), pass()])).toBe('flaky');
    expect(flowStatus([fail(), fail(), pass()])).toBe('flaky');
    expect(flowStatus([fail()])).toBe('fail');
    expect(flowStatus([fail(), fail()])).toBe('fail');
    expect(() => flowStatus([])).toThrow();
  });

  it('summarizes statuses, counts and attempt times, with skipped flows and their reasons', () => {
    const summary = summarize(
      [
        { name: 'smoke', attempts: [pass(5.04)] },
        { name: 'smart-follow', attempts: [fail(59.04), pass(38.02)] },
        { name: 'issue35', attempts: [fail(80), fail(81)] },
      ],
      [{ name: 'camera-settle', reason: 'needs app/public/geo/signal-state.json' }],
      { shard: '2/6', retries: 1 },
    );
    expect(summary.shard).toBe('2/6');
    expect(summary.retries).toBe(1);
    expect(summary.counts).toEqual({ pass: 1, partial: 0, flaky: 1, fail: 1, interrupted: 0, skipped: 1 });
    expect(summary.flows).toEqual([
      { name: 'smoke', status: 'pass', seconds: 5, attempts: [{ ok: true, seconds: 5 }] },
      {
        name: 'smart-follow',
        status: 'flaky',
        seconds: 97.1,
        attempts: [
          { ok: false, seconds: 59, why: 'page.waitForFunction: Timeout 20000ms exceeded.' },
          { ok: true, seconds: 38 },
        ],
      },
      expect.objectContaining({ name: 'issue35', status: 'fail', seconds: 161 }),
      { name: 'camera-settle', status: 'skipped', reason: 'needs app/public/geo/signal-state.json' },
    ]);
  });

  it('never reports a flaky run as all passed', () => {
    const flaky = summarize(
      [
        { name: 'a', attempts: [pass()] },
        { name: 'b', attempts: [fail(), pass()] },
      ],
      [],
    );
    const text = summaryText(flaky);
    expect(text).not.toMatch(/all \d+ flows passed/);
    expect(text).toContain('1/2 flows FLAKY (failed, then passed on a retry): b');
    expect(text).toContain('1/2 flows passed on the first attempt');
    expect(summaryText(summarize([{ name: 'a', attempts: [pass()] }], [{ name: 's', reason: 'r' }]))).toBe(
      'all 1 flows passed\n1 skipped: s (r)',
    );
    const failed = summaryText(
      summarize(
        [
          { name: 'a', attempts: [fail()] },
          { name: 'b', attempts: [fail(), pass()] },
        ],
        [],
      ),
    );
    expect(failed.split('\n')).toEqual(['1/2 flows failed: a', '1/2 flows FLAKY (failed, then passed on a retry): b']);
  });

  it('tables the failed, flaky and skipped flows for the CI job summary, failures first', () => {
    const md = markdown(
      summarize(
        [
          { name: 'ok-flow', attempts: [pass()] },
          { name: 'flaky-flow', attempts: [fail(3, 'AssertionError: a | b'), pass(2)] },
          { name: 'bad-flow', attempts: [fail(4, 'timed out after 360s'), fail(5, 'timed out after 360s')] },
        ],
        [{ name: 'skipped-flow', reason: 'needs app/public/map' }],
      ),
      'shard 3/6',
    );
    const lines: string[] = md.split('\n');
    expect(lines[0]).toBe('### shard 3/6');
    expect(md).toContain('1 passed on the first attempt, 0 partial, 1 flaky, 1 failed, 1 skipped (of 4).');
    const rows = lines.filter((l: string) => l.startsWith('| ') && !l.startsWith('| flow') && !l.startsWith('| ---'));
    expect(rows).toEqual([
      '| bad-flow | ❌ fail | 9s | attempt 1: failed (timed out after 360s); attempt 2: failed (timed out after 360s) |',
      '| flaky-flow | ⚠️ flaky | 5s | attempt 1: failed (AssertionError: a \\| b); attempt 2: passed |',
      '| skipped-flow | ⏭️ skipped |  | needs app/public/map |',
    ]);
    expect(md).not.toContain('ok-flow');
  });

  it("reads a flow's not-run lines, and never reports a pass with checks not run as all passed", () => {
    expect(NOT_RUN_EXIT).toBe(77);
    expect(notRunReasons('ok: a\n  not-run: the countdown check needs signal data  \nnot-run:\nsaid not-run: x\nnot-run: b\n')).toEqual([
      'the countdown check needs signal data',
      'b',
    ]);
    expect(notRunReasons('ok: all checks ran')).toEqual([]);
    const summary = summarize(
      [
        { name: 'a', attempts: [pass()], notRun: [] },
        { name: 'b', attempts: [pass(4)], notRun: ['the countdown check needs signal data'] },
        { name: 'c', attempts: [fail()], notRun: ['ignored: it failed'] },
      ],
      [{ name: 'd', reason: 'no Chinese base map labels drawn' }],
    );
    expect(summary.counts).toEqual({ pass: 1, partial: 1, flaky: 0, fail: 1, interrupted: 0, skipped: 1 });
    expect(summary.flows[1]).toEqual({
      name: 'b',
      status: 'partial',
      seconds: 4,
      attempts: [{ ok: true, seconds: 4 }],
      notRun: ['the countdown check needs signal data'],
    });
    expect(summary.flows[2]).not.toHaveProperty('notRun');
    expect(summaryText(summary).split('\n')).toEqual([
      '1/3 flows failed: c',
      '1/3 flows PARTIAL (passed, with checks not run): b (the countdown check needs signal data)',
      '1/3 flows passed on the first attempt',
      '1 skipped: d (no Chinese base map labels drawn)',
    ]);
    const only = summaryText(summarize([{ name: 'b', attempts: [pass()], notRun: ['x'] }], []));
    expect(only).not.toMatch(/all \d+ flows passed/);
    const flaky = summarize([{ name: 'e', attempts: [fail(2, 'Error: x'), pass(3)], notRun: ['y'] }], []);
    expect(summaryText(flaky)).toBe('1/1 flows FLAKY (failed, then passed on a retry): e (not run: y)');
    expect(markdown(flaky)).toContain('| e | ⚠️ flaky | 5s | attempt 1: failed (Error: x); attempt 2: passed; not run: y |');
    const md = markdown(summary);
    expect(md).toContain('1 passed on the first attempt, 1 partial, 0 flaky, 1 failed, 1 skipped (of 4).');
    expect(md).toContain('| b | ◐ partial | 4s | not run: the countdown check needs signal data |');
  });

  it('marks the flow a cancelled run was in the middle of as interrupted, never failed or passed', () => {
    const summary = summarize(
      [
        { name: 'a', attempts: [pass()] },
        { name: 'b', attempts: [fail()], interrupted: true },
      ],
      [],
      { error: 'interrupted (SIGTERM) after 1 of 3 flows' },
    );
    expect(summary.counts).toEqual({ pass: 1, partial: 0, flaky: 0, fail: 0, interrupted: 1, skipped: 0 });
    expect(summary.flows[1]).toMatchObject({ name: 'b', status: 'interrupted', attempts: [{ ok: false }] });
    expect(summaryText(summary)).toBe('1 interrupted: b\n1/2 flows passed on the first attempt');
    const md = markdown(summary);
    expect(md).toContain('1 passed on the first attempt, 0 partial, 0 flaky, 0 failed, 1 interrupted, 0 skipped (of 2).');
    expect(md).toContain('| b | ⏹️ interrupted |');
  });

  it('reads a summary file: missing says no summary, corrupt says unreadable, never throws', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-report-'));
    try {
      expect(markdownFile(path.join(dir, 'none.json'), 'shard 2/6')).toMatch(/^### shard 2\/6\n\nNo summary/);
      fs.writeFileSync(path.join(dir, 'cut.json'), '{"counts": {"pass"');
      expect(markdownFile(path.join(dir, 'cut.json'), 'shard 2/6')).toMatch(/^### shard 2\/6\n\nThe summary is unreadable \(/);
      fs.writeFileSync(path.join(dir, 'ok.json'), JSON.stringify(summarize([{ name: 'a', attempts: [pass()] }], [])));
      expect(markdownFile(path.join(dir, 'ok.json'), 'shard 2/6')).toContain('1 passed on the first attempt');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('says so when the run ended early or wrote no summary', () => {
    expect(markdown(null, 'shard 1/6')).toMatch(/^### shard 1\/6\n\nNo summary/);
    const early = markdown(summarize([], [], { error: 'dev server did not start on http://127.0.0.1:5299' }));
    expect(early).toContain('**The run ended early:** dev server did not start');
    expect(early).toContain('0 passed on the first attempt, 0 partial, 0 flaky, 0 failed, 0 skipped (of 0).');
  });

  it('picks the line of a failed flow that says what went wrong', () => {
    const out = [
      '{"smart":{}}',
      'node:internal/modules/run_main:123',
      '    triggerUncaughtException(',
      '',
      'page.waitForFunction: Timeout 20000ms exceeded.',
      '    at wait (app/e2e/smart-follow.mjs:32:51)',
    ].join('\n');
    expect(failureLine(out)).toBe('page.waitForFunction: Timeout 20000ms exceeded.');
    expect(failureLine('x\nAssertionError [ERR_ASSERTION]: the camera holds\n+ actual')).toBe(
      'AssertionError [ERR_ASSERTION]: the camera holds',
    );
    expect(failureLine(`Error: ${'x'.repeat(300)}`)).toHaveLength(160);
    expect(failureLine('nothing useful')).toBeUndefined();
    // a tolerated error logged earlier is not what ended the flow
    expect(failureLine('Error: tile fetch failed (expected)\nok\npage.waitForFunction: Timeout 20000ms exceeded.\n    at x')).toBe(
      'page.waitForFunction: Timeout 20000ms exceeded.',
    );
  });
});
