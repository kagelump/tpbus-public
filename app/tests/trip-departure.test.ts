// Before boarding: when to set out for the trip's own bus, that it may be missed, and, by a timetable alone, that it should have left.
import { describe, expect, it } from 'vitest';
import { buildTransitNetwork } from '../src/core/planner/network';
import { plan } from '../src/core/planner/router';
import type { RideLeg } from '../src/core/planner/router';
import type { BusRow } from '../src/core/trip/buses';
import { DepartureWatch } from '../src/core/trip/departure';
import type { TripFix, TripState } from '../src/core/trip/trip';
import type { ArrivalsResult, StaticIndex } from '../src/core/types';
import type { PresenceEvent } from '../src/ports';
import { TripController } from '../src/features/trip/controller';
import { LeaveNotifier, type LeaveBridge } from '../src/features/trip/leave-notice';
import type { LeaveNotice } from '../src/core/ride-reminder';
import { tripAwayHtml, tripSheetHtml } from '../src/features/trip/view';

const MIN = 60_000;
/** Friday 2026-12-11, 21:19 in Taipei. */
const T0 = Date.UTC(2026, 11, 11, 13, 19);
const at = (x: number) => ({ lat: 25, lon: 121.5 + x / (111_195 * Math.cos((25 * Math.PI) / 180)) });

/** A coach at these minutes past T0; a second route of the same stops at `other`. */
function network(leaves: number[], other: number[]) {
  const routes = { 'thb:1819': leaves, ...(other.length ? { 'thb:1820': other } : {}) };
  const visits = (id: string) =>
    Array.from({ length: 6 }, (_, i) => ({ routeId: id, direction: 0, stopId: `${id}s${i}`, seq: i, locationId: `L${i}`, name: `S${i}` }));
  const ids = Object.keys(routes);
  return {
    version: 1,
    builtAt: 0,
    sourceUpdatedAt: '',
    locations: Object.fromEntries(
      visits('x').map((v, i) => [v.locationId, { id: v.locationId, name: v.name, address: '', bearing: 'E', ...at(9000 * i) }]),
    ),
    routes: Object.fromEntries(ids.map(id => [id, { id, name: id.slice(4), departure: '', destination: '', operator: '' }])),
    sequences: Object.fromEntries(ids.map(id => [`${id}:0`, visits(id)])),
    visitsByLocation: Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`L${i}`, ids.map(id => visits(id)[i]!)])),
    intercity: {
      live: {},
      timetable: Object.fromEntries(
        Object.entries(routes).map(([id, ms]) => [
          `${id}:0`,
          {
            trips: ms.map(m => ({ days: 127, at: visits(id).map((_, i) => 21 * 60 + 19 + m + i * 10), sub: '' })),
            headways: [],
            noService: [],
          },
        ]),
      ),
      regions: [],
      builds: {},
    },
    stats: {},
  } as unknown as StaticIndex;
}

