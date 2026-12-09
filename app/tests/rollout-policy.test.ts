import { describe, expect, it } from 'vitest';
import { allowsProductionTelemetry } from '../src/measurement/rollout-policy';

const signals = ['analytics', 'diagnostics', 'feedback_link'] as const;
const grant = JSON.stringify({ revision: 2, collection: 'granted' });
const deny = JSON.stringify({ revision: 2, collection: 'denied' });
const eligibility = {
  environment: 'production',
  platform: 'ios',
  ready: { analytics: true, diagnostics: true, feedback_link: true },
  savedChoices: null,
} as const;

describe('production telemetry and feedback linkage', () => {
  it('is on by default for every signal the build is set up for, on both platforms', () => {
    for (const platform of ['ios', 'android'] as const)
      for (const signal of signals) {
        expect(allowsProductionTelemetry(signal, { ...eligibility, platform })).toBe(true);
        expect(allowsProductionTelemetry(signal, { ...eligibility, platform, savedChoices: grant })).toBe(true);
      }
  });

  it('sends nothing for a signal the build was not set up for, whatever the choice', () => {
    for (const savedChoices of [null, grant])
      expect(allowsProductionTelemetry('analytics', { ...eligibility, ready: { diagnostics: true }, savedChoices })).toBe(false);
  });

  it('one off turns off all signals, and an unreadable or out-of-date record never counts as on', () => {
    for (const signal of signals) expect(allowsProductionTelemetry(signal, { ...eligibility, savedChoices: deny })).toBe(false);
    for (const savedChoices of [undefined, 'x', '', 'null', '{}', JSON.stringify({ revision: 1, collection: 'granted' })])
      expect(allowsProductionTelemetry('analytics', { ...eligibility, savedChoices })).toBe(false);
  });

  it('sends nothing outside a production build or from a headless host', () => {
    expect(allowsProductionTelemetry('analytics', { ...eligibility, platform: 'headless' })).toBe(false);
    for (const environment of ['beta', 'development', 'test'] as const)
      expect(allowsProductionTelemetry('analytics', { ...eligibility, environment })).toBe(false);
  });
});
