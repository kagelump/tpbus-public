import { Capacitor, registerPlugin } from '@capacitor/core';

interface SupportIntegrityPlugin {
  limitedUseToken(): Promise<{ token: string }>;
  releaseInfo(): Promise<{ app_version: string; app_build: number; qa_debug?: boolean }>;
}
const integrity = registerPlugin<SupportIntegrityPlugin>('SupportIntegrity');
export const hasSupportIntegrity = () => Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('SupportIntegrity');
export const reportIntegrityToken = async () => (hasSupportIntegrity() ? (await integrity.limitedUseToken()).token : undefined);
export const reportReleaseInfo = async () => (hasSupportIntegrity() ? integrity.releaseInfo() : undefined);
export function supportEndpoint(raw: unknown, channel: unknown) {
  if (!hasSupportIntegrity() || (channel !== 'qa' && channel !== 'production') || typeof raw !== 'string') return undefined;
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' && u.pathname === '/support/v1/reports' && !u.search && !u.hash && !u.username && !u.password
      ? u.href
      : undefined;
  } catch {
    return undefined;
  }
}

export function supportPlatform() {
  const platform = Capacitor.getPlatform();
  return platform === 'ios' || platform === 'android' ? platform : 'web';
}

export function supportPrivacyUrl(value: unknown) {
  if (typeof value !== 'string') return undefined;
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash) return url.href;
  } catch {
    /* No approved notice configured. */
  }
  return undefined;
}

// Separate host for QA debug builds; the channel label alone cannot authorize an endpoint.
const qaReportOrigin = 'https://support-qa.hinoka.org';

export async function assertReportChannel(channel: unknown, endpoint: string) {
  if ((await reportReleaseInfo())?.qa_debug !== true) return;
  if (channel !== 'qa' || new URL(endpoint).origin !== qaReportOrigin) throw new Error('QA support build');
}
