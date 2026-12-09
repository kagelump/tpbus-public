export const categories = ['eta', 'location', 'missing_bus', 'performance', 'bug', 'suggestion', 'feedback', 'question'] as const;
export type ReportCategory = (typeof categories)[number];
export type ReportEntry = 'settings' | 'stop' | 'route' | 'bus';
export const attachmentLimit = 1024 * 1024;
export const descriptionLimit = 2000;
export type ReportSnapshot = {
  platform: 'ios' | 'android' | 'web';
  bundle_version?: string;
  app_version?: string;
  app_build?: number;
  renderer?: 'gl_js' | 'ios_native' | 'android_native';
  route_id?: string;
  stop_id?: string;
  direction?: 0 | 1;
  displayed_eta_seconds?: number;
  upstream_eta_seconds?: number;
  freshness?: 'fresh' | 'aging' | 'stale' | 'missing';
};
export interface ReportInput {
  version: 1;
  entry: ReportEntry;
  // Older clients can still supply a category. New forms leave it to the Support Worker.
  category?: ReportCategory;
  description: string;
  expected?: string;
  diagnostics?: ReportSnapshot;
  attachment?: { type: 'image/png' | 'image/jpeg'; base64: string };
  /** The app's installation ID, sent with diagnostics so LINE support can see this app's earlier reports. */
  installationId?: string;
}
export const installationIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const lineHandoffVersion = 'receipt-v1';
export const lineHandoffSuffix = '/line-handoff';
/** Withdraws an installation's link to its reports: switch off or installation-ID reset. */
export const installationRevokeSuffix = '/installation-revoke';
export const lineHandoffProofPattern = /^[\w-]{43}$/;
/**
 * The support code a receipt puts into its LINE message ("K7MX-9P2F"): Crockford base32, single-use, valid 15 minutes after the
 * report was saved.
 */
export const supportCodePattern = /^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/;
export const supportCodeAlphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const supportGreeting = /您好，我需要協助！|Hi, I need help!/gi;
/** How much of the report's description the LINE message repeats. */
export const supportExcerptLimit = 200;
const supportExcerpt = (description: string) => {
  const chars = [...description.trim()];
  return chars.length > supportExcerptLimit
    ? chars
        .slice(0, supportExcerptLimit - 1)
        .join('')
        .trimEnd() + '…'
    : chars.join('');
};
/**
 * The LINE message the receipt's button types for the user, in the app's language: what they wrote in the report (cut to
 * `supportExcerptLimit`), so the chat starts where the report left off, or a greeting when they wrote nothing; then the code.
 */
export const supportMessage = (code: string, en: boolean, description = '') =>
  (supportExcerpt(description) || (en ? 'Hi, I need help!' : '您好，我需要協助！')) + (en ? '\n\nSupport code: ' : '\n\n支援代碼：') + code;
/**
 * Whether what came with a support code is the report's own description, as `supportMessage` repeated it (spacing may differ,
 * and the user may have cut it shorter), rather than something new.
 */
export function echoesDescription(text: string, description: string) {
  // supportCodeIn took the greeting out of what came with the code: take it out of the description too
  const plain = (s: string) => s.replace(supportGreeting, '').replace(/…\s*$/, '').replace(/\s+/g, ' ').trim();
  const said = plain(text);
  const wrote = plain(description);
  return !!said && (said === wrote || (said.length >= 10 && wrote.startsWith(said)));
}
/**
 * The support code in a LINE message, after its "支援代碼" / "Support code" label (a bare `XXXX-XXXX` is not taken: "0830-0900"
 * is a time, not a code). Read leniently (any case, no dash, O for 0, I or L for 1) and returned as `XXXX-XXXX`, with `rest`: what
 * the user wrote besides the code and the typed greeting, empty when they sent the message as it was typed.
 */
