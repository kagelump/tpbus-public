import assert from 'node:assert/strict';
import { test } from 'node:test';
import { launchBudgets, launchNight, report, verdict } from './nightly-trend.mjs';

const night = (metrics, date = 'd') => ({ date, metrics });
const budgets = { 'warm.longestFirst4sMs': 400 };

test('launchNight flattens warm and cold medians, dropping nulls', () => {
  assert.deepEqual(launchNight({ warm: { longestFirst4sMs: 300, firstTileAsked: null }, cold: { dataApplied: 900 } }), {
    'warm.longestFirst4sMs': 300,
    'cold.dataApplied': 900,
  });
});

test('launchBudgets names the warm limits as launchNight does', () => {
  assert.deepEqual(launchBudgets({ warm: { blockedMs: 500 }, bundle: { scriptBytes: 1 } }), { 'warm.blockedMs': 500 });
});

test('one night over budget is a warning; two in a row fail', () => {
  const ok = night({ 'warm.longestFirst4sMs': 300 });
  const over = night({ 'warm.longestFirst4sMs': 450 });
  let v = verdict([ok], over, budgets);
  assert.equal(v.failures.length, 0);
  assert.equal(v.warnings[0].kind, 'budget');
  v = verdict([ok, over], over, budgets);
  assert.equal(v.failures[0].metric, 'warm.longestFirst4sMs');
  assert.equal(v.failures[0].kind, 'budget');
});

test('drift: 20 % and 50 ms over the week median, two nights running', () => {
  const week = Array.from({ length: 7 }, () => night({ 'cold.dataApplied': 1000 }));
  // +15 %: neither
  assert.deepEqual(verdict(week, night({ 'cold.dataApplied': 1150 }), {}), { failures: [], warnings: [] });
  // +30 % once: a warning
  const bad = night({ 'cold.dataApplied': 1300 });
  assert.equal(verdict(week, bad, {}).warnings[0].kind, 'drift');
  // twice: a failure
  assert.equal(verdict([...week, bad], bad, {}).failures[0].kind, 'drift');
  // a small metric needs 50 ms, not just 20 %: 100 -> 140 is noise
  const small = Array.from({ length: 7 }, () => night({ 'warm.longestFirst4sMs': 100 }));
  assert.deepEqual(verdict([...small, night({ 'warm.longestFirst4sMs': 140 })], night({ 'warm.longestFirst4sMs': 140 }), {}), {
    failures: [],
    warnings: [],
  });
});

test('a budgeted metric that did not happen is over budget', () => {
  const v = verdict([night({})], night({}), budgets);
  assert.equal(v.failures[0].value, null);
});

test('the report names the failing metric and the week median', () => {
  const week = Array.from({ length: 7 }, () => night({ 'cold.dataApplied': 1000 }));
  const bad = night({ 'cold.dataApplied': 1300 });
  const text = report([...week, bad], { ...bad, cpu: 4, runs: 5 }, {}, verdict([...week, bad], bad, {}));
  assert.match(text, /Failing/);
  assert.match(text, /cold\.dataApplied: 1300 ms/);
});

test('a metric the last week had that is missing tonight is reported; twice fails', () => {
  const had = night({ 'cold.dataApplied': 1000 });
  assert.equal(verdict([had], night({}), {}).warnings[0].kind, 'missing');
  assert.equal(verdict([had, night({})], night({}), {}).failures[0].kind, 'missing');
});

test('a count drifts on a floor of 2, not 50 ms', () => {
  const week = Array.from({ length: 7 }, () => night({ 'warm.longTasks': 5 }));
  assert.equal(verdict(week, night({ 'warm.longTasks': 8 }), {}).warnings[0].kind, 'drift');
});
