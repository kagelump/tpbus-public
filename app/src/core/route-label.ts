// A route label split at its first digit run: head + number + suffix (紅 28 直, '' 605 副, F 152 -0600, 市民小巴 12 ''). Shared by search
// scoring and the route keypad (core/route-keys.ts) so both read a label the same way. Pure.

export interface LabelParts {
  /** Text before the first digit run ('' for plain numbers, 紅, F, 市民小巴 …). The whole label when it has no digit. */
  head: string;
  /** The first digit run; '' for a route named without a number. */
  stem: string;
  /** Everything after it (副, 區, 承德, -0600, Express …). */
  suffix: string;
}
const PARTS = /^(\D*?)(\d+)(.*)$/su;
/** Split a label at its first digit run. NFKC first, so full-width digits typed through an input method count as digits. */
export function labelParts(label: string): LabelParts {
  const s = label.normalize('NFKC');
  const m = PARTS.exec(s);
  return m ? { head: m[1]!, stem: m[2]!, suffix: m[3]! } : { head: s, stem: '', suffix: '' };
}
