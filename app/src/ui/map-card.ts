import { cancelLeave, isLeaving, playLeave } from './motion';
import { ICON_CLOSE } from './icons';
// The bottom card of the map view: the tapped traffic light's detail, and (for overlapping stops) a stop chooser. One DOM element, same visual language as the stop sheet, with a 44 px close target.
import { tr, type Lang } from '../core/i18n';
import type { LightDetail } from '../core/signals/detail';
import type { PickedLight } from '../backends/gl-js/signal-layer';
import { dirCardSignature, renderDirCardHtml, tickDirCard } from './dir-card';

export const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const DIRS = [
  ['北', 'north'],
  ['東北', 'north-east'],
  ['東', 'east'],
  ['東南', 'south-east'],
  ['南', 'south'],
  ['西南', 'south-west'],
  ['西', 'west'],
  ['西北', 'north-west'],
] as const;
const dir = (deg: number) => DIRS[Math.round((((deg % 360) + 360) % 360) / 45) % 8]!;
/** Name of the road axis a bearing lies on: "南北向" / "North–south". */
export function axisName(deg: number, lang: Lang): string {
  const d = ((deg % 180) + 180) % 180,
    i = Math.round(d / 45) % 4,
    n = [
      ['南北', 'North–south'],
      ['東北–西南', 'North-east–south-west'],
      ['東西', 'East–west'],
      ['東南–西北', 'South-east–north-west'],
    ][i]!;
  return tr(lang, `${n[0]!}向`, n[1]!);
}
const stateLabel = (s: LightDetail['state'], lang: Lang) =>
  s === 'green' ? tr(lang, '綠燈', 'Green') : s === 'red' ? tr(lang, '紅燈', 'Red') : tr(lang, '未知', 'Unknown');
const row = (k: string, v: string) => `<div class="mc-row"><span>${esc(k)}</span><b>${esc(v)}</b></div>`;

/** HTML for a tapped light. Heads show one approach; a junction pin of a verified intersection shows both movement groups; a site (published controller, not verified) explains why there is no colour. */
const tierText = (t: LightDetail['tier'], lang: Lang) =>
  t === 'high'
    ? tr(lang, '高：已用公車 GPS 驗證', 'High: verified against bus GPS')
    : t === 'mid'
      ? tr(lang, '中：已驗證，但吻合度較低', 'Medium: verified, weaker agreement')
      : t === 'plan'
        ? tr(lang, '無：僅有公布時制，無法確定方向', 'None: published plan only, direction not confirmed')
        : tr(lang, '無資料', 'No data');
