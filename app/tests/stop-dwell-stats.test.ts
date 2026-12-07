import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';

// The dwell statistics extractor is Python (it reads the observatory's TDX archive with duckdb). Its test runs here when a Python with duckdb can be found:
// $TPBUS_PYTHON, the repo .venv (npm run setup), the observatory venv, or python3. Otherwise it is skipped (the offline pipeline is not needed to run the app).
const candidates = [process.env.TPBUS_PYTHON, '../.venv/bin/python', '../observatory/.venv/bin/python', 'python3'].filter(
  (c): c is string => !!c,
);
const py = candidates.find(c => spawnSync(c, ['-c', 'import duckdb'], { stdio: 'ignore' }).status === 0);

describe.skipIf(!py)('scripts/stop-dwell-stats.py', () => {
  it('assigns events to the Taipei-local hour for UTC and non-UTC timestamps, and measures dwell as arrival to next departure', () => {
    const r = spawnSync(py!, ['scripts/test_stop_dwell_stats.py'], { encoding: 'utf8' });
    expect(r.stderr + r.stdout).toContain('OK');
    expect(r.status).toBe(0);
  });
});
