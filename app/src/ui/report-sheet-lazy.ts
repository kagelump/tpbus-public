// The quick report sheet, loaded the first time someone opens it: the sheet and its form are not part of the launch bundle (launch
// budget). Until then this stands in for it: it turns the report entries on (data-reporting) and opens the sheet from any of them.
import type { ReportEntry } from '../../../shared/report';
import type { ReportSheet, ReportSheetDeps } from './report-sheet';

const isEntry = (e: string | undefined): e is ReportEntry => e === 'settings' || e === 'bus' || e === 'stop' || e === 'route';

export class LazyReportSheet {
  private sheet: ReportSheet | null = null;
  private loading: Promise<ReportSheet> | null = null;
  constructor(
    private readonly deps: ReportSheetDeps,
    private readonly doc: Document = document,
    private readonly load: () => Promise<{ ReportSheet: typeof ReportSheet }> = () => import('./report-sheet'),
  ) {
    doc.addEventListener('click', event => {
      if (this.sheet) return; // the loaded sheet listens for its entries itself
      const target = (event.target as Element | null)?.closest<HTMLElement>('[data-report-entry]');
      const entry = target?.dataset.reportEntry;
      if (target && isEntry(entry)) void this.open(entry, target);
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
    sheet?.open(entry, opener);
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