export function renderSignalCardHtml(p: PickedLight, lang: Lang): string {
  const d = p.details[0]!,
    lit = (x: LightDetail) => x.tier === 'high' || x.tier === 'mid',
    anyLit = p.details.some(lit),
    noData = p.details.every(x => x.tier === null),
    both = p.kind === 'j' && p.details.length > 1 && anyLit;
  const plan = !anyLit; // nothing on this card carries a colour
  const title =
    p.kind === 'a'
      ? tr(lang, `往${dir(p.heading)[0]}的號誌（預測）`, `Signal heading ${dir(p.heading)[1]} (predicted)`)
      : both
        ? tr(lang, '路口號誌（預測）', 'Junction signals (predicted)')
        : noData
          ? tr(lang, '號誌（無資料）', 'Signal (no data)')
          : plan
            ? tr(lang, '號誌（僅公布時制）', 'Signal (published plan only)')
            : tr(lang, '號誌（預測）', 'Signal (predicted)');
  let h =
    `<div class="mc-head"><div><div class="mc-title" id="mc-title">${esc(title)}</div>${p.name ? `<div class="mc-sub">${esc(tr(lang, '', 'at '))}${esc(p.name)}</div>` : ''}</div>` +
    `<button class="mc-close" type="button" aria-label="${esc(tr(lang, '關閉', 'Close'))}">${ICON_CLOSE}</button></div>`;
  if (both)
    p.details.forEach((x, i) => {
      h += `<div class="mc-axis"><span>${esc(axisName(p.heading + i * 90, lang))}</span><b class="mc-chip mc-${lit(x) ? x.state : 'unknown'}">${esc(stateLabel(lit(x) ? x.state : 'unknown', lang))}</b></div>`;
    });
  else if (!plan) h += `<div class="mc-now"><b class="mc-chip mc-${d.state}">${esc(stateLabel(d.state, lang))}</b></div>`;
  const nx = p.details.find(x => x.nextChangeS != null && lit(x));
  if (anyLit && nx)
    h += `<div class="mc-row mc-next"><span>${esc(tr(lang, '可能改變時間', 'May change within'))}</span><b data-next-at="${Date.now() + nx.nextChangeS! * 1000}">${esc(String(nx.nextChangeS))} ${esc(tr(lang, '秒內', 's'))}</b></div>`;
  if (both)
    p.details.forEach((x, i) => {
      h += row(`${tr(lang, '可信度', 'Confidence')} · ${axisName(p.heading + i * 90, lang)}`, tierText(x.tier, lang));
    });
  else h += row(tr(lang, '可信度', 'Confidence'), tierText(d.tier, lang));
  if (noData)
    h += `<div class="mc-expl">${esc(tr(lang, '這個路口沒有對應到臺北市公布的時制資料。', 'No published timing plan could be matched to this junction.'))}</div>`;
  else if (plan)
    h += `<div class="mc-expl">${esc(tr(lang, '臺北市公布了此路口的時制計畫，但公車 GPS 尚未驗證各時相對應的道路，因此不顯示燈色。', 'Taipei publishes a timing plan for this junction, but bus GPS has not verified which road each phase serves, so no colour is shown.'))}</div>`;
  const v = p.details.find(lit) ?? d;
  if (v.agreement != null && lit(v))
    h += row(
      tr(lang, '驗證吻合度', 'GPS agreement'),
      `${Math.round(v.agreement * 100)}%${v.coverage != null ? ` · ${tr(lang, '涵蓋', 'coverage')} ${Math.round(v.coverage * 100)}%` : ''}`,
    );
  if (v.crossings != null && lit(v)) h += row(tr(lang, '驗證樣本', 'Held-out crossings'), String(v.crossings));
  if (v.edgeUncertaintyS != null && lit(v))
    h += row(tr(lang, '切換時間誤差', 'Timing error'), `± ${v.edgeUncertaintyS} ${tr(lang, '秒', 's')}`);
  if (d.planId)
    h += row(
      tr(lang, '現行時制', 'Plan in force'),
      `#${d.planId}${d.cycleS ? ` · ${tr(lang, '週期', 'cycle')} ${d.cycleS} ${tr(lang, '秒', 's')}` : ''}`,
    );
  h += row(
    tr(lang, '資料來源', 'Source'),
    d.source === 'official'
      ? tr(lang, '臺北市公布時制 + GPS 校正', 'Taipei published plan + GPS calibration')
      : d.source === 'gps'
        ? tr(lang, '僅公車 GPS 推估', 'Bus GPS estimate only')
        : p.devices?.length
          ? tr(lang, '臺北市公布時制（未驗證）', 'Taipei published plan (unverified)')
          : tr(lang, '無', 'None'),
  );
  return h + `<div class="mc-note">${esc(tr(lang, '模型推估，非即時號誌資料。', 'A model estimate, not live signal data.'))}</div>`;
}

export interface ChooserOption {
  lid: string;
  pid: string;
  name: string;
  sub?: string;
  colour?: string;
}
export function renderChooserHtml(opts: ChooserOption[], lang: Lang): string {
  return (
    `<div class="mc-head"><div class="mc-title" id="mc-title">${esc(tr(lang, '選擇站牌', 'Choose a stop'))}</div><button class="mc-close" type="button" aria-label="${esc(tr(lang, '關閉', 'Close'))}">${ICON_CLOSE}</button></div>` +
    opts
      .map(
        (o, i) =>
          `<button class="mc-opt" type="button" data-i="${i}"><i style="background:${esc(o.colour ?? '#146d50')}"></i><span><b>${esc(o.name)}</b>${o.sub ? `<small>${esc(o.sub)}</small>` : ''}</span></button>`,
      )
      .join('')
  );
}

/** The card's visible content with the ticking countdown removed: two renders with the same signature need no DOM update. */
export const cardSignature = (html: string) => stripCount(html.replace(/ data-next-at="\d+"/g, ''));
const stripCount = (html: string) => html.replace(/(<div class="mc-row mc-next"><span>[^<]*<\/span><b[^>]*>)\d+/, '$1#');