interface Way {
  leaves?: number[];
  other?: number[];
  /** Metres before the stop, by minutes past T0. */
  from: (min: number) => number;
  accuracy?: number;
  /** The live site's seconds to the coach. */
  live?: (min: number) => number | null;
  /** The live site lists the coach at this minute, not set out yet. */
  site?: number | ((min: number) => number | undefined);
  until: number;
  lang?: 'en' | 'zh-Hant';
  /** The phone is locked between these minutes. */
  locked?: [number, number];
  /** The phone's own notice. */
  phone?: LeaveBridge;
}
/** What the trip says at the top, from which minute on. */
async function trip({
  leaves = [11, 41, 71],
  other = [],
  from,
  accuracy = 10,
  live = () => null,
  site,
  until,
  lang = 'en',
  locked,
  phone,
}: Way) {
  const index = network(leaves, other);
  const net = buildTransitNetwork(index);
  let now = T0,
    onFix: (f: TripFix) => void = () => {},
    timers: { at: number; fn: () => void }[] = [],
    hidden = false,
    tell: (e: PresenceEvent) => void = () => {};
  const min = () => (now - T0) / MIN;
  let last: TripFix = { ...at(-from(0)), at: now, accuracy };
  const c = new TripController({
    index: () => index,
    network: () => net,
    lang: () => lang,
    now: () => now,
    arrivals: () => {
      const s = live(min());
      const listedAt = typeof site === 'function' ? site(min()) : site;
      const row = { routeId: 'thb:1819', stopId: 'thb:1819s0', tier: 'mid', status: 'eta', etaSeconds: s, sourceUpdatedAt: now };
      const listed = {
        ...row,
        etaSeconds: null,
        tier: 'scheduled',
        scheduledAt: T0 + (listedAt ?? 0) * MIN,
        siteListed: true,
        fallback: 'none',
      };
      return Promise.resolve({
        arrivals: listedAt !== undefined ? [listed] : s === null ? [] : [row],
        sourceUpdatedAt: now,
      } as unknown as ArrivalsResult);
    },
    fix: () => last,
    onFix: fn => ((onFix = fn), () => {}),
    presence: { hidden: () => hidden, subscribe: fn => ((tell = fn), () => {}) },
    after: (ms, fn) => {
      const t = { at: now + ms, fn };
      timers.push(t);
      return () => void (timers = timers.filter(y => y !== t));
    },
  });
  if (phone)
    c.leave = new LeaveNotifier(
      () => phone,
      () => c.alertChanged(),
    );
  const to = at(45_000);
  const ways = plan(net, { from: at(-from(0)), to, departAt: now }).itineraries;
  c.start(
    { name: 'Yilan', ...to },
    ways.find(i => i.legs.some(l => l.kind === 'bus' && l.routeId === 'thb:1819'))!,
  );
  const said: [number, string][] = [];
  const pills = new Map<string, string>();
  const sheets: string[] = [];
  while (min() < until) {
    now += 10_000;
    const lock = !!locked && min() >= locked[0] && min() < locked[1];
    if (lock !== hidden) {
      hidden = lock;
      tell(lock ? 'hidden' : 'visible');
    }
    if (!lock) onFix((last = { ...at(-from(min())), at: now, accuracy }));
    const due = timers.filter(t => t.at <= now);
    timers = timers.filter(t => t.at > now);
    for (const t of due) t.fn();
    for (let k = 0; k < 8; k++) await Promise.resolve();
    if (lock) continue;
    const v = c.view.get()!;
    sheets.push(tripSheetHtml(v, lang));
    const text = ('depart' in v.now && v.now.depart?.text) || '';
    if (text) {
      expect(tripSheetHtml(v, lang).replace(/<[^>]+>/g, '')).toContain(text);
      pills.set(text, tripAwayHtml(v, lang));
    }
    if (text !== (said.at(-1)?.[1] ?? '')) said.push([Math.round(min() * 10) / 10, text]);
  }
  return { c, said, pills, sheets, words: said.map(s => s[1]) };
}

