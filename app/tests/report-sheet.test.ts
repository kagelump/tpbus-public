// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ReportSheet } from '../src/ui/report-sheet';
import { ReportSendError } from '../src/data/report-client';
import type { ReportInput } from '../../shared/report';
const reply = { reportId: '171b702e-29eb-48d0-a815-b5360ad6bea9', lineHandoffProof: 'p'.repeat(43) };
const lineCode = 'K7MX-9P2F';
const snapshot = () => ({ platform: 'ios', route_id: 'tpe:R42' }) as const;
function controls() {
  const dlg = document.querySelector<HTMLDialogElement>('#report-sheet')!;
  return {
    dlg,
    send: () => dlg.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true })),
    text: dlg.querySelector<HTMLTextAreaElement>('[name=description]')!,
    opt: dlg.querySelector<HTMLInputElement>('[name=diagnostics]')!,
    details: dlg.querySelector<HTMLDivElement>('#report-details')!,
    disclosure: dlg.querySelector<HTMLButtonElement>('[aria-controls=report-details]')!,
  };
}
afterEach(() => {
  document.body.replaceChildren();
  delete document.documentElement.dataset.reporting;
});
describe('the quick report sheet', () => {
  it('previews context, only sends explicit attachments and keeps the same key across a network retry', async () => {
    const submit = vi
      .fn<(input: ReportInput, key: string) => Promise<typeof reply>>()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(reply);
    const mintLineHandoff = vi.fn(async () => ({ lineCode }));
    const sheet = new ReportSheet({ lang: () => 'en', snapshot, submit, mintLineHandoff, lineAccount: '@qatest' });
    const c = controls();
    sheet.open('route');
    expect(c.details.hidden).toBe(true);
    expect(c.dlg.querySelectorAll('textarea')).toHaveLength(1);
    expect(c.dlg.querySelector('select')).toBeNull();
    expect(c.details.querySelector('.report-source')?.textContent).toBe('Report opened from: Route');
    expect(c.dlg.querySelector('.report-close')?.getAttribute('aria-label')).toBe('Close');
    expect(c.opt.closest('[hidden]')).toBeNull();
    expect(c.opt.checked).toBe(true);
    c.disclosure.click();
    expect(c.details.hidden).toBe(false);
    expect(c.disclosure.getAttribute('aria-expanded')).toBe('true');
    expect(c.details.textContent).toContain('Route ID: tpe:R42');
    expect(c.opt.checked).toBe(true);
    c.disclosure.click();
    expect(c.details.hidden).toBe(true);
    expect(c.disclosure.getAttribute('aria-expanded')).toBe('false');
    c.opt.click();
    expect(c.opt.checked).toBe(false);
    c.text.value = 'The bus never appeared.';
    expect(c.dlg.querySelector('[name=lineContinuation]')).toBeNull();
    c.send();
    await vi.waitFor(() => expect(c.dlg.textContent).toContain('Save not confirmed'));
    expect(c.text.value).toBe('The bus never appeared.');
    sheet.close();
    sheet.open('stop'); // retain the original entry and snapshot until submitted
    c.send();
    await vi.waitFor(() => expect(c.dlg.querySelector('h2')?.textContent).toBe('Thank you for your feedback!'));
    expect(c.dlg.querySelector('.report-mascot svg')?.getAttribute('class')).toBe('mascot mascot-happy'); // the bus buddy beams
    expect(c.dlg.textContent).not.toContain(reply.reportId);
    expect(submit.mock.calls[1]).toEqual(submit.mock.calls[0]);
    expect(submit.mock.calls[0]?.[0]).toEqual({
      version: 1,
      entry: 'route',
      description: 'The bus never appeared.',
    });
    // the one LINE button types what the user wrote and the code into the message; the user still sends it
    const line = c.dlg.querySelector<HTMLAnchorElement>('section a')!;
    await vi.waitFor(() => expect(line.textContent).toBe('Continue on LINE'));
    expect(mintLineHandoff).toHaveBeenCalledExactlyOnceWith(reply.reportId, reply.lineHandoffProof);
    expect(line.getAttribute('href')).toBe(
      'https://line.me/R/oaMessage/%40qatest/?' + encodeURIComponent('The bus never appeared.\n\nSupport code: K7MX-9P2F'),
    );
    expect(c.dlg.querySelectorAll('section a, section button')).toHaveLength(1);
    expect(c.dlg.querySelector('.report-line-note')).toBeNull(); // no installation ID went with the report

    sheet.close();
    sheet.open('route'); // a new report starts with the form's title again
    expect(c.dlg.querySelector('h2')?.textContent).toBe('Send feedback');
    expect(c.dlg.querySelector('section')?.childElementCount).toBe(0);
  });

  it('takes a new key when a draft is edited and includes only the opted-in snapshot', async () => {
    const submit = vi
      .fn<(input: ReportInput, key: string) => Promise<typeof reply>>()
      .mockRejectedValueOnce(new ReportSendError(422, 'verified_attachment_required'))
      .mockResolvedValueOnce(reply);
    const sheet = new ReportSheet({ lang: () => 'zh-Hant', snapshot, submit });
    sheet.open('stop');
    const c = controls();
    c.text.value = '時間不對';
    c.opt.click();
    c.send();
    await vi.waitFor(() => expect(c.dlg.textContent).toContain('無法驗證裝置'));
    c.opt.click();
    c.send();
    await vi.waitFor(() => expect(c.dlg.textContent).toContain('謝謝你的回饋！'));
    expect(c.dlg.querySelector('section')?.childElementCount).toBe(0); // no LINE account: the thanks alone
    expect(submit.mock.calls[1]?.[1]).not.toBe(submit.mock.calls[0]?.[1]);
    expect(submit.mock.calls[1]?.[0]).toMatchObject({ entry: 'stop', diagnostics: snapshot() });
  });
});

