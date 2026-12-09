import { describe, expect, it, vi } from 'vitest';
import { createInstallationRevokeClient, createReportClient, createReportHandoffClient } from '../src/data/report-client';
import { echoesDescription, supportCodeIn, supportCodePattern, supportMessage, type ReportInput } from '../../shared/report';
import { withoutAbortSignalTimeout } from './support/no-abort-timeout';

const report: ReportInput = { version: 1, entry: 'settings', category: 'suggestion', description: 'A faster way to find a stop' };
const endpoint = 'https://support.qa.example/support/v1/reports';
const retry = crypto.randomUUID(),
  reportId = crypto.randomUUID();

it('sends the bounded report and proof only to the support endpoint, and returns a validated receipt', async () => {
  const send = vi.fn<typeof fetch>(async () => Response.json({ reportId }, { status: 201 }));
  const client = createReportClient({ endpoint, token: async () => 'limited-use', fetcher: send });
  expect(await client(report, retry)).toEqual({ reportId });
  expect(send).toHaveBeenCalledWith(
    endpoint,
    expect.objectContaining({
      method: 'POST',
      body: JSON.stringify(report),
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': retry, 'X-Firebase-AppCheck': 'limited-use' },
    }),
  );
});

it('lets the Worker decide on fallback when the provider is unavailable and never treats an error as a receipt', async () => {
  const send = vi.fn<typeof fetch>(async () => Response.json({ error: 'try_later', reportId }, { status: 429 }));
  const client = createReportClient({
    endpoint,
    token: async () => {
      throw new Error('attestation offline');
    },
    fetcher: send,
  });
  await expect(client(report, retry)).rejects.toMatchObject({ status: 429, code: 'try_later' });
  expect(send.mock.calls[0]?.[1]?.headers).not.toHaveProperty('X-Firebase-AppCheck');
});

it('does not request proof or send report text when the build rejects the channel', async () => {
  const token = vi.fn(async () => 'debug-proof');
  const fetcher = vi.fn<typeof fetch>();
  const client = createReportClient({
    endpoint,
    token,
    fetcher,
    beforeSend: async () => {
      throw new Error('QA support build');
    },
  });
  await expect(client(report, retry)).rejects.toThrow('QA support build');
  expect(token).not.toHaveBeenCalled();
  expect(fetcher).not.toHaveBeenCalled();
});

it('asks for a mint capability, then posts it only in the authorization header on the separate handoff request', async () => {
  const proof = 'p'.repeat(43);
  const lineCode = 'K7MX-9P2F';
  const send = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ reportId, lineHandoffProof: proof }))
    .mockResolvedValueOnce(Response.json({ lineCode }));
  const save = createReportClient({ endpoint, token: async () => undefined, receiptHandoff: true, fetcher: send });
  expect(await save(report, retry)).toEqual({ reportId, lineHandoffProof: proof });
  expect(JSON.parse(String(send.mock.calls[0]?.[1]?.body))).toEqual({ ...report, lineHandoff: 'receipt-v1' });

  const mint = createReportHandoffClient({ endpoint, fetcher: send });
  expect(await mint(reportId, proof)).toEqual({ lineCode });
  expect(send).toHaveBeenLastCalledWith(
    endpoint + '/line-handoff',
    expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ reportId }),
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + proof },
    }),
  );
  // anything but a support code is not one (a long legacy code included)
  send.mockResolvedValueOnce(Response.json({ lineCode: 'handoff:receipt:' + 'c'.repeat(43) }));
  await expect(mint(reportId, proof)).rejects.toThrow();
});

it('withdraws an installation link at the revoke path and resolves only on a confirmed 204', async () => {
  const id = '0b9e2f4c-3c1a-4f7e-9d2b-6a1c5e8f7a90';
  const send = vi.fn<typeof fetch>(async () => new Response(null, { status: 204 }));
  await createInstallationRevokeClient({ endpoint, fetcher: send })(id);
  expect(send).toHaveBeenCalledWith(
    endpoint + '/installation-revoke',
    expect.objectContaining({ method: 'POST', body: JSON.stringify({ installationId: id }), credentials: 'omit', redirect: 'error' }),
  );
  const refused = vi.fn<typeof fetch>(async () => Response.json({ error: 'try_later' }, { status: 429 }));
  await expect(createInstallationRevokeClient({ endpoint, fetcher: refused })(id)).rejects.toMatchObject({ status: 429 });
});

