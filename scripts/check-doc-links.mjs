// Fails when a relative link in a living Markdown doc points at a file that does not exist.
// Archived docs (docs/archive/) and data notes under app/data/ are not checked: they are snapshots.
//   node scripts/check-doc-links.mjs
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { ROOT } from './lib.mjs';

// scripts/public-overlay/: files of the public export (scripts/export-public.mjs), linked from its root and checked there.
// scripts/superproject/: the private root's files after the cutover (scripts/split-cutover.mjs), linked from that layout.
const SKIP = [/^docs\/archive\//, /^app\/data\//, /node_modules\//, /^scripts\/public-overlay\//, /^scripts\/superproject\//];
const files = execFileSync('git', ['ls-files', '*.md'], { cwd: ROOT, encoding: 'utf8' })
  .split('\n')
  .filter(f => f && !SKIP.some(r => r.test(f)));
let bad = 0;
for (const file of files) {
  const text = readFileSync(join(ROOT, file), 'utf8')
    .replace(/```[\s\S]*?```/g, '')
    .replace(/`[^`\n]*`/g, '');
  for (const m of text.matchAll(/\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
    const target = m[1].split('#')[0];
    if (!target || /^[a-z]+:/i.test(target)) continue;
    const path = target.startsWith('/') ? join(ROOT, target) : resolve(ROOT, dirname(file), decodeURI(target));
    if (!existsSync(path)) {
      console.error(`${file}: broken link ${m[1]}`);
      bad++;
    }
  }
}
if (bad) {
  console.error(`${bad} broken link(s) in ${files.length} docs`);
  process.exit(1);
}
console.log(`doc links ok (${files.length} docs)`);
