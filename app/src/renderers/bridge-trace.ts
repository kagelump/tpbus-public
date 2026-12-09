// What crosses the native renderer bridge, for dev and perf builds (perf.ts `perfOn`). Every message out (update, camera command, cancel)
// and every event in is recorded with its size, parts and timing; an update is matched to its `sceneApplied` by revision for the round
// trip (serialise, post, native decode and apply, event back). Around each interaction (opened by the first context update) one `BRIDGE`
// summary line goes to tlog, which reaches the dev server log from a device. The `bridgelog` perf flag adds one line per message;
// `window.__tpbus.bridgeTrace()` returns the last records. The native side logs its own half (InteractionProbe, "NATIVE WINDOW").
import type { RendererEvent, SceneTransaction } from '../renderer-api';
import { nowMs, perfFlag, perfOn, tlog } from '../perf';

export interface BridgeRecord {
  /** ms (performance.now) */
  t: number;
  dir: 'out' | 'in';
  kind: string;
  revision?: number;
  parts?: string;
  /** UTF-8 bytes of the message as posted. */
  bytes?: number;
  /** out: JSON.stringify time. */
  serializeMs?: number;
  /** in, sceneApplied/sceneRejected: since the update with that revision was posted. */
  rttMs?: number;
  reason?: string;
  /** A short description (a camera command's source, target and transition). */
  detail?: string;
}

export interface BridgeTraceSink {
  /** Checked on every message: perf logging is switched on after the renderer is built (bootstrap.ts enablePerf). */
  enabled(): boolean;
  now(): number;
  log(label: string, extra: Record<string, unknown>): void;
  setTimer(fn: () => void, ms: number): unknown;
  verbose(): boolean;
}

const RING = 400;

export class BridgeTrace {
  private ring: BridgeRecord[] = [];
  private pending = new Map<number, number>();
  private window: BridgeRecord[] | null = null;

  constructor(
    private readonly sink: BridgeTraceSink,
    private readonly windowMs = 2500,
  ) {}

  /** A message posted to native: `json` is what was sent, `serializeMs` what building it cost. */
  out(kind: string, json: string, serializeMs: number, transaction?: SceneTransaction, detail?: string): void {
    if (!this.sink.enabled()) return;
    const parts = transaction ? Object.keys(transaction.replace).sort().join('+') || 'epoch' : undefined;
    const rec: BridgeRecord = {
      t: this.sink.now(),
      dir: 'out',
      kind,
      ...(transaction ? { revision: transaction.revision, parts } : {}),
      bytes: utf8Bytes(json),
      serializeMs,
      ...(detail ? { detail } : {}),
    };
    if (transaction) {
      this.pending.set(transaction.revision, rec.t);
      if (this.pending.size > 200) this.pending.delete(this.pending.keys().next().value!);
      if (!this.window && transaction.replace.context) this.open();
    }
    this.add(rec);
  }

  in(event: RendererEvent): void {
    if (!this.sink.enabled()) return;
    const rec: BridgeRecord = { t: this.sink.now(), dir: 'in', kind: event.kind };
    if (event.kind === 'sceneApplied' || event.kind === 'sceneRejected') {
      rec.revision = event.revision;
      const sent = this.pending.get(event.revision);
      if (sent !== undefined) {
        rec.rttMs = rec.t - sent;
        this.pending.delete(event.revision);
      }
      if (event.kind === 'sceneRejected') rec.reason = event.reason;
    }
    this.add(rec);
  }

  records(): readonly BridgeRecord[] {
    return [...this.ring];
  }

  private add(rec: BridgeRecord): void {
    this.ring.push(rec);
    if (this.ring.length > RING) this.ring.shift();
    this.window?.push(rec);
    if (this.sink.verbose()) {
      const { t: _t, dir, kind, ...rest } = rec;
      this.sink.log(`BRIDGE ${dir === 'out' ? '>' : '<'} ${kind}`, roundAll(rest));
    }
  }

  private open(): void {
    this.window = [];
    this.sink.setTimer(() => this.close(), this.windowMs);
  }

  private close(): void {
    const w = this.window;
    this.window = null;
    if (!w) return;
    const outs = w.filter(r => r.dir === 'out'),
      ins = w.filter(r => r.dir === 'in');
    const rtts = ins.flatMap(r => (r.rttMs === undefined ? [] : [r.rttMs])).sort((a, b) => a - b);
    const q = (p: number) => (rtts.length ? rtts[Math.min(rtts.length - 1, Math.floor(p * rtts.length))]! : 0);
    this.sink.log('BRIDGE window', {
      out: countBy(outs, r => (r.parts ? `${r.kind}:${r.parts}` : r.kind)),
      outKB: Math.round(outs.reduce((s, r) => s + (r.bytes ?? 0), 0) / 102.4) / 10,
      maxMsgKB: Math.round(Math.max(0, ...outs.map(r => r.bytes ?? 0)) / 102.4) / 10,
      serializeMs: Math.round(outs.reduce((s, r) => s + (r.serializeMs ?? 0), 0) * 10) / 10,
      rttP50: Math.round(q(0.5) * 10) / 10,
      rttMax: Math.round((rtts.at(-1) ?? 0) * 10) / 10,
      in: countBy(ins, r => (r.reason ? `${r.kind}:${r.reason}` : r.kind)),
    });
  }
}

/** UTF-8 bytes of a string without encoding it (what crosses the bridge; `length` counts UTF-16 units, so CJK names undercount). */
export function utf8Bytes(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c < 0xdc00 && i + 1 < s.length && (s.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
      n += 4;
      i++;
    } else n += 3;
  }
  return n;
}

function countBy(recs: readonly BridgeRecord[], key: (r: BridgeRecord) => string): string {
  const m = new Map<string, number>();
  for (const r of recs) m.set(key(r), (m.get(key(r)) ?? 0) + 1);
  return (
    [...m]
      .sort((a, b) => b[1] - a[1])
      .map(([k, n]) => `${k}×${n}`)
      .join(',') || '-'
  );
}

function roundAll(o: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === 'number' ? Math.round(v * 10) / 10 : v]));
}

/** The trace for this page. It records only while perf logging is on (perf.ts `perfOn`: dev and perf builds). */
export function defaultBridgeTrace(): BridgeTrace {
  return new BridgeTrace({
    enabled: perfOn,
    now: nowMs,
    log: (label, extra) => tlog(label, undefined, extra),
    setTimer: (fn, ms) => setTimeout(fn, ms),
    verbose: () => perfFlag('bridgelog'),
  });
}
