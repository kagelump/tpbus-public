// Fails when a file listed in scripts/file-size-limits.json has more lines than its limit. The listed files are the ones that grew by
// accretion (the app root gained about 620 lines in two days in Dec 2026, with no unit test reaching it): new code belongs in a module
// of its own. When a file shrinks, this says so, and the limit is lowered to match in the same change, so the gain is kept.
//   node scripts/check-file-sizes.mjs
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './lib.mjs';

const { limits } = JSON.parse(readFileSync(join(ROOT, 'scripts/file-size-limits.json'), 'utf8'));
let over = 0;
for (const [file, limit] of Object.entries(limits)) {
  const lines = readFileSync(join(ROOT, file), 'utf8').split('\n').length - 1;
  if (lines > limit) {
    console.error(`${file}: ${lines} lines, over its limit of ${limit}. Move the new code into a module of its own (AGENTS.md).`);
    over++;
  } else if (lines < limit) {
    console.log(`${file}: ${lines} lines, ${limit - lines} under its limit: lower it to ${lines} in scripts/file-size-limits.json`);
  }
}
if (!over) console.log(`file sizes ok (${Object.keys(limits).length} files)`);
process.exit(over ? 1 : 0);