it('clears an untouched draft and lets a user discard a changed report', () => {
  const sheet = new ReportSheet({
    lang: () => 'en',
    snapshot: entry => ({ platform: 'android', ...(entry === 'stop' ? { stop_id: 'ntpc:123' } : { route_id: 'tpe:R42' }) }),
    submit: vi.fn(),
  });
  sheet.open('stop');
  const c = controls();
  expect(c.dlg.textContent).toContain('Stop ID: ntpc:123');
  sheet.close();
  sheet.open('route');
  expect(c.dlg.textContent).toContain('Route ID: tpe:R42');
  c.text.value = 'Do not send';
  c.opt.click();
  const discard = Array.from(c.dlg.querySelectorAll('button')).find(button => button.textContent === 'Discard draft');
  discard?.click();
  sheet.open('stop');
  expect(c.text.value).toBe('');
  expect(c.opt.checked).toBe(true);
  expect(c.dlg.textContent).toContain('Stop ID: ntpc:123');
});

it('removes a rejected screenshot and keeps the same report text for the next attempt', async () => {
  const submit = vi
    .fn<(input: ReportInput, key: string) => Promise<typeof reply>>()
    .mockRejectedValueOnce(new ReportSendError(422, 'verified_attachment_required'))
    .mockResolvedValue(reply);
  const sheet = new ReportSheet({ lang: () => 'en', snapshot, submit });
  sheet.open('stop');
  const c = controls();
  const screenshot = c.dlg.querySelector<HTMLInputElement>('[name=attachment]')!;
  const transfer = new DataTransfer();
  transfer.items.add(new File(['screenshot'], 'qa.png', { type: 'image/png' }));
  screenshot.files = transfer.files;
  screenshot.dispatchEvent(new Event('change'));
  c.text.value = 'Arrival was missing';
  c.opt.click();
  expect(c.details.hidden).toBe(true);
  expect(c.disclosure.textContent).toContain('Screenshot attached');
  c.send();
  await vi.waitFor(() => expect(c.dlg.textContent).toContain('Remove it and retry.'));
  expect(c.details.hidden).toBe(false);
  expect(submit.mock.calls[0]?.[0].attachment).toEqual({ type: 'image/png', base64: btoa('screenshot') });
  const remove = Array.from(c.dlg.querySelectorAll('button')).find(button => button.textContent === 'Remove screenshot');
  remove?.click();
  expect(c.dlg.querySelector('img')?.hidden).toBe(true);
  c.send();
  await vi.waitFor(() => expect(c.dlg.textContent).toContain('Thank you for your feedback!'));
  expect(submit.mock.calls[1]?.[0]).toEqual({ version: 1, entry: 'stop', description: 'Arrival was missing' });
});

it('preselects diagnostics without allowing an untouched form to send', async () => {
  const submit = vi.fn<(input: ReportInput, key: string) => Promise<typeof reply>>().mockResolvedValue(reply);
  const sheet = new ReportSheet({ lang: () => 'en', snapshot, submit });
  sheet.open('route');
  const c = controls();
  expect(c.details.hidden).toBe(true);
  expect(c.opt.checked).toBe(true);
  c.send();
  expect(submit).not.toHaveBeenCalled();
  sheet.close();
  sheet.open('stop'); // Looking at a default-on checkbox does not create a retained draft.
  c.text.value = 'Synthetic ETA mismatch';
  c.send();
  await vi.waitFor(() => expect(submit).toHaveBeenCalledOnce());
  expect(submit.mock.calls[0]?.[0]).toMatchObject({ entry: 'stop', diagnostics: snapshot() });

  sheet.close();
  sheet.open('route');
  c.opt.click();
  c.text.value = 'Synthetic mismatch without diagnostics';
  c.send();
  await vi.waitFor(() => expect(submit).toHaveBeenCalledTimes(2));
  expect(submit.mock.calls[1]?.[0]).not.toHaveProperty('diagnostics');
});

