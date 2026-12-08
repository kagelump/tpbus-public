import {
  legacyLineCodePattern,
  receiptLineCodePattern,
  lineHandoffProofPattern,
  installationRevokeSuffix,
  lineHandoffSuffix,
  lineHandoffVersion,
  record,
  type ReportInput,
  type ReportLineHandoff,
  type ReportReceipt,
} from '../../../shared/report';
import { timeoutSignal } from '../platform/timeout-signal';

export class ReportSendError extends Error {
  constructor(
    readonly status: number,
    readonly code?: string,
  ) {
    super('report submission failed');
  }
}
interface ReportClientDeps {
  endpoint: string;
  token: () => Promise<string | undefined>;
  beforeSend?: () => Promise<void>;
  receiptHandoff?: boolean;
  fetcher?: typeof fetch;
}
export function createReportClient({ endpoint, token, beforeSend, receiptHandoff, fetcher = fetch }: ReportClientDeps) {
  return async (input: ReportInput, retryKey: string): Promise<ReportReceipt> => {
    await beforeSend?.();
    let proof: string | undefined;
    let cancelTokenTimeout: (() => void) | undefined;
    try {
      proof = await Promise.race([
        token(),
        new Promise<undefined>(resolve => {
          const timer = globalThis.setTimeout(resolve, 6000);
          cancelTokenTimeout = () => clearTimeout(timer);
        }),
      ]);
    } catch {
      /* The backend can accept a bounded, unverified text report. */
    } finally {
      cancelTokenTimeout?.();
    }
    const r = await fetcher(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': retryKey, ...(proof ? { 'X-Firebase-AppCheck': proof } : {}) },
      body: JSON.stringify(receiptHandoff ? { ...input, lineHandoff: lineHandoffVersion } : input),
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      signal: timeoutSignal(15_000),
    });
    const result = record(await r.json());
    if (!r.ok || typeof result.reportId !== 'string' || !/^[0-9a-f-]{36}$/i.test(result.reportId)) {
      throw new ReportSendError(r.status, typeof result.error === 'string' ? result.error : undefined);
    }
    return {
      reportId: result.reportId,
      ...(typeof result.lineHandoffProof === 'string' && lineHandoffProofPattern.test(result.lineHandoffProof)
        ? { lineHandoffProof: result.lineHandoffProof }
        : {}),
      ...(typeof result.lineCode === 'string' && legacyLineCodePattern.test(result.lineCode) ? { lineCode: result.lineCode } : {}),
    };
  };
}

export function createReportHandoffClient({
  endpoint,
  beforeSend,
  fetcher = fetch,
}: Pick<ReportClientDeps, 'endpoint' | 'beforeSend' | 'fetcher'>) {
  return async (reportId: string, proof: string): Promise<ReportLineHandoff> => {
    await beforeSend?.();
    const r = await fetcher(endpoint + lineHandoffSuffix, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + proof },
      body: JSON.stringify({ reportId }),
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      signal: timeoutSignal(10_000),
    });
    const result = record(await r.json().catch(() => null));
    if (!r.ok || typeof result.lineCode !== 'string' || !receiptLineCodePattern.test(result.lineCode)) {
      throw new ReportSendError(r.status, typeof result.error === 'string' ? result.error : undefined);
    }
    return { lineCode: result.lineCode };
  };
}

/** Withdraws every report link to an installation ID (#432). Resolves only when the Worker confirms. */
export function createInstallationRevokeClient({
  endpoint,
  beforeSend,
  fetcher = fetch,
}: Pick<ReportClientDeps, 'endpoint' | 'beforeSend' | 'fetcher'>) {
  return async (installationId: string): Promise<void> => {
    await beforeSend?.();
    const r = await fetcher(endpoint + installationRevokeSuffix, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ installationId }),
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      signal: timeoutSignal(10_000),
    });
    if (r.status !== 204) throw new ReportSendError(r.status);
  };
}
