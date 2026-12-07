import {
  attachmentLimit,
  descriptionLimit,
  parseReport,
  projectSnapshot,
  type ReportEntry,
  type ReportInput,
  type ReportLineHandoff,
  type ReportReceipt,
  type ReportSnapshot,
} from '../../../shared/report';
import { tr, type Lang } from '../core/i18n';
import { ReportSendError } from '../data/report-client';
import { ICON_CLOSE } from './icons';

export interface ReportSheetDeps {
  lang(): Lang;
  snapshot(entry: ReportEntry): ReportSnapshot;
  releaseInfo?(): Promise<Pick<ReportSnapshot, 'app_version' | 'app_build'> | undefined>;
  submit(input: ReportInput, key: string): Promise<ReportReceipt>;
  /** The installation ID (#502), sent with diagnostics; undefined on the web or before it loads. */
  installationId?(): string | undefined;
  mintLineHandoff?(reportId: string, proof: string): Promise<ReportLineHandoff>;
  lineAccount?: string;
  privacyUrl?: string;
  closeMenu?(): void;
  onOpen?(): void;
  focusMenu?(): void;
}
const contextLabels: Record<keyof ReportSnapshot, readonly [string, string]> = {
  platform: ['平台', 'Platform'],
  bundle_version: ['網頁套件版本', 'Bundle version'],
  app_version: ['原生 App 版本', 'Native app version'],
  app_build: ['原生版本編號', 'Native build number'],
  renderer: ['地圖引擎', 'Map renderer'],
  route_id: ['路線代碼', 'Route ID'],
  stop_id: ['站位代碼', 'Stop ID'],
  direction: ['方向代碼', 'Direction code'],
  displayed_eta_seconds: ['顯示的到站秒數', 'Displayed arrival estimate (seconds)'],
  upstream_eta_seconds: ['來源的到站秒數', 'Source arrival estimate (seconds)'],
  freshness: ['資料狀態', 'Data freshness'],
};

