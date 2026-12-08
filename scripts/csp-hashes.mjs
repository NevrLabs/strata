#!/usr/bin/env node
/**
 * §8: every inline script the page sends must be named by a hash in the CSP
 * header, or the browser blocks it. Exits 1 and lists the offenders otherwise.
 *
 * Usage: node scripts/csp-hashes.mjs <page.html> "<content-security-policy>"
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const [file, header = ''] = process.argv.slice(2);
const html = readFileSync(file, 'utf8');

const INLINE = /<script(?![^>]*\ssrc\s*=)[^>]*>([\s\S]*?)<\/script>/gi;
const inline = [...html.matchAll(INLINE)].map((match) => match[1]);

if (inline.length === 0) {
  console.error('❌ no inline scripts found; the check would pass vacuously');
  process.exit(1);
}

if (/'unsafe-inline'/.test(header.split(';').find((part) => part.trim().startsWith('script-src')) ?? '')) {
  console.error("❌ script-src still allows 'unsafe-inline'");
  process.exit(1);
}

const missing = inline.filter((body) => {
  const hash = createHash('sha256').update(body, 'utf8').digest('base64');
  return !header.includes(`'sha256-${hash}'`);
});

if (missing.length > 0) {
  console.error(`❌ ${missing.length} of ${inline.length} inline scripts are blocked by the CSP`);
  for (const body of missing) console.error('   ' + body.trim().slice(0, 80).replace(/\s+/g, ' '));
  process.exit(1);
}

console.log(`✅ ${inline.length} inline script(s) are hashed in the CSP header`);