describe('a WebView without AbortSignal.timeout', () => {
  withoutAbortSignalTimeout();
  it('still sends the report, with a signal that gives up in time', async () => {
    const send = vi.fn<typeof fetch>(async () => Response.json({ reportId }, { status: 201 }));
    const client = createReportClient({ endpoint, token: async () => 'limited-use', fetcher: send });
    expect(await client(report, retry)).toEqual({ reportId });
    expect(send.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal);
  });
});

it('reads a support code after its label, leniently, with what else the user wrote, and nothing else as one', () => {
  const code = (text: string) => supportCodeIn(text)?.code;
  expect(supportCodeIn(supportMessage('K7MX-9P2F', false))).toEqual({ code: 'K7MX-9P2F', rest: '' });
  expect(supportCodeIn(supportMessage('K7MX-9P2F', true))).toEqual({ code: 'K7MX-9P2F', rest: '' });
  expect(supportCodeIn(supportMessage('K7MX-9P2F', false) + '\n307 路沒來')).toEqual({ code: 'K7MX-9P2F', rest: '307 路沒來' });
  expect(code('Support code: k7mx 9p2f')).toBe('K7MX-9P2F');
  expect(code('support code:K7MX9P2F, the bus never came')).toBe('K7MX-9P2F');
  expect(code('支援代碼：OIL0-ABCD')).toBe('0110-ABCD'); // O reads as 0, I and L as 1
  expect(code('K7MX-9P2F')).toBeUndefined(); // without its label, "0830-0900" would be a code
  expect(code('0830-0900')).toBeUndefined();
  expect(code('Support code: ABCU-1234')).toBeUndefined(); // U is not in the alphabet
  for (const c of ['K7MX-9P2F', '0110-ABCD']) expect(supportCodePattern.test(c)).toBe(true);
});

it('repeats what the user wrote in the LINE message, with the greeting only when they wrote nothing', () => {
  expect(supportMessage('K7MX-9P2F', false, '  803 往五股在民權敦化路口顯示的時間不準  ')).toBe(
    '803 往五股在民權敦化路口顯示的時間不準\n\n支援代碼：K7MX-9P2F',
  );
  expect(supportMessage('K7MX-9P2F', true, ' ')).toBe('Hi, I need help!\n\nSupport code: K7MX-9P2F');
  const long = '公'.repeat(500);
  const message = supportMessage('K7MX-9P2F', false, long);
  const back = supportCodeIn(message)!;
  expect(back.code).toBe('K7MX-9P2F');
  expect([...back.rest]).toHaveLength(200);
  expect(back.rest.endsWith('…')).toBe(true);
  expect(echoesDescription(back.rest, long)).toBe(true);
  // a description that says "support code" itself: the code the app typed after it is the one read
  const said = 'The support code helpdesk link is broken';
  expect(supportCodeIn(supportMessage('K7MX-9P2F', true, said))).toEqual({ code: 'K7MX-9P2F', rest: said });
  // and one the user goes on to write after the code, which they had no colon in
  expect(supportCodeIn(supportMessage('K7MX-9P2F', true) + '\nmy support code does work')?.code).toBe('K7MX-9P2F');
  expect(supportCodeIn('support code helpdesk')?.code).toBe('HE1P-DESK'); // no colon anywhere: still read (the Worker checks it was minted)
  // a description that starts with the greeting still echoes once the greeting is taken out of the message
  const greeted = 'Hi, I need help! The 307 never came.';
  expect(echoesDescription(supportCodeIn(supportMessage('K7MX-9P2F', true, greeted))!.rest, greeted)).toBe(true);
  expect(echoesDescription('803 往五股\n在民權敦化路口顯示的時間不準', '803 往五股在民權敦化路口顯示的時間不準')).toBe(false);
  expect(echoesDescription('803  往五股 時間不準', '803 往五股\n時間不準')).toBe(true);
  expect(echoesDescription('還有，車上很擠', '803 往五股時間不準')).toBe(false);
  expect(echoesDescription('803', '803 往五股時間不準')).toBe(false); // too short to tell
});
