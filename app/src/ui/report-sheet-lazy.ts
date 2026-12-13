// The quick report sheet, kept out of the launch bundle (launch budget): it is fetched and built once launch work is done (`warmMs`), so
// it opens offline and inside the tap (iOS raises the keyboard only for a focus inside the tap). Until then this stands in for it: it
// turns the report entries on (data-reporting) and, for a tap before the sheet is in, loads it then.
import type { ReportEntry } from '../../../shared/report';
import { tr, type Lang } from '../core/i18n';
import type { ReportSheet, ReportSheetDeps } from './report-sheet';

const isEntry = (e: string | undefined): e is ReportEntry => e === 'settings' || e === 'bus' || e === 'stop' || e === 'route';

export interface LazyReportSheetDeps extends ReportSheetDeps {
  /** The sheet could not be loaded for a tap (offline before it was fetched): say so; the next tap tries again. */
  loadFailed?(): void;
}
/** The toast for a tap whose sheet could not be loaded. */
export const reportUnavailableText = (lang: Lang) =>
  tr(lang, '目前無法開啟回報表單，請稍後再試', "Can't open the report form right now. Try again later");
/** How long after launch the sheet is fetched and built. */
const WARM_MS = 8000;

export class LazyReportSheet {
  private sheet: ReportSheet | null = null;
  private loading: Promise<ReportSheet> | null = null;
  constructor(
    private readonly deps: LazyReportSheetDeps,
    private readonly doc: Document = document,
    private readonly load: () => Promise<{ ReportSheet: typeof ReportSheet }> = () => import('./report-sheet'),
    warmMs: number | null = WARM_MS,
  ) {
    if (warmMs !== null) doc.defaultView?.setTimeout(() => void this.ready().catch(() => {}), warmMs);
    doc.addEventListener('click', event => {
      if (this.sheet) return; // the loaded sheet listens for its entries itself
      const target = (event.target as Element | null)?.closest<HTMLElement>('[data-report-entry]');
      const entry = target?.dataset.reportEntry;
      if (!target || !isEntry(entry)) return;
      this.deps.closeMenu?.(); // now, not after the load
      void this.open(entry, target);
    });
    doc.documentElement.dataset.reporting = 'on';
  }
  get isOpen(): boolean {
    return this.sheet?.isOpen ?? false;
  }
  close(): void {
    this.sheet?.close();
  }
  localize(): void {
    this.sheet?.localize();
  }
  /** Open the sheet, loading it first if it has not been yet. A failed load leaves the entries in place for another try. */
  async open(entry: ReportEntry, opener?: HTMLElement): Promise<void> {
    const sheet = this.sheet ?? (await this.ready().catch(() => null));
    if (sheet) sheet.open(entry, opener);
    else this.deps.loadFailed?.();
  }
  private ready(): Promise<ReportSheet> {
    return (this.loading ??= this.load().then(
      m => (this.sheet = new m.ReportSheet(this.deps, this.doc)),
      error => {
        this.loading = null;
        throw error;
      },
    ));
  }
}
