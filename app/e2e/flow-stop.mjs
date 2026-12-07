import { spawnSync } from 'node:child_process';
import { once } from 'node:events';

function signal(pid, name) {
  try {
    process.kill(pid, name);
    return true;
  } catch (error) {
    return error.code === 'ESRCH';
  }
}

// The flow and Chromium use separate groups on POSIX. Stop the flow first so
// it cannot launch another browser while we find and kill its descendants.
function killTree(pid) {
  if (process.platform === 'win32') {
    const killed =
      spawnSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { timeout: 3000, killSignal: 'SIGKILL', windowsHide: true }).status ===
      0;
    if (!killed) signal(pid, 'SIGKILL');
    return killed;
  }
  const stopped = signal(-pid, 'SIGSTOP');
  const tree = spawnSync('ps', ['-axo', 'pid=,ppid=,pgid='], {
    encoding: 'utf8',
    timeout: 2000,
    killSignal: 'SIGKILL',
    maxBuffer: 2 * 1024 * 1024,
  });
  let complete = stopped && tree.status === 0;
  if (tree.status === 0) {
    const byParent = new Map();
    for (const line of tree.stdout.split('\n')) {
      const [id, parent, group] = line.trim().split(/\s+/).map(Number);
      if (!id || !Number.isInteger(parent) || !group) continue;
      if (!byParent.has(parent)) byParent.set(parent, []);
      byParent.get(parent).push({ id, group });
    }
    const children = [{ id: pid, group: pid }];
    for (const entry of children) children.push(...(byParent.get(entry.id) ?? []));
    const groups = new Set(children.filter(entry => entry.id === entry.group).map(entry => entry.group));
    for (const group of groups) {
      if (group !== pid) complete = signal(-group, 'SIGKILL') && complete;
    }
    for (const entry of children) {
      if (!groups.has(entry.group)) complete = signal(entry.id, 'SIGKILL') && complete;
    }
  }
  return signal(-pid, 'SIGKILL') && complete;
}

const running = child => child.pid !== undefined && child.exitCode === null && child.signalCode === null;

export function forceStopFlow(child) {
  return !running(child) || killTree(child.pid);
}

async function waitForExit(exited, waitMs) {
  let timer;
  try {
    return await Promise.race([exited.then(() => true), new Promise(resolve => (timer = setTimeout(() => resolve(false), waitMs)))]);
  } finally {
    clearTimeout(timer);
  }
}

export async function stopFlow(child, { gracefulMs = 5000, secondSignalMs = 2000, reapMs = 3000 } = {}) {
  if (!running(child)) return true;
  const exited = once(child, 'exit');
  if (process.platform !== 'win32') {
    // Playwright handles the first interrupt by asking Chromium to close, and
    // the second by force-killing it. A stopped Node process can handle neither.
    signal(-child.pid, 'SIGINT');
    if (await waitForExit(exited, gracefulMs)) return true;
    signal(-child.pid, 'SIGINT');
    if (await waitForExit(exited, secondSignalMs)) return true;
  }
  const killed = forceStopFlow(child);
  return (await waitForExit(exited, reapMs)) && killed;
}
