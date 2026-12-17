#!/usr/bin/env node
/**
 * §8: every inline script a rendered page sends must be named by a hash in the
 * CSP header's `script-src`, or the browser blocks it. The header is the fixed
 * list in `src/csp.ts`, so this fails when Starlight's scripts change (an
 * upgrade): review the printed script and add its hash there. A hash anywhere
 * else in the header does not count. `scripts/csp-policy.mjs` checks the rest
 * of the policy.
 *
 * Usage:
 *   node scripts/csp-hashes.mjs "<content-security-policy>" <page.html>...
 *   node scripts/csp-hashes.mjs --selftest    (its own refusals)
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const INLINE = /<script(?![^>]*\ssrc\s*=)[^>]*>([\s\S]*?)<\/script>/gi;
const hashOf = (body) => `'sha256-${createHash('sha256').update(body, 'utf8').digest('base64')}'`;

/** Returns the refusal reasons for one page; empty means each of its inline scripts is named in `script-src`. */
function problems(header, html) {
  const script = String(header)
    .split(';')
    .find((part) => /^script-src(\s|$)/.test(part.trim()));
  if (script === undefined) return ['no script-src directive in the header'];
  if (/'unsafe-inline'/.test(script)) return ["script-src still allows 'unsafe-inline'"];
  const inline = [...html.matchAll(INLINE)].map((match) => match[1]);
  if (inline.length === 0) return ['no inline scripts found; the check would pass vacuously'];
  return inline
    .filter((body) => !script.includes(hashOf(body)))
    .map(
      (body) =>
        `inline script not in src/csp.ts, add ${hashOf(body)} after review ` +
        `(${body.trim().length} chars, whitespace folded):\n    ` +
        body.trim().replace(/\s+/g, ' '),
    );
}

const [header = '', ...files] = process.argv.slice(2);

if (header === '--selftest') {
  const page = '<script>console.log(1)</script>';
  const hash = hashOf('console.log(1)');
  const lookalike = `script-src-elem 'none'; script-src 'self' ${hash}`;
  const cases = [
    ['a lookalike directive alone', `script-src-elem 'self' ${hash}`, page],
    ['an inline script whose hash is outside script-src', `default-src 'self' ${hash}; script-src 'self'`, page],
    ["'unsafe-inline' in script-src", "script-src 'self' 'unsafe-inline'", page],
    ['no script-src directive', "default-src 'self'", page],
    ['a page without an inline script', `script-src 'self' ${hash}`, '<p>no script</p>'],
  ];
  for (const good of [`script-src 'self' ${hash}`, lookalike]) {
    const own = problems(good, page);
    if (own.length) {
      console.error('❌ a named inline script is refused:', own);
      process.exit(1);
    }
  }
  let failed = false;
  for (const [name, bad, html] of cases) {
    const found = problems(bad, html);
    if (found.length) console.log(`- ✅ ${name}: refused — ${found[0]}`);
    else {
      console.log(`- ❌ ${name}: NOT refused`);
      failed = true;
    }
  }
  if (failed) process.exit(1);
  console.log(`✅ all ${cases.length} selftests are refused`);
} else {
  let failed = false;
  for (const file of files) {
    for (const reason of problems(header, readFileSync(file, 'utf8'))) {
      console.error(`❌ ${file}: ${reason}`);
      failed = true;
    }
  }
  if (failed) process.exit(1);
  console.log(`✅ every inline script in ${files.length} page(s) is named in script-src`);
}
