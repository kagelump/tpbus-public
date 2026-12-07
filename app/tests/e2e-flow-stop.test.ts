import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
// @ts-expect-error The standalone Node e2e runner is plain JavaScript.
import { stopFlow } from '../e2e/flow-stop.mjs';

it.skipIf(process.platform === 'win32')(
  'kills a detached browser group when the flow cannot handle interrupts',
  { timeout: 12_000 },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tpbus-flow-stop-'));
    const fixture = join(dir, 'flow.mjs');
    const pidFile = join(dir, 'browser.pid');
    writeFileSync(
      fixture,
      `import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' });
process.kill(child.pid, 'SIGSTOP');
process.on('SIGINT', () => {}); // Model a flow that cannot run Playwright's cleanup.
writeFileSync(process.argv[2], String(child.pid));
process.kill(process.pid, 'SIGSTOP');`,
    );
    const child = spawn(process.execPath, [fixture, pidFile], { detached: true, stdio: 'ignore' });
    const state = (pid: number) => (spawnSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' }).stdout ?? '').trim();
    try {
      await expect.poll(() => existsSync(pidFile) && state(child.pid!).startsWith('T'), { timeout: 5000 }).toBe(true);
      const browser = Number(readFileSync(pidFile, 'utf8'));
      expect(await stopFlow(child, { gracefulMs: 50, secondSignalMs: 50 })).toBe(true);
      await expect.poll(() => state(browser)).toMatch(/^(?:$|Z)/);
    } finally {
      if (existsSync(pidFile)) {
        const browser = Number(readFileSync(pidFile, 'utf8'));
        if (state(browser).match(/^[STIR]/)) process.kill(-browser, 'SIGKILL');
      }
      if (child.exitCode === null && child.signalCode === null && child.pid) process.kill(-child.pid, 'SIGKILL');
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