describe('the trip’s own bus, before boarding', () => {
  it('a rider who stays away: leave by, leave now, might miss, should have left; then the next one', async () => {
    const { said, pills } = await trip({ from: () => 150, until: 22 });
    expect(said.map(s => s[1])).toEqual([
      'Leave by 21:27',
      'Head there now to catch the 1819',
      'Might miss the 21:30 · next 22:00',
      'May have missed the 21:30 · next 22:00',
      'The 21:30 should have left · next 22:00',
      'Leave by 21:57',
    ]);
    const [, now, miss, , gone, next] = said.map(s => s[0]);
    expect(now).toBeGreaterThan(6);
    expect(miss).toBeGreaterThan(9);
    expect(miss).toBeLessThan(11);
    expect(gone).toBeCloseTo(14, 0);
    expect(next! - gone!).toBeCloseTo(5, 0);
    const pill = (t: string) => pills.get(t)!;
    expect(pill('Leave by 21:27')).toMatch(/tp-msg">Leave by 21:27/);
    expect(pill('Leave by 21:27')).not.toContain('is-warn');
    expect(pill('The 21:30 should have left · next 22:00')).toMatch(/is-warn.*tp-msg">21:30 should have left/);
  });
  describe('the phone says when it is time to go', () => {
    const phone = (set = true) => {
      const log: (LeaveNotice | null)[] = [];
      const bridge: LeaveBridge = {
        setLeaveNotice: async n => (log.push(n), { set }),
        clearLeaveNotice: async () => void log.push(null),
      };
      return { log, bridge, now: () => log.at(-1) };
    };
    const clock = (h: number, m: number) => T0 + ((h - 21) * 60 + m - 19) * MIN;

    it('at two minutes before the last moment, in words of its own; taken back when the trip says to go', async () => {
      const p = phone();
      await trip({ from: () => 150, until: 1, phone: p.bridge });
      expect(p.now()).toEqual({
        at: clock(21, 25),
        until: clock(21, 28),
        gone: clock(21, 30),
        by: clock(21, 27),
        title: 'Leave now for the 21:30 bus 1819',
        early: 'Leave by 21:27 for the 21:30 bus 1819',
        body: 'If you haven’t left yet: about 3 min walk to S0.',
      });
      expect(p.log.filter(n => n)).toHaveLength(1); // not again at each position
      await trip({ from: () => 150, until: 8, phone: p.bridge });
      expect(p.now()).toBeNull();
    });

    it('in Chinese', async () => {
      const p = phone();
      await trip({ from: () => 150, until: 1, phone: p.bridge, lang: 'zh-Hant', leaves: [11] });
      expect(p.now()).toMatchObject({
        title: '現在出發，搭 21:30 的 1819',
        early: '最晚 21:27 出發，搭 21:30 的 1819',
        body: '還沒出發的話，走到「S0」約 3 分。這是末班車。',
      });
    });

    it('also with the phone locked before that; back in the app, a notice shown goes', async () => {
      const p = phone();
      await trip({ from: () => 150, until: 9, locked: [2, 8], phone: p.bridge });
      expect(p.log.filter(n => n)).toHaveLength(1);
      expect(p.now()).toBeNull();
    });

    it('not once the rider has ended the trip', async () => {
      const p = phone();
      const { c } = await trip({ from: () => 150, until: 1, phone: p.bridge });
      expect(p.now()).not.toBeNull();
      c.end();
      expect(p.now()).toBeNull();
    });

    it('not at the stop', async () => {
      const p = phone();
      await trip({ from: () => 5, until: 5, phone: p.bridge });
      expect(p.log.every(n => n === null)).toBe(true);
    });

    it('and the trip says whether it will', async () => {
      const small = async (bridge?: LeaveBridge) => {
        const { sheets } = await trip({ from: () => 150, until: 1, ...(bridge ? { phone: bridge } : {}) });
        const says = (t: string) => sheets.at(-1)!.includes(t);
        expect(says('The app won’t tell you when to go')).not.toBe(says('We’ll notify you when it’s time to go'));
        return says('We’ll notify you when it’s time to go');
      };
      expect(await small()).toBe(false);
      expect(await small(phone(false).bridge)).toBe(false);
      expect(await small({ setLeaveNotice: () => Promise.reject(new Error('not implemented')) })).toBe(false);
      expect(await small(phone().bridge)).toBe(true);
    });
  });

  it('in Chinese', async () => {
    const { words } = await trip({ from: () => 150, until: 15, lang: 'zh-Hant' });
    expect(words).toEqual([
      '最晚 21:27 出發',
      '現在走過去才趕得上 1819',
      '可能趕不上 21:30 · 下一班 22:00',
      '可能已錯過 21:30 · 下一班 22:00',
      '21:30 這班應已開走 · 下一班 22:00',
    ]);
  });
  it('at the stop: may be late for ten minutes, then should have left for five', async () => {
    const { said } = await trip({ from: () => 0, until: 30 });
    expect(said).toEqual([
      [12, 'The 21:30 may be late · next 22:00'],
      [21, 'The 21:30 should have left · next 22:00'],
      [26, ''],
    ]);
  });
  it('by poor positions, nothing of a bus that looks out of reach', async () => {
    const { words } = await trip({ from: () => 900, accuracy: 60, until: 13 });
    expect(words).toEqual([]);
  });
  it('locked while it went: told once unlocked, for as long', async () => {
    const { said } = await trip({ from: () => 150, until: 32, locked: [2, 20] });
    expect(said.slice(1, 3)).toEqual([
      [20, 'The 21:30 should have left · next 22:00'],
      [25, 'Leave by 21:57'],
    ]);
  });
  it('at the stop, some minutes late: it may be late, whatever was said on the way', async () => {
    const walked = await trip({ from: m => (m < 15 ? 150 : 0), until: 20 });
    expect(walked.words.slice(-2)).toEqual(['The 21:30 should have left · next 22:00', 'The 21:30 may be late · next 22:00']);
    const unlocked = await trip({ from: m => (m < 13 ? 150 : 0), until: 20, locked: [2, 15] });
    expect(unlocked.words).toEqual(['Leave by 21:27', 'The 21:30 may be late · next 22:00']);
  });
  it('a live time that stops coming still counts', async () => {
    const live = (to: number, gone: [number, number]) => (m: number) => (m >= gone[0] && m < gone[1] ? null : (to - m) * 60);
    const { words } = await trip({ from: () => 150, live: live(19, [13, 15]), until: 18 });
    expect(words.join()).not.toMatch(/21:30|should/);
    const later = await trip({ from: () => 150, live: live(23, [14, 18]), until: 20 });
    expect(later.words.join()).not.toMatch(/21:30|21:5\d|should/);
    const ended = await trip({ from: () => 150, live: live(14, [10, 99]), until: 22 });
    expect(ended.words.join()).not.toMatch(/the 21:30|should/i);
  });
  it('a live time that comes nearer: one clock, not two by turns', async () => {
    const { words } = await trip({ from: () => 150, live: m => (12.8 - m) * 60, until: 12 });
    // Its first line is by the timetable, before the site's first answer: a minute or so off, and early.
    expect(words).toEqual(['Leave by 21:27', 'Head there now to catch the 1819', 'Might miss the 21:30 · next 22:00', '']);
  });
  it('the site has it some minutes later than the timetable: the same bus, and not gone while the site lists it', async () => {
    const { words } = await trip({ from: () => 150, site: 17, until: 19 });
    expect(words.join()).not.toMatch(/21:30|should/);
    const { said } = await trip({ from: () => 150, site: 11, until: 14.5 });
    expect(said.at(-1)![1]).toBe('');
  });
  it('the site’s own time stops coming: the timetable’s earlier one does not come back', async () => {
    for (const gone of [
      [8, 99],
      [13, 99],
      [11, 15],
    ] as const) {
      const site = (m: number) => (m >= gone[0] && m < gone[1] ? undefined : 17);
      const { words } = await trip({ from: () => 150, site, until: 19 });
      expect(words.slice(1).join()).not.toMatch(/21:30|should/);
    }
  });
  it('nor a later one, when the site had it early', async () => {
    for (const gone of [5, 7.5]) {
      const site = (m: number) => (m >= gone ? undefined : 7);
      const { words } = await trip({ from: () => 150, site, until: 10 });
      expect(words.join()).toMatch(/21:26/);
      expect(words.join()).not.toMatch(/21:27|21:30/);
    }
  });
  it('while another bus’s time cannot be read, its own goes on', async () => {
    const watch = new DepartureWatch();
    const leg = { kind: 'bus', routeId: 'A', direction: 0, from: { locationId: 'S', ...at(0) } } as unknown as RideLeg;
    const rows = [
      { routeId: 'A', direction: 0, boarding: 0, alighting: 1, time: { kind: 'listed', at: T0 + 11 * MIN } },
      { routeId: 'B', direction: 0, boarding: 0, alighting: 1, time: { kind: 'updating' } },
    ] as BusRow[];
    const say = (min: number, first = rows) => {
      const now = T0 + min * MIN;
      const walk = { kind: 'walk', departAt: now, arriveAt: now + 2 * MIN };
      const s = { stage: 'walk', bus: 1, itinerary: { legs: [walk, leg] }, last: { ...at(-150), at: now, accuracy: 8 } };
      return watch.of(s as unknown as TripState, leg, first, now)?.kind;
    };
    expect([1, 6, 8, 10.5].map(m => say(m))).toEqual(['leaveBy', 'leaveBy', 'leaveNow', 'mightMiss']);
    // One that was seen near it still is.
    watch.clear();
    expect(say(1, [rows[0]!, { ...rows[1]!, time: { kind: 'live', min: 12 } }])).toBeUndefined();
    expect(say(2)).toBeUndefined();
    // An old time is what is left of it by now, whatever its age.
    watch.clear();
    expect(say(8, [rows[0]!, { ...rows[1]!, time: { kind: 'old', min: 3, ageMin: 5 } }])).toBeUndefined();
  });
  it('steps about near the stop: one word, not two by turns', async () => {
    const { words } = await trip({ from: m => (m < 12.5 ? 0 : Math.round(m * 6) % 2 ? 70 : 95), until: 20 });
    expect(words).toEqual(['The 21:30 may be late · next 22:00']);
  });
  it('a coach every ten minutes: no line for each', async () => {
    const { words } = await trip({ from: () => 150, leaves: [11, 21, 31, 41, 51], until: 40 });
    expect(words).toEqual([]);
  });
  it('time to go for the next one comes before what is said of the last', async () => {
    const { words } = await trip({ from: () => 150, leaves: [11, 29, 60], until: 28, locked: [2, 22] });
    expect(words).toEqual([
      'Leave by 21:27',
      'The 21:30 should have left · next 21:48',
      'Leave by 21:45',
      'Head there now to catch the 1819',
      'Might miss the 21:48 · last 22:19',
    ]);
  });
  it('a live time is that bus, late: nothing of a timetable', async () => {
    const { words } = await trip({ from: () => 0, live: m => (m > 8 && m < 17 ? (17 - m) * 60 : null), until: 17 });
    expect(words).toEqual([]);
  });
  it('another bus of the ride soon: no rush', async () => {
    const { words } = await trip({ from: () => 150, other: [16, 31, 46], until: 14 });
    expect(words).toEqual([]);
  });
  it('the day’s last: named so, and past its time it keeps its own words', async () => {
    const { words } = await trip({ from: () => 150, leaves: [11], until: 25 });
    expect(words.filter(w => /late|should/.test(w))).toEqual([]);
    expect(words[0]).toBe('Leave by 21:27');
  });
});
