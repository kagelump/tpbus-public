import { ICON_CLOSE } from './icons';
// Card HTML for a tapped TSDM light (core/signals/heads.ts): the approach card (per-movement state, countdown and a full-cycle bar) and the
// junction card (the stage strip drawn on the real approach bearings, the current stage's progress, plan and exclusions). Pure string building.
// Live parts are data attributes the card's ticker updates once a second: [data-next-at] countdowns and [data-cycle-start] markers / progress.
import { tr, type Lang } from '../core/i18n';
import type { DirLight, Tier } from '../core/signals/direction';
import {
  countdownSeconds,
  HEAD_MOVES,
  headLamps,
  type ApproachView,
  type HeadMove,
  type JunctionView,
  type MoveView,
} from '../core/signals/heads';
import type { DirPick } from '../backends/gl-js/signal-layer';

const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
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
export const LIGHT_COLOURS: Record<DirLight, string> = {
  green: '#1d9a63',
  amber: '#e0a100',
  red: '#d0443f',
  'flashing-amber': '#e0a100',
  'flashing-red': '#d0443f',
  unknown: '#89939B',
};
const GLYPH: Record<HeadMove, string> = { L: '←', S: '↑', R: '→' };
const moveName = (m: string, lang: Lang) =>
  m === 'L'
    ? tr(lang, '左轉', 'Left')
    : m === 'R'
      ? tr(lang, '右轉', 'Right')
      : m === 'U'
        ? tr(lang, '迴轉', 'U-turn')
        : tr(lang, '直行', 'Straight');
const lightLabel = (s: DirLight, lang: Lang) =>
  ({
    green: tr(lang, '綠燈', 'Green'),
    amber: tr(lang, '黃燈', 'Amber'),
    red: tr(lang, '紅燈', 'Red'),
    'flashing-amber': tr(lang, '閃黃', 'Flashing amber'),
    'flashing-red': tr(lang, '閃紅', 'Flashing red'),
    unknown: tr(lang, '未知', 'Unknown'),
  })[s];
export const tierLabel = (t: Tier, lang: Lang) =>
  t === 'v'
    ? tr(lang, '已用公車 GPS 驗證', 'Verified against bus GPS')
    : t === 'w'
      ? tr(lang, 'GPS 證據較弱', 'Weak bus GPS evidence')
      : t === 'x'
        ? tr(lang, '公車行駛與時制不符，不顯示燈色', 'Buses contradict the plan: no colour shown')
        : tr(lang, '無公車經過，僅依時制與時相圖', 'No buses here: plan and diagram only');
const reasonText = (r: ApproachView['reason'], lang: Lang) =>
  ({
    'clock-uncertain': tr(lang, '裝置時間誤差過大，暫不預測。', 'Device clock uncertainty is too high to predict.'),
    model: '',
    'no-plan': tr(lang, '目前沒有生效的時制。', 'No timing plan is in force now.'),
    'no-diagram': tr(lang, '現行時制的時相圖尚未判讀確認。', 'The phase diagram for the plan in force is not confirmed yet.'),
    'approach-not-in-diagram': tr(lang, '這個方向不在時相圖中。', 'This approach is not in the phase diagram.'),
    'plan-transition': tr(lang, '時制剛切換，一個週期內不預測。', 'The plan just changed; no prediction for one cycle.'),
    'non-standard-day': tr(lang, '國定假日或補班日，不預測。', 'Holiday or make-up workday: no prediction.'),
    'beyond-calendar': tr(lang, '超出行事曆範圍。', 'Beyond the calendar.'),
    'gps-contradicted': tr(lang, '公車行駛與時制不符。', 'Buses contradict the plan here.'),
  })[r];
const row = (k: string, v: string) => `<div class="mc-row"><span>${esc(k)}</span><b>${esc(v)}</b></div>`;
const head = (title: string, sub: string, lang: Lang) =>
  `<div class="mc-head"><div><div class="mc-title" id="mc-title">${esc(title)}</div>${sub ? `<div class="mc-sub">${esc(sub)}</div>` : ''}</div>` +
  `<button class="mc-close" type="button" aria-label="${esc(tr(lang, '關閉', 'Close'))}">${ICON_CLOSE}</button></div>`;
const kindText = (m: MoveView, lang: Lang) =>
  m.state !== 'green'
    ? ''
    : m.kind === 'a'
      ? tr(lang, '箭頭綠燈（保護）', 'green arrow (protected)')
      : m.kind === 'c'
        ? tr(lang, '圓形綠燈（轉彎禮讓）', 'circular green (turns yield)')
        : '';
/** Epoch ms at which the current cycle started: markers and progress tick from it. */
const cycleStart = (v: { phase?: number }, atMs: number) => Math.round(atMs - (v.phase ?? 0) * 1000);

