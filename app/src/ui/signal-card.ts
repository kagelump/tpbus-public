// The card of a tapped traffic light, as HTML (ui/map-card shows it), with its styles. Only a debug build shows it (contract §7), so
// map-card loads this module at the first tap and it stays out of the launch bundle (scripts/launch-budget.mjs).
import './signal-card.css';
import { ICON_CLOSE } from './icons';
import { tr, type Lang } from '../core/i18n';
import type { LightDetail } from '../core/signals/detail';
import type { PickedLight } from '../backends/gl-js/signal-layer';
import { esc } from './cards';
export { dirCardSignature, renderDirCardHtml, tickDirCard } from './dir-card';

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

/** The card's visible content with the ticking countdown removed: two renders with the same signature need no DOM update. */
export const cardSignature = (html: string) => stripCount(html.replace(/ data-next-at="\d+"/g, ''));
const stripCount = (html: string) => html.replace(/(<div class="mc-row mc-next"><span>[^<]*<\/span><b[^>]*>)\d+/, '$1#');