export class ReportSheet {
  private draft?: {
    entry: ReportEntry;
    snapshot: ReportSnapshot;
    key: string;
    payload?: string;
    diagnosticsChosen: boolean;
  };
  private opener?: HTMLElement;
  private objectUrl?: string;
  private busy = false;
  private lineUrl?: string;
  private readonly dialog: HTMLDialogElement;
  private readonly text: HTMLTextAreaElement;
  private readonly attach: HTMLInputElement;
  private readonly check: HTMLInputElement;
  private readonly preview: HTMLImageElement;
  private readonly removeAttachment: HTMLButtonElement;
  private readonly context: HTMLPreElement;
  private readonly diagnosticDetails: HTMLDivElement;
  private readonly diagnosticSummary: HTMLButtonElement;
  private readonly closeButton: HTMLButtonElement;
  private readonly status: HTMLParagraphElement;
  private readonly draftSource: HTMLParagraphElement;
  private readonly form: HTMLFormElement;
  private readonly receipt: HTMLElement;
  constructor(
    private readonly deps: ReportSheetDeps,
    private readonly doc: Document = document,
  ) {
    const add = <K extends keyof HTMLElementTagNameMap>(parent: HTMLElement, tag: K) => parent.appendChild(doc.createElement(tag));
    this.lineUrl =
      deps.lineAccount && /^@[a-z0-9_.-]{1,40}$/i.test(deps.lineAccount)
        ? 'https://line.me/R/oaMessage/' + encodeURIComponent(deps.lineAccount)
        : undefined;
    this.dialog = add(doc.body, 'dialog');
    this.dialog.id = 'report-sheet';
    this.dialog.className = 'app-dialog';
    const header = add(this.dialog, 'header');
    const heading = add(header, 'div');
    heading.className = 'report-header';
    const title = add(heading, 'h2');
    title.id = 'report-title';
    this.dialog.setAttribute('aria-labelledby', title.id);
    const body = add(this.dialog, 'div');
    body.className = 'report-body';
    this.form = add(body, 'form');
    const t = (zh: string, en: string) => tr(this.deps.lang(), zh, en);
    const localize = (el: HTMLElement, zh: string, en: string) => {
      el.dataset.reportZh = zh;
      el.dataset.reportEn = en;
    };
    const field = <K extends keyof HTMLElementTagNameMap>(
      tag: K,
      zh: string,
      en: string,
      parent = this.form as HTMLElement,
      row = false,
    ) => {
      const label = add(parent, 'label');
      label.className = row ? 'report-choice' : 'report-field';
      localize(add(label, 'span'), zh, en);
      return add(label, tag);
    };
    const quiet = 'app-dialog-button app-dialog-button--quiet';
    localize(title, '提供回饋', 'Send feedback');
    this.closeButton = add(heading, 'button');
    this.closeButton.type = 'button';
    this.closeButton.className = quiet + ' report-close';
    this.closeButton.innerHTML = ICON_CLOSE;
    this.closeButton.onclick = () => this.close();
    this.text = field('textarea', '發生了什麼？', 'What happened?');
    this.text.name = 'description';
    this.text.maxLength = descriptionLimit;

    const options = add(this.form, 'div');
    options.className = 'report-diagnostics';
    const optionsHeader = add(options, 'div');
    optionsHeader.className = 'report-options-header';
    this.diagnosticSummary = add(optionsHeader, 'button');
    this.diagnosticSummary.type = 'button';
    this.diagnosticSummary.className = 'report-details-toggle';
    this.diagnosticSummary.setAttribute('aria-controls', 'report-details');
    this.diagnosticSummary.onclick = () => this.showDetails(this.diagnosticDetails.hasAttribute('hidden'));
    this.check = field('input', '附上診斷資料', 'Include diagnostics', optionsHeader, true);
    this.check.type = 'checkbox';
    this.check.name = 'diagnostics';
    this.check.defaultChecked = true;
    this.check.parentElement!.classList.add('report-diagnostic-choice');
    this.check.addEventListener('change', () => {
      if (this.draft) this.draft.diagnosticsChosen = true;
    });
    const details = (this.diagnosticDetails = add(options, 'div'));
    details.id = 'report-details';
    details.className = 'report-details';
    this.showDetails(false);
    this.draftSource = add(details, 'p');
    this.draftSource.className = 'report-source';
    this.attach = field('input', '截圖（PNG 或 JPEG，最多 1 MB）', 'Screenshot (PNG or JPEG, up to 1 MB)', details);
    this.attach.type = 'file';
    this.attach.accept = 'image/png,image/jpeg';
    this.attach.name = 'attachment';
    this.preview = add(details, 'img');
    this.preview.hidden = true;
    this.preview.alt = '';
    this.removeAttachment = add(details, 'button');
    this.removeAttachment.type = 'button';
    this.removeAttachment.className = quiet;
    this.removeAttachment.hidden = true;
    localize(this.removeAttachment, '移除截圖', 'Remove screenshot');
    this.removeAttachment.onclick = () => {
      this.attach.value = '';
      this.clearAttachment();
      this.attach.focus();
    };
    this.context = add(details, 'pre');
    if (this.lineUrl) {
      const fallback = add(details, 'a');
      fallback.href = this.lineUrl;
      fallback.target = '_blank';
      fallback.rel = 'noopener noreferrer';
      localize(fallback, '在 LINE 聯絡客服', 'Contact support on LINE');
    }
    const actions = add(this.form, 'div');
    actions.className = 'report-actions';
    const send = add(actions, 'button');
    send.type = 'submit';
    send.className = 'app-dialog-button';
    localize(send, '送出', 'Send report');
    if (deps.privacyUrl) {
      const notice = add(actions, 'a');
      notice.className = 'report-privacy';
      notice.href = deps.privacyUrl;
      notice.target = '_blank';
      notice.rel = 'noopener noreferrer';
      localize(notice, '隱私權', 'Privacy');
    }
    const discard = add(details, 'button');
    discard.type = 'button';
    discard.className = quiet;
    localize(discard, '捨棄草稿', 'Discard draft');
    discard.onclick = () => {
      this.clearDraft();
      this.close();
    };
    this.status = add(header, 'p');
    this.status.className = 'report-status';
    this.status.setAttribute('role', 'status');
    this.receipt = add(body, 'section');
    this.receipt.className = 'report-receipt';
    this.receipt.hidden = true;
    this.dialog.addEventListener('cancel', event => {
      event.preventDefault();
      this.close();
    });
    this.dialog.addEventListener('close', () => {
      if (this.dialog.open) return;
      this.stopViewportTracking();
      this.returnFocus();
    });
    this.attach.addEventListener('change', () => {
      const file = this.attach.files?.[0];
      this.clearAttachment();
      this.status.textContent = '';
      if (!file) return;
      if (!this.validateFile(file)) {
        this.attach.value = '';
        this.status.textContent = t('請選擇 1 MB 以內的 PNG 或 JPEG。', 'Choose a PNG or JPEG up to 1 MB.');
        return;
      }
      this.objectUrl = URL.createObjectURL(file);
      this.preview.src = this.objectUrl;
      this.preview.hidden = false;
      this.removeAttachment.hidden = false;
      this.updateDiagnosticSummary();
    });
    this.form.addEventListener('submit', event => {
      event.preventDefault();
      void this.send();
    });
    doc.addEventListener('click', event => {
      const target = (event.target as Element | null)?.closest<HTMLElement>('[data-report-entry]');
      const entry = target?.dataset.reportEntry;
      if (!target || (entry !== 'settings' && entry !== 'bus' && entry !== 'stop' && entry !== 'route')) return;
      this.open(entry, target);
    });
    doc.documentElement.dataset.reporting = 'on';
    this.localize();
  }
  localize() {
    const lang = this.deps.lang();
    for (const el of this.dialog.querySelectorAll<HTMLElement>('[data-report-zh]'))
      el.textContent = tr(lang, el.dataset.reportZh!, el.dataset.reportEn!);
    this.closeButton.setAttribute('aria-label', tr(lang, '關閉', 'Close'));
    this.showContext();
    this.updateDiagnosticSummary();
    const entry = this.draft?.entry;
    this.draftSource.hidden = !entry;
    if (entry) {
      const source = {
        settings: ['選單', 'Menu'],
        stop: ['站牌', 'Stop'],
        route: ['路線', 'Route'],
        bus: ['跟車畫面', 'Bus view'],
      } as const;
      this.draftSource.textContent = tr(lang, '回報來源：', 'Report opened from: ') + tr(lang, source[entry][0], source[entry][1]);
    }
  }
  open(entry: ReportEntry, opener?: HTMLElement) {
    if (this.dialog.open) return;
    this.opener = opener;
    this.deps.closeMenu?.();
    if (!this.draft) {
      this.draft = { entry, snapshot: this.deps.snapshot(entry), key: crypto.randomUUID(), diagnosticsChosen: false };
      const draft = this.draft;
      void this.deps
        .releaseInfo?.()
        .then(info => {
          if (info && this.draft === draft && !draft.payload && !this.busy) {
            draft.snapshot = projectSnapshot({ ...draft.snapshot, ...info }) ?? draft.snapshot;
            this.showContext();
          }
        })
        .catch(() => {});
      this.form.hidden = false;
      this.receipt.hidden = true;
      this.receipt.replaceChildren();
      this.status.textContent = '';
    }
    this.localize();
    this.dialog.showModal();
    this.startViewportTracking();
    this.deps.onOpen?.();
    this.text.focus();
  }
  close() {
    if (!this.busy) {
      if (this.draft && !this.draft.payload && !this.text.value.trim() && !this.attach.files?.length) this.clearDraft();
      if (this.form.hidden) this.receipt.replaceChildren();
      this.dialog.close();
      this.stopViewportTracking();
      this.returnFocus();
    }
  }
  get isOpen() {
    return this.dialog.open;
  }
  private clearDraft() {
    this.form.reset();
    this.showDetails(false);
    this.clearAttachment();
    this.draft = undefined;
    this.context.textContent = '';
  }
  private clearAttachment() {
    if (this.objectUrl) URL.revokeObjectURL(this.objectUrl);
    this.objectUrl = undefined;
    this.preview.hidden = true;
    this.preview.removeAttribute('src');
    this.removeAttachment.hidden = true;
    this.updateDiagnosticSummary();
  }
  private returnFocus() {
    const opener = this.opener;
    this.opener = undefined;
    if (opener?.dataset.reportEntry === 'settings') this.deps.focusMenu?.();
    else if (opener) {
      const replacement = Array.from(this.doc.querySelectorAll<HTMLElement>('[data-report-entry]')).find(
        el => el.dataset.reportEntry === opener.dataset.reportEntry && !el.closest('[hidden]') && el.getClientRects().length,
      );
      if (opener.isConnected && !opener.closest('[hidden]')) opener.focus({ preventScroll: true });
      else if (replacement) replacement.focus({ preventScroll: true });
      else this.deps.focusMenu?.();
    }
  }
  private updateDiagnosticSummary() {
    const lang = this.deps.lang();
    const included = [this.objectUrl ? tr(lang, '已附截圖', 'Screenshot attached') : ''].filter(Boolean);
    const label = tr(lang, '詳細資訊', 'Details');
    this.diagnosticSummary.textContent = [label, ...included].join(' · ');
  }
  private showDetails(open: boolean) {
    this.diagnosticDetails.hidden = !open;
    this.diagnosticSummary.setAttribute('aria-expanded', String(open));
  }
  private readonly updateViewport = () => {
    const viewport = this.doc.defaultView?.visualViewport;
    if (!viewport || viewport.height <= 0) return;
    this.dialog.style.setProperty('--report-center', viewport.offsetTop + viewport.height / 2 + 'px');
    this.dialog.style.setProperty('--report-available-height', viewport.height + 'px');
  };
  private startViewportTracking() {
    // On iOS, the keyboard shrinks the visual viewport without necessarily resizing CSS viewport units.
    const viewport = this.doc.defaultView?.visualViewport;
    viewport?.addEventListener('resize', this.updateViewport);
    viewport?.addEventListener('scroll', this.updateViewport);
    this.updateViewport();
  }
  private stopViewportTracking() {
    const viewport = this.doc.defaultView?.visualViewport;
    viewport?.removeEventListener('resize', this.updateViewport);
    viewport?.removeEventListener('scroll', this.updateViewport);
    this.dialog.style.removeProperty('--report-center');
    this.dialog.style.removeProperty('--report-available-height');
  }
  private showContext() {
    const snapshot = this.draft?.snapshot;
    this.context.textContent = snapshot
      ? (Object.keys(snapshot) as (keyof ReportSnapshot)[])
          .map(k => {
            const value = snapshot[k];
            const lang = this.deps.lang();
            const label =
              value === 'fresh'
                ? tr(lang, '最新', 'Fresh')
                : value === 'aging'
                  ? tr(lang, '逐漸過期', 'Aging')
                  : value === 'stale'
                    ? tr(lang, '過期', 'Stale')
                    : value === 'missing'
                      ? tr(lang, '缺少資料', 'Missing')
                      : value;
            return tr(lang, ...contextLabels[k]) + ': ' + label;
          })
          .concat(
            this.deps.installationId?.()
              ? [tr(this.deps.lang(), '安裝識別碼', 'Installation ID') + ': ' + this.deps.installationId?.()]
              : [],
          )
          .join('\n')
      : '';
  }
  private renderLineReceipt(saved: ReportReceipt, sharedInstallation: boolean) {
    const url = this.lineUrl;
    if (!url) return;
    const t = (zh: string, en: string) => tr(this.deps.lang(), zh, en);
    const note = this.doc.createElement('p');
    const actions = this.doc.createElement('div');
    actions.className = 'report-actions';
    const openLine = (linked: boolean) => {
      const link = this.doc.createElement('a');
      link.href = url;
      link.className = linked ? 'app-dialog-button' : 'app-dialog-button app-dialog-button--quiet';
      link.rel = 'noopener noreferrer';
      link.target = '_blank';
      link.textContent = linked ? t('開啟 LINE', 'Open LINE') : t('在 LINE 聯絡客服', 'Contact support on LINE');
      return link;
    };
    const proof = saved.lineHandoffProof;
    if (!this.deps.mintLineHandoff || !proof) {
      this.receipt.append(openLine(false));
      return;
    }
    const mint = this.doc.createElement('button');
    const mintLabel = () => t('在 LINE 接續', 'Continue in LINE');
    mint.type = 'button';
    mint.className = 'app-dialog-button';
    mint.textContent = mintLabel();
    note.setAttribute('role', 'status');
    actions.append(mint);
    this.receipt.append(actions, note);
    mint.onclick = async () => {
      if (mint.disabled || !this.deps.mintLineHandoff) return;
      mint.disabled = true;
      mint.textContent = t('正在取得接續碼…', 'Getting a code…');
      note.textContent = '';
      const active = () => this.dialog.open && this.receipt.contains(mint);
      try {
        const { lineCode } = await this.deps.mintLineHandoff(saved.reportId, proof);
        if (!active()) return;
        note.textContent =
          t(
            '複製接續碼並貼給 LINE 客服。接續碼在回報儲存後 15 分鐘過期。',
            'Copy and paste the one-time code into LINE support. It expires 15 minutes after your report was saved.',
          ) +
          (sharedInstallation
            ? t(
                ' 貼上後 30 分鐘內，LINE 客服可以看到這支 App 過去 24 小時回報的類別和處理狀態。',
                ' For 30 minutes after you paste it, LINE support can see the type and status of reports this app sent in the last 24 hours.',
              )
            : '');
        const code = this.doc.createElement('input');
        code.readOnly = true;
        code.value = lineCode;
        code.setAttribute('aria-label', t('LINE 接續碼', 'LINE continuation code'));
        code.onclick = () => code.select();
        const copy = this.doc.createElement('button');
        copy.type = 'button';
        copy.className = 'app-dialog-button app-dialog-button--quiet';
        copy.textContent = t('複製接續碼', 'Copy code');
        copy.onclick = async () => {
          try {
            if (!navigator.clipboard) throw new Error();
            await navigator.clipboard.writeText(code.value);
            copy.textContent = t('已複製', 'Copied');
          } catch {
            code.focus();
            code.select();
          }
        };
        actions.replaceChildren(copy, openLine(true));
        this.receipt.replaceChildren(note, code, actions);
        copy.focus();
      } catch (error) {
        if (!active()) return;
        if (error instanceof ReportSendError && (error.status === 404 || error.status === 410)) {
          note.textContent = t(
            '這則回報已無法接續。仍可在 LINE 聯絡客服。',
            'This report can no longer be linked. You can still contact support on LINE.',
          );
          const link = openLine(false);
          actions.replaceChildren(link);
          link.focus();
        } else {
          note.textContent = t('暫時無法取得接續碼。回報已儲存，請重試。', 'Could not get a code. Your report is saved; try again.');
          mint.disabled = false;
          mint.textContent = mintLabel();
          mint.focus();
        }
      }
    };
  }
  private validateFile(file: File) {
    return file.size > 0 && file.size <= attachmentLimit && (file.type === 'image/png' || file.type === 'image/jpeg');
  }
  private async send() {
    const draft = this.draft;
    if (!draft || this.busy) return;
    const t = (zh: string, en: string) => tr(this.deps.lang(), zh, en);
    this.busy = true;
    for (const field of Array.from(this.form.elements)) if ('disabled' in field) (field as HTMLInputElement).disabled = true;
    this.status.textContent = t('正在送出…', 'Sending…');
    try {
      const file = this.attach.files?.[0];
      let attachment;
      if (file && this.validateFile(file)) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        let binary = '';
        for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
        attachment = { type: file.type, base64: btoa(binary) };
      }
      // A default-on option should not turn an untouched form into a diagnostic-only submission.
      const includeDiagnostics = this.check.checked && (draft.diagnosticsChosen || !!this.text.value.trim() || !!attachment);
      const body = parseReport({
        version: 1,
        entry: draft.entry,
        description: this.text.value,
        diagnostics: includeDiagnostics ? draft.snapshot : undefined,
        installationId: includeDiagnostics ? this.deps.installationId?.() : undefined,
        attachment,
      });
      if (!body) {
        this.status.textContent = t('請描述問題或附加資料。', 'Describe the problem or attach details.');
        return;
      }
      const payload = JSON.stringify(body);
      if (draft.payload && draft.payload !== payload) draft.key = crypto.randomUUID();
      draft.payload = payload;
      const saved = await this.deps.submit(body, draft.key);
      this.status.textContent = t('回報已儲存，編號：', 'Report saved. Reference: ') + saved.reportId;
      this.form.hidden = true;
      this.receipt.hidden = false;
      this.renderLineReceipt(saved, !!body.installationId);
      this.clearDraft();
      this.closeButton.focus();
    } catch (error) {
      if (error instanceof ReportSendError && error.code === 'verified_attachment_required') this.showDetails(true);
      this.status.textContent =
        error instanceof ReportSendError && error.code === 'verified_attachment_required'
          ? this.lineUrl
            ? t(
                '無法驗證裝置以附上截圖。可移除截圖後再送，或使用 LINE。',
                'The screenshot requires device verification. Remove it and retry, or use LINE.',
              )
            : t('無法驗證裝置以附上截圖。移除截圖後即可再試。', 'The screenshot requires device verification. Remove it and retry.')
          : t('尚未確認儲存。草稿已保留，請再試一次。', 'Save not confirmed. Your draft is still here; please retry.');
    } finally {
      this.busy = false;
      for (const field of Array.from(this.form.elements)) if ('disabled' in field) (field as HTMLInputElement).disabled = false;
    }
  }
}