function bar(v: ApproachView, m: HeadMove, atMs: number): string {
  const segs = v.segs[m],
    C = v.cycleS;
  if (!segs || !C || v.reason !== 'model') return '';
  const parts = segs
    .map(
      s =>
        `<i style="width:${(((s[1] - s[0]) / C) * 100).toFixed(2)}%;background:${LIGHT_COLOURS[s[2]]}${s[2] === 'green' && s[3] === 'c' ? ';opacity:.7' : ''}"></i>`,
    )
    .join('');
  return `<div class="mc-bar" data-cycle-start="${cycleStart(v, atMs)}" data-cycle="${C}">${parts}<b class="mc-mark"></b></div>`;
}
/** Green and red count to the movement's next go/stop flip (an arrow running into a circular green is one green), as the ride heads do. */
const countdown = (m: MoveView, lang: Lang) => {
  const flip = (m.state === 'green' || m.state === 'red') && m.flipMs !== undefined,
    at = flip ? m.flipMs : m.untilMs,
    edge = flip ? m.flipEdge : m.edge;
  return at == null || m.state === 'unknown'
    ? ''
    : `<span class="mc-cd" data-next-at="${Math.round(at)}"${edge ? ' data-edge="1"' : ''}>${esc(tr(lang, '…', '…'))}</span>`;
};

function approachHtml(v: ApproachView, p: DirPick, lang: Lang): string {
  let h = '';
  const r = p.route && p.route.travel === v.travel ? p.route : null;
  if (r)
    h += `<div class="mc-route">${esc(tr(lang, `所選路線在此${moveName(r.move, lang)}`, `Your route goes ${moveName(r.move, lang).toLowerCase()} here`))}</div>`;
  if (v.reason !== 'model') h += `<div class="mc-expl">${esc(reasonText(v.reason, lang))}</div>`;
  for (const m of HEAD_MOVES) {
    const mv = v.moves[m];
    if (!mv) continue;
    h +=
      `<div class="mc-mv${r?.move === m ? ' mc-mine' : ''}"><span class="mc-glyph" aria-label="${esc(moveName(m, lang))}">${GLYPH[m]}</span><b class="mc-chip mc-${mv.state}${mv.edge ? ' mc-edge' : ''}">${esc(lightLabel(mv.state, lang))}</b>` +
      `<small>${esc(kindText(mv, lang))}</small>${countdown(mv, lang)}</div>${bar(v, m, p.atMs)}`;
  }
  return h;
}

/** Stage diagram: roads along each approach's real bearing, then one arrow per movement each indication serves (circular greens dashed: turns yield). */
function stageSvg(st: JunctionView['stages'][number], arms: number[], k: number, cur: boolean): string {
  const S = 56,
    c = S / 2,
    R = 24,
    pt = (bearing: number, r: number) =>
      [c + r * Math.sin((bearing * Math.PI) / 180), c - r * Math.cos((bearing * Math.PI) / 180)] as const;
  let g = arms
    .map(b => {
      const [x, y] = pt(b + 180, R);
      return `<line x1="${c}" y1="${c}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}" stroke="#d5dade" stroke-width="7" stroke-linecap="round"/>`;
    })
    .join('');
  for (const i of st.inds) {
    const col = i.kind === 'fa' ? '#e0a100' : i.kind === 'fr' ? '#d0443f' : '#1d9a63',
      dash = i.kind === 'c' ? ' stroke-dasharray="3 2"' : i.kind === 'fa' || i.kind === 'fr' ? ' stroke-dasharray="1.5 1.5"' : '';
    const moves = i.kind === 'c' ? ['L', 'S', 'R'] : (['L', 'S', 'R', 'U'] as const).filter((m, n) => i.mask & (1 << n));
    const off = (b: number) => pt(b + 90, 2.5),
      [ox, oy] = [off(i.bearing)[0] - c, off(i.bearing)[1] - c]; // keep right (Taiwan drives on the right)
    const [sx, sy] = pt(i.bearing + 180, R - 3);
    for (const m of moves.length ? moves : ['S']) {
      const out = m === 'S' ? i.bearing : m === 'L' ? i.bearing - 90 : m === 'R' ? i.bearing + 90 : i.bearing + 180,
        [ex, ey] = pt(out, m === 'U' ? 6 : R - 5);
      g += `<path d="M${(sx + ox).toFixed(1)},${(sy + oy).toFixed(1)} Q${(c + ox).toFixed(1)},${(c + oy).toFixed(1)} ${(ex + ox).toFixed(1)},${(ey + oy).toFixed(1)}" fill="none" stroke="${col}" stroke-width="2.2"${dash} marker-end="url(#mc-ah-${col.slice(1)})"/>`;
    }
  }
  return `<figure class="mc-stage${cur ? ' mc-cur' : ''}"><svg viewBox="0 0 ${S} ${S}" width="${S}" height="${S}" aria-hidden="true">${g}</svg><figcaption>${k + 1}</figcaption></figure>`;
}
const markers = ['1d9a63', 'e0a100', 'd0443f']
  .map(
    c =>
      `<marker id="mc-ah-${c}" viewBox="0 0 6 6" refX="3" refY="3" markerWidth="3.2" markerHeight="3.2" orient="auto-start-reverse"><path d="M0,0 L6,3 L0,6 z" fill="#${c}"/></marker>`,
  )
  .join('');

