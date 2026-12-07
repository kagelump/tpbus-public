import { describe, expect, it, vi } from 'vitest';
import { assertReportChannel } from '../src/adapters/report-integrity';

const { releaseInfo } = vi.hoisted(() => ({ releaseInfo: vi.fn() }));
vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => true, isPluginAvailable: () => true },
  registerPlugin: () => ({ releaseInfo }),
}));

describe('Firebase debug builds', () => {
  it('only allow the real QA origin and QA channel together', async () => {
    releaseInfo.mockResolvedValue({ qa_debug: true });
    const qa = 'https://support-qa.hinoka.org/support/v1/reports';
    await expect(assertReportChannel('qa', qa)).resolves.toBeUndefined();
    await expect(assertReportChannel('production', qa)).rejects.toThrow('QA support build');
    await expect(assertReportChannel('qa', 'https://tpbus.hinoka.org/support/v1/reports')).rejects.toThrow('QA support build');
    await expect(assertReportChannel('qa', 'https://support-qa.hinoka.org.attacker.example/support/v1/reports')).rejects.toThrow(
      'QA support build',
    );
  });

  it('leaves an ordinary build on its configured reporting origin', async () => {
    releaseInfo.mockResolvedValue({ qa_debug: false });
    await expect(assertReportChannel('production', 'https://tpbus.hinoka.org/support/v1/reports')).resolves.toBeUndefined();
  });
});
