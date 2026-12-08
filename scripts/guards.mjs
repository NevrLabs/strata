#!/usr/bin/env node
/**
 * Guards the controls that live in source shape rather than in behaviour:
 *
 * 1. K1 in `.astro` files, which ESLint cannot parse. The TS rules live in
 *    `eslint.config.mjs`; this closes the remaining hole.
 * 2. K1's own proof: the negative fixture must still fail the real ESLint config.
 * 3. K12: no source file updates or deletes `audit` (the schema triggers are the
 *    second line of defence).
 */
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const failures = [];
const fail = (message) => failures.push(message);

const walk = (dir) =>
  readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });

const sources = [...walk('src'), 'scripts/guards.mjs', 'astro.config.mjs', 'vitest.config.ts'];

/* 1. K1 in .astro frontmatter. */
const K1 = /env\s*(\.\s*DB\b|\[\s*['"]DB['"]\s*\])|\.\s*(prepare|batch|exec|withSession)\s*\(/;
for (const file of sources.filter((path) => path.endsWith('.astro'))) {
  readFileSync(file, 'utf8')
    .split('\n')
    .forEach((line, index) => {
      if (line.trimStart().startsWith('//')) return;
      if (K1.test(line)) fail(`K1: ${file}:${index + 1}: ${line.trim()}`);
    });
}

/* 2. K12: audit is append-only in code, not only in the schema. */
const AUDIT_WRITE = /\b(UPDATE\s+audit|DELETE\s+FROM\s+audit|INSERT\s+INTO\s+audit\s+.*\bON\s+CONFLICT)\b/i;
for (const file of sources.filter((path) => /\.(ts|mjs|astro)$/.test(path))) {
  readFileSync(file, 'utf8')
    .split('\n')
    .forEach((line, index) => {
      if (AUDIT_WRITE.test(line)) fail(`K12: ${file}:${index + 1}: ${line.trim()}`);
    });
}

/* 3. K1's proof: the fixture must fail the real rules. */
const eslint = spawnSync(
  process.execPath,
  ['node_modules/eslint/bin/eslint.js', '--no-ignore', 'test/fixtures/k1-violation.ts'],
  { encoding: 'utf8' },
);
const report = `${eslint.stdout}${eslint.stderr}`;
if (eslint.status === 0) {
  fail('K1: the negative fixture passed lint; the rules no longer fire');
}
for (const [rule, minimum] of [
  ['no-restricted-syntax', 4],
  ['no-restricted-imports', 1],
]) {
  const hits = report.split('\n').filter((line) => line.includes(rule)).length;
  if (hits < minimum) fail(`K1: expected the fixture to break ${rule} at least ${minimum}x, saw ${hits}`);
}

if (failures.length > 0) {
  console.error(failures.join('\n'));
  process.exit(1);
}

console.log('✅ .astro frontmatter is free of D1 access (K1)');
console.log('✅ no source updates or deletes `audit` (K12)');
console.log('✅ the K1 negative fixture still fails ESLint (K1)');
