// The watcher after the get-off alert (native/ride-reminder/passed.c, which both phones run): a bus that carries the rider past the stop,
// and everything that must not look like it. Compiled with the system's C compiler; skipped where there is none.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Frame } from '../src/core/geometry/frame';

const hasCc = (() => {
  try {
    execFileSync('cc', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();
const frame = new Frame(25.05, 121.52);
type Point = [x: number, y: number];
const NOT = -1,
  OFF = -2;

let dir = '',
  driver = '';
beforeAll(() => {
  if (!hasCc) return;
  dir = mkdtempSync(join(tmpdir(), 'tpbus-passed-'));
  driver = join(dir, 'driver');
  const src = (rel: string) => fileURLToPath(new URL(rel, import.meta.url));
  const files = [src('../native/ride-reminder/passed.c'), src('native/ride_passed_driver.c')];
  execFileSync('cc', ['-std=c99', '-Wall', '-Wextra', '-Werror', ...files, '-lm', '-o', driver]);
});
afterAll(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

interface Fix {
  at: Point;
  s: number;
  accuracy?: number;
  speed?: number;
}
/** What it says after each fix; null: it refuses the way. */
function watch(way: Point[], destination: number, fixes: Fix[]): number[] | null {
  const input = [
    `way ${way.length} ${destination}`,
    ...way.map(([x, y]) => `${frame.lon(x)} ${frame.lat(y)}`),
    ...fixes.map(f => `fix ${frame.lon(f.at[0])} ${frame.lat(f.at[1])} ${f.accuracy ?? 8} ${1e12 + f.s * 1000} ${f.speed ?? 'nan'}`),
  ];
  const [made, ...said] = execFileSync(driver, { input: `${input.join('\n')}\n` })
    .toString()
    .trim()
    .split('\n');
  return made === 'ok' ? said.map(Number) : null;
}
/** Along these points at `mps`, a fix every 2 s from `s` on. */
function go(path: Point[], mps: number, s = 0, more: Partial<Fix> = {}): Fix[] {
  const out: Fix[] = [];
  let rest = 0;
  for (let i = 1; i < path.length; i++) {
    const [a, b] = [path[i - 1]!, path[i]!];
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    for (; rest <= length; rest += mps * 2) {
      const t = rest / length;
      out.push({ at: [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])], s: s + out.length * 2, ...more });
    }
    rest -= length;
  }
  return out;
}
const stay = (at: Point, seconds: number, s: number): Fix[] =>
  Array.from({ length: Math.ceil(seconds / 2) }, (_, i) => ({ at, s: s + i * 2, speed: 0 }));
const after = (fixes: Fix[]) => fixes.at(-1)!.s + 2;
/** The first fix it says "passed" at, and the stop it names. */
const first = (fixes: Fix[], said: number[] | null) => {
  const i = said!.findIndex(n => n >= 0);
  return i < 0 ? null : { at: fixes[i]!.at, next: said![i] };
};

// Stops every 400 m along a straight road; the rider's is the third, at 0.
const straight: Point[] = [-800, -400, 0, 400, 800, 1200].map(x => [x, 0]);

describe.runIf(hasCc)('the bus carries the rider past the stop', () => {
  it('says so once it is 150 m beyond at a bus’s speed, and names the next stop', () => {
    const ride = go([[-600, 5], [900, 5]], 9); // prettier-ignore
    const hit = first(ride, watch(straight, 2, ride))!;
    expect(hit.at[0]).toBeGreaterThanOrEqual(150);
    expect(hit.at[0]).toBeLessThan(200);
    expect(hit.next).toBe(3);
  });

  it('waits out a light just past the stop, and names the stop after the next once that is behind too', () => {
    const near = go([[-300, 0], [100, 0]], 9); // prettier-ignore
    const held = [...near, ...stay([100, 0], 60, after(near))];
    const ride = [...held, ...go([[100, 0], [700, 0]], 9, after(held))]; // prettier-ignore
    const said = watch(straight, 2, ride);
    expect(said!.slice(0, held.length).every(n => n === NOT)).toBe(true);
    expect(first(ride, said)!.next).toBe(3);
    const slow = [
      ...held,
      ...go(
        [
          [100, 0],
          [900, 0],
        ],
        9,
        after(held),
        { accuracy: 60 },
      ).filter(f => f.at[0] < 450),
    ];
    const late = [...slow, ...go([[450, 0], [900, 0]], 9, after(slow))]; // prettier-ignore
    expect(first(late, watch(straight, 2, late))!.next).toBe(4);
  });

  it('has no stop left to name on the last stretch', () => {
    const ride = go([[-300, 0], [420, 0]], 9); // prettier-ignore
    expect(
      first(
        ride,
        watch(
          straight.slice(0, 4),
          2,
          ride.map(f => ({ ...f })),
        ),
      ) /* 150 m is not the end yet */!.next,
    ).toBe(3);
    const short: Point[] = [...straight.slice(0, 3), [220, 0]];
    expect(first(ride, watch(short, 2, ride))!.next).toBe(4);
  });

  it('says so when the phone was silent while the bus came by the stop', () => {
    const ride = [...go([[-700, 0], [-500, 0]], 9), ...go([[250, 0], [600, 0]], 9, 100)]; // prettier-ignore
    expect(first(ride, watch(straight, 2, ride))).not.toBeNull();
  });

  it('says so when the first position after the alert is past the stop already', () => {
    const ride = go([[200, 0], [600, 0]], 9); // prettier-ignore
    expect(first(ride, watch(straight, 2, ride))!.next).toBe(3);
  });
});

describe.runIf(hasCc)('nothing is said', () => {
  const quiet = (fixes: Fix[], way = straight, destination = 2) => {
    const said = watch(way, destination, fixes)!;
    expect(first(fixes, said)).toBeNull();
    return said;
  };

  it('before the stop, however the bus gets there', () => {
    quiet(go([[-800, 0], [20, 0]], 9)); // prettier-ignore
    quiet(go([[-800, 30], [100, -20]], 20)); // prettier-ignore
  });

  it('to a rider who gets off and walks on along the route, and it stops asking', () => {
    const ride = go([[-300, 0], [0, 0]], 9); // prettier-ignore
    const walk = go([[0, 0], [600, 0]], 1.4, after(ride)); // prettier-ignore
    expect(quiet([...ride, ...walk]).at(-1)).toBe(OFF);
  });

  it('to one who waits at the stop', () => {
    const ride = go([[-300, 0], [0, 0]], 9); // prettier-ignore
    expect(quiet([...ride, ...stay([10, 5], 200, after(ride))]).at(-1)).toBe(OFF);
  });

  it('to one who gets off and takes another bus on along the route', () => {
    const ride = go([[-300, 0], [0, 0]], 9); // prettier-ignore
    const wait = [...ride, ...stay([10, 5], 70, after(ride))];
    expect(quiet([...wait, ...go([[0, 0], [900, 0]], 9, after(wait))]).at(-1)).toBe(OFF); // prettier-ignore
  });

  it('to one who gets on a bicycle there', () => {
    const ride = go([[-300, 0], [0, 0]], 9); // prettier-ignore
    const wait = [...ride, ...stay([10, 5], 30, after(ride))];
    quiet([...wait, ...go([[0, 0], [900, 0]], 4.8, after(wait))]); // prettier-ignore
    quiet([...wait, ...go([[0, 0], [900, 0]], 6, after(wait), { speed: 4.8 })]); // prettier-ignore
  });

  it('three minutes after the stop, on positions too poor to go by as well', () => {
    const ride = go([[-300, 0], [0, 0]], 9); // prettier-ignore
    const inside = stay([60, 60], 200, after(ride)).map(f => ({ ...f, accuracy: 90 }));
    expect(quiet([...ride, ...inside]).at(-1)).toBe(OFF);
  });

  it('to one whose positions were all poor around the stop, and who takes another bus much later', () => {
    const ride = go([[-600, 0], [-100, 0]], 9); // prettier-ignore
    const wait = [...ride, ...stay([20, 10], 400, after(ride)).map(f => ({ ...f, accuracy: 50 }))];
    expect(quiet([...wait, ...go([[0, 0], [900, 0]], 9, after(wait))]).at(-1)).toBe(OFF); // prettier-ignore
  });

  it('to one who came by the stop unseen and stays about there', () => {
    const ride = [...go([[-700, 0], [-500, 0]], 9), ...stay([200, 0], 200, 100)]; // prettier-ignore
    expect(quiet(ride).at(-1)).toBe(OFF);
  });

  it('on poor positions, or where the phone itself measures no speed', () => {
    quiet(go([[-600, 0], [900, 0]], 9, 0, { accuracy: 40 })); // prettier-ignore
    quiet(go([[-600, 0], [900, 0]], 9, 0, { speed: 1 })); // prettier-ignore
  });

  it('where the bus goes back the way it came', () => {
    quiet(go([[-600, 0], [0, 0], [-900, 0]], 9), [[-800, 0], [-400, 0], [0, 0], [-400, 20], [-800, 20]]); // prettier-ignore
  });

  it('where the bus comes by the later road before the stop', () => {
    // Past the end of a side road, up it and back to the stop, then on: the first time by is not past the stop.
    const way: Point[] = [[-800, 0], [500, 0], [500, 600], [0, 600], [0, 0], [500, 30], [1000, 30]]; // prettier-ignore
    quiet(go([[-800, 0], [500, 0], [500, 600]], 9), way, 4); // prettier-ignore
  });

  it('of a route that ends at the stop, starts there, or has no place for one', () => {
    expect(watch(straight, 5, [])).toBeNull();
    expect(watch(straight, 0, [])).toBeNull();
    expect(watch([[0, 0], [NaN, 0], [400, 0]], 1, [])).toBeNull(); // prettier-ignore
  });
});
