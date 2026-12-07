import { Capacitor, registerPlugin } from '@capacitor/core';

export interface NativeDiagnosticsStatus {
  /** This binary carries a Sentry DSN. A stock build does not, and can never send. */
  configured: boolean;
  /** The saved choice the next launch starts from. */
  enabled: boolean;
  /** Sentry is running now. */
  running: boolean;
}

interface NativeDiagnosticsBridge {
  status(): Promise<NativeDiagnosticsStatus>;
  setEnabled(options: { enabled: boolean }): Promise<{ running: boolean }>;
  testCrash(): Promise<void>;
}

const plugin = registerPlugin<NativeDiagnosticsBridge>('NativeDiagnostics');

export interface NativeDiagnostics {
  status(): Promise<NativeDiagnosticsStatus | undefined>;
  setEnabled(enabled: boolean): Promise<boolean>;
  /** QA builds only: crashes the app natively. */
  testCrash(): Promise<boolean>;
}

/** Native crash and hang reporting (#430), which the shared switch turns on and off (see NativeDiagnostics.swift / .kt). */
export function createNativeDiagnostics(
  available = () => Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('NativeDiagnostics'),
) {
  // An older binary has no plugin: nothing to configure, nothing to stop.
  return {
    async status() {
      if (!available()) return undefined;
      try {
        return await plugin.status();
      } catch {
        return undefined;
      }
    },
    async setEnabled(enabled: boolean) {
      if (!available()) return false;
      try {
        return (await plugin.setEnabled({ enabled })).running;
      } catch {
        return false;
      }
    },
    async testCrash() {
      if (!available()) return false;
      try {
        await plugin.testCrash();
        return true;
      } catch {
        return false;
      }
    },
  } satisfies NativeDiagnostics;
}
