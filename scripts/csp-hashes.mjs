#!/usr/bin/env node
/**
 * §8: every inline script a rendered page sends must be named by a hash in the
 * CSP header, or the browser blocks it. The header is the fixed list in
 * `src/csp.ts`, so this fails when Starlight's scripts change (an upgrade):
 * review the printed script and add its hash there.
 *
 * Usage: node scripts/csp-hashes.mjs "<content-security-policy>" <page.html>...
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const [header = '', ...files] = process.argv.slice(2);
const INLINE = /<script(?![^>]*\ssrc\s*=)[^>]*>([\s\S]*?)<\/script>/gi;

if (/'unsafe-inline'/.test(header.split(';').find((part) => part.trim().startsWith('script-src')) ?? '')) {
  console.error("❌ script-src still allows 'unsafe-inline'");
  process.exit(1);
}

let failed = false;
for (const file of files) {
  const inline = [...readFileSync(file, 'utf8').matchAll(INLINE)].map((match) => match[1]);
  if (inline.length === 0) {
    console.error(`❌ ${file}: no inline scripts found; the check would pass vacuously`);
    failed = true;
    continue;
  }
  for (const body of inline) {
    const hash = `'sha256-${createHash('sha256').update(body, 'utf8').digest('base64')}'`;
    if (header.includes(hash)) continue;
    console.error(`❌ ${file}: inline script not in src/csp.ts, add ${hash} after review:`);
    console.error('   ' + body.trim().slice(0, 120).replace(/\s+/g, ' '));
    failed = true;
  }
}

if (failed) process.exit(1);
console.log(`✅ every inline script in ${files.length} page(s) is in the fixed CSP list`);
