// Fails when Swift code builds a MapLibre expression function from an NSExpression format string, e.g.
//   NSExpression(format: "mgl_interpolate:withCurveType:parameters:stops:($zoomLevel, 'linear', nil, %@)", stops)
// Foundation's format parser has to find MapLibre's mgl_/MLN_ functions by name, and on iOS 26.5 (App Review's device) it can't:
// the build crashed at map load with "Unable to parse function name 'mgl_interpolate:…' into supported selector". The iOS
// simulator accepts the same string, so the native e2e flows never saw it. Build such expressions from style JSON instead,
// `NSExpression(mglJSONObject: ["interpolate", ["linear"], ["zoom"], …])`, or with the MapLibre initialisers
// (`NSExpression(forMLNInterpolating:…)`). Foundation's own format functions (TERNARY, CAST, arithmetic) are fine.
//   node scripts/check-nsexpression.mjs
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './lib.mjs';

const files = execFileSync('git', ['ls-files', '*.swift', '*.m', '*.mm'], { cwd: ROOT, encoding: 'utf8' })
  .split('\n')
  .filter(f => f && !f.includes('node_modules/'));
const FORMAT = /(?:NSExpression\(\s*format:|expressionWithFormat:)\s*@?"((?:[^"\\]|\\.)*)"/g;
const CUSTOM = /\b(?:mgl_|MLN_)\w*/;
let bad = 0;
for (const file of files) {
  const text = readFileSync(join(ROOT, file), 'utf8');
  for (const m of text.matchAll(FORMAT)) {
    const fn = m[1].match(CUSTOM);
    if (!fn) continue;
    const line = text.slice(0, m.index).split('\n').length;
    console.error(`${file}:${line}: NSExpression format string calls ${fn[0]}; build it with NSExpression(mglJSONObject:) instead`);
    bad++;
  }
}
if (bad) {
  console.error(`${bad} MapLibre function(s) in NSExpression format strings (scripts/check-nsexpression.mjs says why)`);
  process.exit(1);
}