/** Owner of `#mapcard`: show/close, Escape, a 1 s countdown while a signal card is open. */
export class MapCard {
  onClose: (() => void) | null = null;
  /** the card appeared, changed or went away (its size changes where labels may go) */ onChange: (() => void) | null = null;
  kind: 'signal' | 'chooser' | 'metro' | null = null;
  /** An MRT station's card went away (closed, or another card replaced it): its ring and exits go too. */
  onMetroClose: (() => void) | null = null;
  /** A click in an MRT station's card on something other than ✕ (features/metro handles its buttons). */
  onMetroClick: ((target: HTMLElement) => void) | null = null;
  /** the countdown reached 0: the shown state may no longer hold, so the owner re-evaluates and re-renders (or the card shows Unknown) */ onExpire:
    (() => void) | null = null;
  private tick: ReturnType<typeof setInterval> | undefined;
  private opts: ChooserOption[] = [];
  onChoose: ((o: ChooserOption) => void) | null = null;
  constructor(private el: HTMLElement) {
    el.addEventListener('click', e => {
      const t = e.target as HTMLElement;
      if (t.closest('.mc-close')) {
        this.close();
        return;
      }
      if (this.kind === 'metro') {
        this.onMetroClick?.(t);
        return;
      }
      const b = t.closest<HTMLElement>('.mc-opt');
      if (b) {
        const o = this.opts[Number(b.dataset.i)];
        this.close();
        if (o) this.onChoose?.(o);
      }
    });
  }
  isOpen() {
    return !this.el.hidden && !isLeaving(this.el);
  }
  private open(html: string, kind: 'signal' | 'chooser' | 'metro') {
    cancelLeave(this.el);
    // Another card replaces a signal's: that light is no longer the open one (its ring and refresh end, as when its card closes).
    if (this.kind === 'signal' && kind !== 'signal') this.onClose?.();
    if (this.kind === 'metro' && kind !== 'metro') this.onMetroClose?.();
    this.el.innerHTML = html;
    this.el.hidden = false;
    this.kind = kind;
    clearInterval(this.tick);
    this.onChange?.();
  }
  private sigKey = '';
  showSignal(p: PickedLight, lang: Lang) {
    if (p.dir) {
      // TSDM: re-rendered only when what it says changes; the ticker moves countdowns, markers and progress
      const html = renderDirCardHtml(p.dir, lang),
        key = 'd' + dirCardSignature(html);
      if (this.isOpen() && this.kind === 'signal' && key === this.sigKey) {
        const fresh = document.createElement('div');
        fresh.innerHTML = html;
        for (const a of ['nextAt', 'cycleStart'] as const) {
          const cur = this.el.querySelectorAll<HTMLElement>(`[data-${a === 'nextAt' ? 'next-at' : 'cycle-start'}]`),
            nw = fresh.querySelectorAll<HTMLElement>(`[data-${a === 'nextAt' ? 'next-at' : 'cycle-start'}]`);
          cur.forEach((e, i) => {
            const v = nw[i]?.dataset[a];
            if (v) e.dataset[a] = v;
          });
        }
      } else {
        this.sigKey = key;
        this.open(html, 'signal');
      }
      clearInterval(this.tick);
      const tick = () => tickDirCard(this.el, lang);
      tick();
      this.tick = setInterval(tick, 1000);
      return;
    }
    const html = renderSignalCardHtml(p, lang),
      key = cardSignature(html),
      same = this.isOpen() && this.kind === 'signal' && key === this.sigKey;
    if (same) {
      const cur = this.el.querySelector<HTMLElement>('[data-next-at]'),
        fresh = /data-next-at="(\d+)"/.exec(html);
      if (cur && fresh) {
        cur.dataset.nextAt = fresh[1]!;
        this.startTick(cur, lang);
      }
      return;
    } // unchanged: keep the DOM (and focus), just refresh the countdown target
    this.sigKey = key;
    this.open(html, 'signal');
    const b = this.el.querySelector<HTMLElement>('[data-next-at]');
    if (b) this.startTick(b, lang);
  }
  private startTick(b: HTMLElement, lang: Lang) {
    clearInterval(this.tick);
    {
      const at = Number(b.dataset.nextAt),
        unit = tr(lang, '秒內', 's');
      this.tick = setInterval(() => {
        const s = Math.max(0, Math.round((at - Date.now()) / 1000));
        b.textContent = `${s} ${unit}`;
        if (s === 0) {
          clearInterval(this.tick);
          this.onExpire?.();
        }
      }, 1000);
    }
  }
  /** An MRT station's card (features/metro builds it). The same content again leaves the DOM, and focus, alone. */
  showMetro(html: string) {
    if (this.isOpen() && this.kind === 'metro' && this.metroHtml === html) return;
    this.open(html, 'metro');
    this.metroHtml = html;
  }
  private metroHtml = '';
  showChooser(opts: ChooserOption[], lang: Lang) {
    this.opts = opts;
    this.open(renderChooserHtml(opts, lang), 'chooser');
  }
  close() {
    if (!this.isOpen()) return;
    clearInterval(this.tick);
    // It sinks away (style.css), its content still in it; then it goes.
    playLeave(this.el, () => {
      this.el.hidden = true;
      this.el.innerHTML = '';
    });
    const was = this.kind;
    this.kind = null;
    this.onClose?.();
    if (was === 'metro') this.onMetroClose?.();
    this.onChange?.();
  }
}
