// features/plan/view: the journey planner sheet's DOM (D7: the only file here that touches it). `planSheetHtml` is pure (state → HTML,
// tested in Node); `PlanSheetView` puts it in #plan-sheet and turns taps into the screen's actions.
import { tr, type Lang } from '../../core/i18n';
import { TOKENS } from '../../presentation/tokens';
import { esc } from '../../ui/cards';
import type { PlanView } from './controller';
import type { OptionChip, OptionRow, PlanStep } from './model';

const chip = (c: OptionChip) =>
  c.kind === 'walk'
    ? `<span class="pl-chip is-walk">${esc(c.label)}</span>`
    : `<span class="pl-chip" style="--pl-c:${TOKENS.palette[c.colorIndex % TOKENS.palette.length]}">${esc(c.label)}</span>`;

function optionHtml(r: OptionRow, selected: boolean): string {
  return `<li><button type="button" class="pl-option" data-key="${esc(r.key)}" aria-pressed="${selected}">
<span class="pl-top"><b class="pl-dur">${esc(r.durationText)}</b><span class="pl-arrive">${esc(r.arriveText)}</span>${
    r.labelText ? `<span class="pl-label">${esc(r.labelText)}</span>` : ''
  }</span>
<span class="pl-chips">${r.chips.map(chip).join('<span class="pl-then" aria-hidden="true">›</span>')}</span>
<span class="pl-detail">${esc(r.detailText)}</span>${
    r.firstBusText ? `<span class="pl-first${r.firstBusLive ? ' is-live' : ''}">${esc(r.firstBusText)}</span>` : ''
  }${r.guessText ? `<span class="pl-warn">${esc(r.guessText)}</span>` : ''}${
    r.longWalkText ? `<span class="pl-warn">${esc(r.longWalkText)}</span>` : ''
  }</button></li>`;
}

function stepHtml(s: PlanStep, i: number, lang: Lang): string {
  switch (s.kind) {
    case 'place':
      return `<li class="pl-step is-place is-${s.role}"><span class="pl-time">${esc(s.time)}</span><span class="pl-name">${esc(s.name)}</span></li>`;
    case 'walk':
      return `<li class="pl-step is-walk"><span class="pl-time"></span><span>${esc(s.text)}</span></li>`;
    case 'ride':
      return `<li class="pl-step is-ride" style="--pl-c:${TOKENS.palette[s.chip.colorIndex % TOKENS.palette.length]}"><span class="pl-time"></span>
<button type="button" class="pl-ride" data-step="${i}" aria-label="${esc(tr(lang, `查看 ${s.chip.label} 路線`, `Open route ${s.chip.label}`))}">${chip(s.chip)}<span>${esc(s.text)}</span>${
        s.liveText ? `<span class="pl-wait">${esc(s.liveText)}</span>` : ''
      }</button></li>`;
    case 'change':
      return `<li class="pl-step is-change"><span class="pl-time"></span><div class="pl-change"><b>${esc(s.title)}</b>${s.lines
        .map(l => `<span>${esc(l)}</span>`)
        .join('')}</div></li>`;
  }
}

/** The selected option's timeline and its Start button. */
function detailHtml(v: PlanView, lang: Lang): string {
  if (!v.steps.length) return '';
  const first = v.steps.find(s => s.kind === 'ride');
  const start = first
    ? tr(lang, `開始 · 在${first.fromStopName}等 ${first.chip.label}`, `Start · wait for ${first.chip.label} at ${first.fromStopName}`)
    : '';
  return `<section class="pl-detail-panel" aria-label="${tr(lang, '路線細節', 'Trip details')}">
<ol class="pl-steps">${v.steps.map((s, i) => stepHtml(s, i, lang)).join('')}</ol>${
    first ? `<button type="button" class="pl-start" data-step="${v.steps.indexOf(first)}">${esc(start)}</button>` : ''
  }</section>`;
}

/** The sheet's HTML for a planner view. */
export function planSheetHtml(v: PlanView, lang: Lang): string {
  const name = v.destination?.name ?? '';
  const from =
    v.origin?.kind === 'you'
      ? tr(lang, '從你的位置出發', 'From your location')
      : tr(lang, '從地圖中心出發（尚未取得你的位置）', 'From the map centre (your location is not known yet)');
  let body: string;
  if (v.status === 'loading' || v.status === 'idle')
    body = `<p class="pl-status" role="status">${tr(lang, '規劃路線中…', 'Planning…')}</p>`;
  else if (!v.rows.length) {
    const why = v.plan?.empty;
    const text =
      why === 'noStopsNearOrigin'
        ? tr(lang, '出發地附近沒有公車站。', 'No bus stops near where you start.')
        : why === 'noStopsNearDestination'
          ? tr(lang, '目的地附近沒有公車站。', 'No bus stops near this place.')
          : tr(lang, '現在找不到可搭的公車路線。', 'No bus route found right now.');
    body = `<p class="pl-status" role="status">${text}</p>`;
  } else
    body = `<ol class="pl-options" aria-label="${tr(lang, '路線選項', 'Route options')}">${v.rows
      .map(r => optionHtml(r, r.key === v.selectedKey))
      .join('')}</ol>${
      v.hidden && !v.showAll
        ? `<button type="button" class="pl-more">${tr(lang, `另有 ${v.hidden} 個相近選項`, `${v.hidden} similar ${v.hidden === 1 ? 'option' : 'options'}`)}</button>`
        : ''
    }${detailHtml(v, lang)}`;
  return `<div class="pl-panel">
<div class="pl-head"><div class="pl-titles"><h2 id="pl-title">${esc(name)}</h2><p class="pl-from">${from}</p></div>
<button type="button" class="pl-close" aria-label="${tr(lang, '關閉路線規劃', 'Close route planning')}">✕</button></div>
${body}
<p class="pl-note">${tr(
    lang,
    '時間皆為估計：步行以直線距離估算，乘車時間依站距推估；標示「分後到站」的是即時到站資料。',
    'All times are estimates: walks from straight-line distance, rides from stop spacing. "Bus in" times are live arrivals.',
  )}</p>
</div>`;
}

export interface PlanSheetActions {
  select(key: string): void;
  close(): void;
  showAll(): void;
  /** Open a ride step's route at its boarding stop (Start, or a tapped ride). */
  openRide(step: Extract<PlanStep, { kind: 'ride' }>): void;
}

export class PlanSheetView {
  private steps: PlanStep[] = [];
  constructor(
    private readonly el: HTMLElement,
    a: PlanSheetActions,
  ) {
    el.addEventListener('click', e => {
      const t = e.target as HTMLElement;
      if (t.closest('.pl-close')) return a.close();
      if (t.closest('.pl-more')) return a.showAll();
      const ride = t.closest<HTMLElement>('.pl-ride, .pl-start');
      if (ride?.dataset.step) {
        const s = this.steps[Number(ride.dataset.step)];
        if (s?.kind === 'ride') a.openRide(s);
        return;
      }
      const opt = t.closest<HTMLElement>('.pl-option');
      if (opt?.dataset.key) a.select(opt.dataset.key);
    });
  }
  render(v: PlanView, lang: Lang): void {
    this.steps = v.steps;
    this.el.innerHTML = planSheetHtml(v, lang);
  }
  set hidden(h: boolean) {
    this.el.hidden = h;
  }
}
