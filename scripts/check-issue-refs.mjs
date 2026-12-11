#!/usr/bin/env node
// Refuses issue numbers from the private tracker in what a pull request adds. This repo is public, and its code, commits and PR text
// must not point at issues that only exist in the private repo: a reader here cannot follow them.
//   node scripts/check-issue-refs.mjs BASE..HEAD     # CI runs it on every pull request (ci.yml); PR_TEXT adds the PR title and body
// A bare `#N` cannot be told from one of ours in general, so a line a commit adds, a commit message or PR_TEXT is refused when it has
// a `#N` (2 to 4 digits) above this repo's highest issue or PR number, unless `#N` is already in the text the commit starts from (older
// docs keep such references, and moving a line that has one is fine). A `kagelump/tpbus#N` reference is always refused. Not counted:
// `&#N;` entities, `/#N` URL fragments, a number in quotes (`'#272'`), one followed by a letter, digit or `-` (`#333333`, `#1a2b`),
// and a CSS value (`color: #222;`). The highest number comes from GitHub (gh api); MAX_ISSUE sets it. Write "the walking graph work"
// or link a public issue instead of a private number.
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const REPO = 'kagelump/tpbus-public';
const PRIVATE_REPO_REF = /\bkagelump\/tpbus#\d+/g;
const ISSUE_REF = /(?<![\w&/#'"])#(\d{2,4})(?![\w-])/g;
const CSS_VALUE = /[a-z-]+:\s*#\d+\s*(?:;|}|!important)$/;
const git = args => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 1 << 30 });

/** The `#N` numbers in `text` that may be issue or PR references. */
export function issueRefs(text) {
  return [...text.matchAll(ISSUE_REF)]
    .filter(m => {
      const end = m.index + m[0].length;
      const after = /^\s*(?:;|}|!important)/.exec(text.slice(end, end + 12));
      return !after || !CSS_VALUE.test(text.slice(Math.max(0, m.index - 40), end + after[0].length));
    })
    .map(m => Number(m[1]));
}

/** The references in `text` that look private: a `#N` above `max` and not in `allowed`, or any `kagelump/tpbus#N`. */
export function privateRefs(text, { max, allowed = new Set() }) {
  const out = issueRefs(text)
    .filter(n => n > max && !allowed.has(n))
    .map(n => `#${n}`);
  return [...new Set([...out, ...(text.match(PRIVATE_REPO_REF) ?? [])])];
}

const treeRefs = new Map();
/** The `#N` numbers already in the text of the tree at `rev`. */
function refsInTree(rev) {
  if (!treeRefs.has(rev)) {
    let lines = '';
    try {
      lines = git(['grep', '-hIE', '#[0-9]{2,4}', rev]);
    } catch (e) {
      if (e.status !== 1) throw e; // 1: no match
    }
    treeRefs.set(rev, new Set(lines.split('\n').flatMap(issueRefs)));
  }
  return treeRefs.get(rev);
}

/** The lines commit `c` adds, against its first parent (a merge's lines from its other parents are allowed by their trees). */
function addedLines(c, parents) {
  const args = parents.length
    ? ['diff', '-U0', '--no-ext-diff', '--no-color', parents[0], c]
    : ['diff-tree', '-p', '-U0', '--no-commit-id', '--no-ext-diff', '--root', c];
  const out = [];
  let file = '',
    header = false;
  for (const line of git(args).split('\n')) {
    if (line.startsWith('diff --git ')) header = true;
    else if (line.startsWith('@@')) header = false;
    else if (header && line.startsWith('+++ ')) file = line.replace(/^\+\+\+ (b\/)?/, '');
    else if (!header && line.startsWith('+')) out.push({ file, text: line.slice(1) });
  }
  return out;
}

/** Private issue references in the commits of `range` (their added lines and messages) and in `prText`. */
export function check(range, max, prText = '') {
  const hits = [];
  const [base] = range.split('..');
  for (const c of git(['rev-list', range]).split('\n').filter(Boolean)) {
    const parents = git(['rev-list', '--parents', '-n', '1', c]).trim().split(' ').slice(1);
    const allowed = new Set(parents.flatMap(p => [...refsInTree(p)]));
    for (const { file, text } of addedLines(c, parents))
      for (const r of privateRefs(text, { max, allowed }))
        hits.push(`${c.slice(0, 10)} ${file}: ${r}: ${JSON.stringify(text.trim().slice(0, 80))}`);
    for (const r of privateRefs(git(['log', '-1', '--format=%B', c]), { max, allowed }))
      hits.push(`commit ${c.slice(0, 10)} message: ${r}`);
  }
  for (const r of privateRefs(prText, { max, allowed: refsInTree(base) })) hits.push(`pull request title or body: ${r}`);
  return hits;
}

/** This repo's highest issue or PR number: MAX_ISSUE, else GitHub. */
function maxIssue() {
  const env = Number(process.env.MAX_ISSUE);
  if (Number.isInteger(env) && env > 0) return env;
  const path = `repos/${REPO}/issues?state=all&sort=created&direction=desc&per_page=1`;
  const n = Number(execFileSync('gh', ['api', path, '--jq', '.[0].number'], { encoding: 'utf8', timeout: 15000 }).trim());
  if (!(n > 0)) throw new Error(`no issue number from GitHub (${path})`);
  return n;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const range = process.argv[2];
  if (!range?.includes('..')) {
    console.error('usage: node scripts/check-issue-refs.mjs BASE..HEAD');
    process.exit(2);
  }
  const max = maxIssue();
  const hits = check(range, max, process.env.PR_TEXT ?? '');
  if (hits.length) {
    console.error(
      `${hits.length} private issue reference(s) (a #N above this repo's highest issue or PR, #${max}, or kagelump/tpbus#N).\n` +
        `This repo is public: describe the work instead of citing a private issue number.\n${hits.join('\n')}`,
    );
    process.exit(1);
  }
  console.log(`issue references: ok (highest public issue or PR #${max})`);
}