export function supportCodeIn(text: string): { code: string; rest: string } | undefined {
  // The app types "label：code" after the description, which may itself say "support code" ("…helpdesk" reads as HE1P-DESK), and
  // the user may go on after it: the last code with a colon is the one, else the last without.
  const read = (m: RegExpMatchArray) => ((m[2] ?? '') + (m[3] ?? '')).toUpperCase().replace(/O/g, '0').replace(/[IL]/g, '1');
  const found = [...text.matchAll(/(?:支援代碼|support\s*code)\s*([:：]?)\s*([0-9a-z]{4})[-\s]?([0-9a-z]{4})(?![0-9a-z])/gi)].filter(c =>
    [...read(c)].every(ch => supportCodeAlphabet.includes(ch)),
  );
  const m = found.filter(c => c[1]).at(-1) ?? found.at(-1);
  if (m?.index === undefined) return undefined;
  const code = read(m);
  const rest = (text.slice(0, m.index) + '\n' + text.slice(m.index + m[0].length)).replace(supportGreeting, '').trim();
  return { code: code.slice(0, 4) + '-' + code.slice(4), rest };
}

export interface ReportLineHandoff {
  lineCode: string;
}
export interface ReportReceipt {
  reportId: string;
  /** Opaque proof scoped to minting one short-lived continuation for this receipt. */
  lineHandoffProof?: string;
}
export const record = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

export function projectSnapshot(value: unknown): ReportSnapshot | undefined {
  const d = record(value);
  if (d.platform !== 'ios' && d.platform !== 'android' && d.platform !== 'web') return undefined;
  const out: ReportSnapshot = { platform: d.platform };
  for (const k of ['bundle_version', 'app_version'] as const)
    if (typeof d[k] === 'string' && /^\d{1,9}\.\d{1,9}\.\d{1,9}$/.test(d[k])) out[k] = d[k];
  for (const k of ['route_id', 'stop_id'] as const)
    if (typeof d[k] === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_:-]{0,47}$/.test(d[k])) out[k] = d[k];
  for (const k of ['displayed_eta_seconds', 'upstream_eta_seconds', 'app_build'] as const)
    if (typeof d[k] === 'number' && Number.isSafeInteger(d[k]) && d[k] >= 0 && d[k] <= (k === 'app_build' ? 2e9 : 86400)) out[k] = d[k];
  if (d.direction === 0 || d.direction === 1) out.direction = d.direction;
  if (d.freshness === 'fresh' || d.freshness === 'aging' || d.freshness === 'stale' || d.freshness === 'missing')
    out.freshness = d.freshness;
  if (d.renderer === 'gl_js' || d.renderer === 'ios_native' || d.renderer === 'android_native') out.renderer = d.renderer;
  return out;
}

export function parseReport(value: unknown): ReportInput | undefined {
  const r = record(value);
  const a = record(r.attachment);
  const diagnostics = projectSnapshot(r.diagnostics);
  if (
    r.version !== 1 ||
    (r.entry !== 'settings' && r.entry !== 'stop' && r.entry !== 'route' && r.entry !== 'bus') ||
    (r.category !== undefined && !categories.some(category => category === r.category)) ||
    typeof r.description !== 'string' ||
    r.description.length > descriptionLimit ||
    (r.expected !== undefined && (typeof r.expected !== 'string' || r.expected.length > descriptionLimit)) ||
    (r.diagnostics !== undefined && !diagnostics) ||
    (r.installationId !== undefined && (typeof r.installationId !== 'string' || !installationIdPattern.test(r.installationId))) ||
    (r.attachment !== undefined &&
      ((a.type !== 'image/png' && a.type !== 'image/jpeg') ||
        typeof a.base64 !== 'string' ||
        a.base64.length > Math.ceil(attachmentLimit / 3) * 4 ||
        !/^[A-Za-z0-9+/]+={0,2}$/.test(a.base64)))
  )
    return undefined;
  if (!r.description.trim() && !r.expected?.trim() && !diagnostics && r.attachment === undefined) return undefined;
  return {
    version: 1,
    entry: r.entry,
    ...(r.category === undefined ? {} : { category: r.category as ReportCategory }),
    description: r.description.trim(),
    ...(r.expected?.trim() ? { expected: r.expected.trim() } : {}),
    ...(diagnostics ? { diagnostics } : {}),
    ...(r.attachment !== undefined ? ({ attachment: { type: a.type, base64: a.base64 } } as Pick<ReportInput, 'attachment'>) : {}),
    ...(typeof r.installationId === 'string' ? { installationId: r.installationId } : {}),
  };
}
