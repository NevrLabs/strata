#!/usr/bin/env node
/**
 * §8 (docs/design.md): the response's Content-Security-Policy is the whole fixed
 * policy, never a part of it. Every directive but `script-src` is compared with
 * the design's text exactly, in the order the design lists them; `script-src` is
 * `'self'` and hashes alone. `scripts/csp-hashes.mjs` continues from there: each
 * inline script's hash must be in that `script-src`.
 *
 * Usage:
 *   node scripts/csp-policy.mjs "<content-security-policy>"
 *   node scripts/csp-policy.mjs --selftest    (its own refusals)
 */
const POLICY = [
  "default-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "frame-ancestors 'none'",
  "form-action 'self'",
  "base-uri 'none'",
  "object-src 'none'",
];
const HASH = /^'sha256-[A-Za-z0-9+/]{43}='$/;

/** Returns the refusal reasons; empty means the header is the §8 policy. */
function problems(header) {
  const out = [];
  const directives = String(header)
    .split(';')
    .map((part) => part.trim().replace(/\s+/g, ' '))
    .filter(Boolean);
  const script = directives.filter((part) => part.startsWith('script-src '));
  const others = directives.filter((part) => !part.startsWith('script-src '));
  if (JSON.stringify(others) !== JSON.stringify(POLICY)) {
    out.push(`the directives other than script-src are not §8's, in §8's order: ${others.join('; ') || '(none)'}`);
  }
  if (script.length !== 1) {
    out.push(`one script-src directive expected, ${script.length} found`);
  } else {
    const tokens = script[0].slice('script-src '.length).split(' ');
    if (tokens[0] !== "'self'" || tokens.slice(1).some((token) => !HASH.test(token))) {
      out.push(`script-src must be 'self' and hashes alone: ${script[0]}`);
    }
  }
  return out;
}

const [header] = process.argv.slice(2);

if (header === '--selftest') {
  const hash = "'sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA='";
  const whole = [POLICY[0], `script-src 'self' ${hash}`, ...POLICY.slice(1)].join('; ');
  const cases = [
    ['a missing directive', whole.replace("frame-ancestors 'none'; ", '')],
    ['a hash outside script-src', `default-src 'self' ${hash}; script-src 'self'; ${POLICY.slice(1).join('; ')}`],
    ["'unsafe-inline' in script-src", whole.replace(`script-src 'self' ${hash}`, "script-src 'self' 'unsafe-inline'")],
    ['a second script-src', `${whole}; script-src 'none'`],
    ['a bare script-src', whole.replace(`script-src 'self' ${hash}`, 'script-src')],
  ];
  const own = problems(whole);
  if (own.length) {
    console.error('❌ the §8 policy itself is refused:', own);
    process.exit(1);
  }
  let failed = false;
  for (const [name, bad] of cases) {
    const found = problems(bad);
    if (found.length) console.log(`- ✅ ${name}: refused — ${found[0]}`);
    else {
      console.log(`- ❌ ${name}: NOT refused`);
      failed = true;
    }
  }
  if (failed) process.exit(1);
  console.log(`✅ all ${cases.length} selftests are refused`);
} else {
  const found = problems(header ?? '');
  if (found.length) {
    for (const reason of found) console.error(`❌ ${reason}`);
    process.exit(1);
  }
  console.log('✅ the header is the whole §8 policy; hashes are in script-src alone');
}