function junctionHtml(p: DirPick, lang: Lang): string {
  const j = p.junction;
  let h = '';
  if (j.reason !== 'model') return `<div class="mc-expl">${esc(reasonText(j.reason, lang))}</div>`;
  const arms = p.views.map(v => v.bearing);
  h += `<svg width="0" height="0" style="position:absolute"><defs>${markers}</defs></svg><div class="mc-strip">${j.stages.map((s, k) => stageSvg(s, arms, k, k === j.current)).join('')}</div>`;
  const cur = j.stages[j.current];
  if (cur)
    h += `<div class="mc-progress" data-cycle-start="${cycleStart(j, p.atMs)}" data-cycle="${j.cycleS}" data-s0="${cur.start}" data-s1="${cur.end}"><i></i></div>`;
  for (const v of p.views) {
    const l = headLamps(v),
      chips = HEAD_MOVES.filter(m => v.moves[m])
        .map(m => `<b class="mc-dot mc-${v.moves[m]!.state}" title="${esc(moveName(m, lang))}">${GLYPH[m]}</b>`)
        .join('');
    h += `<div class="mc-appr"><span>${esc(tr(lang, `往${dir(v.bearing)[0]}`, `Heading ${dir(v.bearing)[1]}`))}</span><span>${v.reason === 'model' && l.ball !== 'unknown' ? chips : `<small>${esc(reasonText(v.reason === 'model' ? 'no-diagram' : v.reason, lang))}</small>`}</span></div>`;
  }
  return h;
}

/** The whole card for a tapped TSDM head (approach card) or junction pin (junction card). */
export function renderDirCardHtml(p: DirPick, lang: Lang): string {
  const v = p.focus != null ? p.views.find(x => x.travel === p.focus) : undefined;
  let h = v
    ? head(tr(lang, `往${dir(v.bearing)[0]}的號誌（預測）`, `Signal heading ${dir(v.bearing)[1]} (predicted)`), p.name, lang)
    : head(tr(lang, '路口號誌（預測）', 'Junction signals (predicted)'), p.name, lang);
  h += v ? approachHtml(v, p, lang) : junctionHtml(p, lang);
  const any = v ?? p.views[0];
  if (v) h += row(tr(lang, '可信度', 'Confidence'), tierLabel(v.tier, lang));
  if (any?.plan)
    h += row(
      tr(lang, '現行時制', 'Plan in force'),
      `#${any.plan}${any.cycleS ? ` · ${tr(lang, '週期', 'cycle')} ${any.cycleS} ${tr(lang, '秒', 's')}` : ''}`,
    );
  if (!v && p.junction.nextPlanAtMs) {
    const d = new Date(p.junction.nextPlanAtMs + 8 * 3600_000);
    h += row(
      tr(lang, '下次換時制', 'Next plan change'),
      `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`,
    );
  }
  h += row(tr(lang, '資料來源', 'Source'), tr(lang, '臺北市公布時制 + 時相圖', 'Taipei published plan + phase diagram'));
  return (
    h +
    `<div class="mc-note">${esc(tr(lang, '模型推估，非即時號誌資料。脈動表示即將改變（時間有誤差）。', 'A model estimate, not live signal data. Pulsing means about to change (timing is uncertain).'))}</div>`
  );
}

/** The card's content without its ticking parts: equal signatures need no DOM update. */
export const dirCardSignature = (html: string) => html.replace(/ data-(next-at|cycle-start)="\d+"/g, '');

/** One tick of the live parts: countdowns (`~N s` near an uncertain change), the cycle markers and the current stage's progress. */
export function tickDirCard(el: HTMLElement, lang: Lang, now = Date.now()) {
  el.querySelectorAll<HTMLElement>('[data-next-at]').forEach(b => {
    const s = countdownSeconds(Number(b.dataset.nextAt), now);
    b.textContent = `${b.dataset.edge ? '~' : ''}${s} ${tr(lang, '秒', 's')}`;
  });
  el.querySelectorAll<HTMLElement>('[data-cycle-start]').forEach(b => {
    const C = Number(b.dataset.cycle),
      ph = ((((now - Number(b.dataset.cycleStart)) / 1000) % C) + C) % C;
    if (b.classList.contains('mc-bar')) {
      const m = b.querySelector<HTMLElement>('.mc-mark');
      if (m) m.style.left = `${((ph / C) * 100).toFixed(2)}%`;
    } else {
      const s0 = Number(b.dataset.s0),
        s1 = Number(b.dataset.s1),
        i = b.querySelector<HTMLElement>('i');
      if (i) i.style.width = `${Math.max(0, Math.min(100, ((ph - s0) / Math.max(1, s1 - s0)) * 100)).toFixed(1)}%`;
    }
  });
}
