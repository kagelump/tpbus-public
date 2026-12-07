import { describe, expect, it } from 'vitest';
import { allowsProductionTelemetry } from '../src/measurement/rollout-policy';

const signals = ['analytics', 'diagnostics', 'feedback_link'] as const;
const grant = JSON.stringify({ revision: 2, collection: 'granted' });
const deny = JSON.stringify({ revision: 2, collection: 'denied' });
const eligibility = {
  environment: 'production',
  platform: 'ios',
  ready: { analytics: true, diagnostics: true, feedback_link: true },
  savedChoices: grant,
} as const;
const proposed = {
  revision: 2,
  taiwan: {
    ios: { choice: 'opt_in', signals },
    android: { choice: 'opt_out', signals: ['analytics', 'diagnostics'] },
  },
} as const;

describe('production telemetry and feedback linkage', () => {
  it('ships disabled even with affirmative consent and configured vendors', () => {
    for (const signal of signals) expect(allowsProductionTelemetry(signal, eligibility)).toBe(false);
  });

  it('requires affirmative consent in opt-in markets and one withdrawal turns off all linkage', () => {
    for (const signal of signals) {
      expect(allowsProductionTelemetry(signal, eligibility, proposed)).toBe(true);
      expect(allowsProductionTelemetry(signal, { ...eligibility, savedChoices: null }, proposed)).toBe(false);
      expect(allowsProductionTelemetry(signal, { ...eligibility, savedChoices: deny }, proposed)).toBe(false);
    }
    expect(allowsProductionTelemetry('analytics', { ...eligibility, ready: { diagnostics: true } }, proposed)).toBe(false);
  });

  it('defaults on only in expressly approved opt-out markets with confirmed missing choices', () => {
    const android = { ...eligibility, platform: 'android' } as const;
    expect(allowsProductionTelemetry('analytics', { ...android, savedChoices: null }, proposed)).toBe(true);
    expect(allowsProductionTelemetry('feedback_link', android, proposed)).toBe(false);
    for (const savedChoices of [deny, undefined, 'x', '', 'null', '{}', JSON.stringify({ revision: 1, collection: 'granted' })]) {
      expect(allowsProductionTelemetry('analytics', { ...android, savedChoices }, proposed)).toBe(false);
    }
  });

  it('disables collection outside production and on platforms without an approved entry', () => {
    expect(allowsProductionTelemetry('analytics', { ...eligibility, platform: 'web' }, proposed)).toBe(false);
    for (const environment of ['beta', 'development', 'test'] as const) {
      expect(allowsProductionTelemetry('analytics', { ...eligibility, environment }, proposed)).toBe(false);
    }
  });
});