it('keeps no draft for the checkbox alone and still sends an explicit diagnostics-only report', async () => {
  const submit = vi.fn<(input: ReportInput, key: string) => Promise<typeof reply>>().mockResolvedValue(reply);
  const sheet = new ReportSheet({
    lang: () => 'en',
    snapshot: entry => ({ platform: 'ios', ...(entry === 'stop' ? { stop_id: 'ntpc:123' } : { route_id: 'tpe:R42' }) }),
    submit,
  });
  sheet.open('route');
  const c = controls();
  c.opt.click();
  c.opt.click(); // back at the default: nothing here is the user's to keep
  sheet.close();
  sheet.open('stop');
  expect(c.opt.checked).toBe(true);
  expect(c.dlg.textContent).toContain('Stop ID: ntpc:123');
  c.text.value = 'Synthetic mismatch';
  c.send();
  await vi.waitFor(() => expect(submit).toHaveBeenCalledOnce());
  expect(submit.mock.calls[0]?.[0]).toMatchObject({ entry: 'stop', diagnostics: { platform: 'ios', stop_id: 'ntpc:123' } });

  sheet.close();
  sheet.open('route');
  c.opt.click();
  c.opt.click();
  c.send();
  await vi.waitFor(() => expect(submit).toHaveBeenCalledTimes(2));
  expect(submit.mock.calls[1]?.[0]).toEqual({ version: 1, entry: 'route', description: '', diagnostics: snapshot() });
});

it('returns focus to a new route opener after the details rerender', () => {
  const opener = document.createElement('button');
  opener.dataset.reportEntry = 'route';
  document.body.append(opener);
  const sheet = new ReportSheet({ lang: () => 'en', snapshot, submit: vi.fn() });
  sheet.open('route', opener);
  const replacement = opener.cloneNode() as HTMLButtonElement;
  vi.spyOn(replacement, 'getClientRects').mockReturnValue({ length: 1 } as DOMRectList);
  opener.replaceWith(replacement);
  sheet.close();
  expect(document.activeElement).toBe(replacement);
});

it('keeps a plain LINE link when the code cannot be fetched, without sending the report again', async () => {
  const submit = vi.fn(async () => reply);
  const mintLineHandoff = vi.fn().mockRejectedValue(new ReportSendError(410, 'handoff_unavailable'));
  const sheet = new ReportSheet({ lang: () => 'en', snapshot, submit, mintLineHandoff, lineAccount: '@qatest' });
  sheet.open('settings');
  const c = controls();
  c.text.value = 'The map jumped.';
  c.send();
  await vi.waitFor(() => expect(mintLineHandoff).toHaveBeenCalledOnce());
  await Promise.resolve();
  const line = c.dlg.querySelector<HTMLAnchorElement>('section a')!;
  expect(line.textContent).toBe('Message us on LINE');
  expect(line.getAttribute('href')).toBe('https://line.me/R/oaMessage/%40qatest');
  expect(c.dlg.textContent).toContain('Thank you for your feedback!');
  expect(submit).toHaveBeenCalledOnce();
});

it('sends the installation ID only with diagnostics, shows it in the details, and says what a LINE code shares', async () => {
  const installation = '0b9e2f4c-3c1a-4f7e-9d2b-6a1c5e8f7a90';
  const submit = vi.fn<(input: ReportInput, key: string) => Promise<typeof reply>>().mockResolvedValue(reply);
  const mintLineHandoff = vi.fn(async () => ({ lineCode }));
  const sheet = new ReportSheet({
    lang: () => 'en',
    snapshot,
    submit,
    mintLineHandoff,
    lineAccount: '@qatest',
    installationId: () => installation,
  });
  sheet.open('stop');
  const c = controls();
  expect(c.details.textContent).toContain('Installation ID: ' + installation);
  c.text.value = 'Synthetic ETA mismatch';
  c.send();
  await vi.waitFor(() => expect(submit).toHaveBeenCalledOnce());
  expect(submit.mock.calls[0]?.[0]).toMatchObject({ diagnostics: snapshot(), installationId: installation });
  await vi.waitFor(() => expect(c.dlg.querySelector('.report-line-note')?.textContent).toContain('support can see the type and status'));

  sheet.close();
  sheet.open('route');
  c.opt.click();
  c.text.value = 'Synthetic report without diagnostics';
  c.send();
  await vi.waitFor(() => expect(submit).toHaveBeenCalledTimes(2));
  expect(submit.mock.calls[1]?.[0]).not.toHaveProperty('installationId');
});
