// Runs the iOS app's plain Swift test programs (tests/native/*.swift). Each one names the app sources it compiles with on its
// "// Run with swiftc <sources> -o …" line, so a new test only needs that header. Presubmit runs this on macOS when swiftc is present.
//   node scripts/native-swift-tests.mjs
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const app = fileURLToPath(new URL('..', import.meta.url));
const dir = join(app, 'tests/native');
const out = mkdtempSync(join(tmpdir(), 'tpbus-native-'));
let failed = 0;
try {
  for (const f of readdirSync(dir).filter(n => n.endsWith('.swift'))) {
    const header = readFileSync(join(dir, f), 'utf8').match(/^\/\/ Run with swiftc (.+?) -o /m);
    if (!header) {
      console.error(`${f}: no "// Run with swiftc <sources> -o" line naming the sources it compiles with`);
      failed++;
      continue;
    }
    const exe = join(out, f.replace(/\.swift$/, ''));
    const build = spawnSync('swiftc', [...header[1].split(/\s+/), '-o', exe], { cwd: app, stdio: 'inherit' });
    const run = build.status === 0 ? spawnSync(exe, [], { cwd: app, stdio: 'inherit' }) : null;
    if (build.status !== 0 || run?.status !== 0) {
      console.error(`${f}: ${build.status !== 0 ? 'did not compile' : 'failed'}`);
      failed++;
    }
  }
} finally {
  rmSync(out, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
