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
const K1 = /env\s*(\.\s*DB\b|\[\s*['"]DB['"]\s*\])|(\.\s*|\[\s*['"])(prepare|batch|exec|withSession)(['"]\s*\])?\s*\(/;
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
for (const file of sources.filter((path) => /\.(ts|mjs|astro|js)$/.test(path))) {
  readFileSync(file, 'utf8')
    .split('\n')
    .forEach((line, index) => {
      if (AUDIT_WRITE.test(line)) fail(`K12: ${file}:${index + 1}: ${line.trim()}`);
    });
}

/* 3. K1's proof: every `// expect: <rule>` line in the fixtures is reported with that rule. */
for (const fixture of ['test/fixtures/k1-violation.ts', 'test/fixtures/k1-violation.mjs']) {
  const eslint = spawnSync(
    process.execPath,
    ['node_modules/eslint/bin/eslint.js', '--no-ignore', '--format', 'json', fixture],
    { encoding: 'utf8' },
  );
  let reported;
  try {
    reported = JSON.parse(eslint.stdout)[0].messages;
  } catch {
    fail(`K1: ESLint did not report on ${fixture}: ${eslint.stderr.slice(0, 300)}`);
    continue;
  }
  readFileSync(fixture, 'utf8')
    .split('\n')
    .forEach((line, index) => {
      const want = line.match(/\/\/ expect: (\S+)/)?.[1];
      if (!want) return;
      const hit = reported.some((message) => message.line === index + 1 && message.ruleId === want);
      if (!hit) fail(`K1: ${fixture}:${index + 1} is no longer reported as ${want}: ${line.trim()}`);
    });
}

/* 4. K1 belt and braces: no D1 call in any source file outside the exceptions. */
const EXCEPT = /^src\/(store\/|auth\/sessions\.ts$)/;
for (const file of sources.filter((path) => path.startsWith('src/') && !EXCEPT.test(path))) {
  readFileSync(file, 'utf8')
    .split('\n')
    .forEach((line, index) => {
      if (line.trimStart().startsWith('//') || line.trimStart().startsWith('*')) return;
      if (K1.test(line)) fail(`K1: ${file}:${index + 1}: ${line.trim()}`);
    });
}

/* 5. Deploy secrets: GitHub refuses secret names that start with `GITHUB_`, so
 * the sync credentials are read as `STRATA_GH_*` and mapped to the Worker's own
 * secret names (R-P4 F5). Without this the deploy step always sees `''`. */
const deploy = readFileSync('.github/workflows/deploy.yml', 'utf8');
for (const secret of ['STRATA_GH_APP_ID', 'STRATA_GH_APP_PRIVATE_KEY', 'STRATA_GH_INSTALLATION_ID']) {
  if (!deploy.includes(`secrets.${secret}`)) fail(`deploy: ${secret} is not read from the repo secrets`);
}
for (const [, name] of deploy.matchAll(/secrets\.(GITHUB_(?!TOKEN\b)\w+)/g)) {
  fail(`deploy: GitHub rejects the secret name ${name}; use STRATA_GH_*`);
}

/* 6. A hand-written declaration describes the module it sits beside (S1 §2.8):
 * its exported value names must equal the file's, so a rename cannot leave the
 * `types` condition describing an API the package no longer has. */
const DECLARATION = 'src/plugin/index.d.ts';
try {
  const declared = new Set(
    [...readFileSync(DECLARATION, 'utf8').matchAll(/^export (?:declare )?(?:function|const|class|let|var|enum) ([A-Za-z0-9_$]+)/gm)].map(
      (match) => match[1],
    ),
  );
  const actual = Object.keys(await import('../src/plugin/index.js'));
  const undocumented = actual.filter((name) => !declared.has(name));
  const undeclaredAtRuntime = [...declared].filter((name) => !actual.includes(name));
  if (undocumented.length > 0 || undeclaredAtRuntime.length > 0) {
    fail(
      `types: ${DECLARATION} and src/plugin/index.js disagree ` +
        `(the module exports ${undocumented.join(', ') || 'nothing'} that the declaration does not; ` +
        `the declaration names ${undeclaredAtRuntime.join(', ') || 'nothing'} the module does not export)`,
    );
  }
} catch (error) {
  fail(`types: ${DECLARATION} is missing or unreadable, or the module does not load: ${error.message}`);
}

/* Report: a guard that cannot fail proves nothing. */
if (failures.length > 0) {
  for (const message of failures) console.error(message);
  console.error(`guards: ${failures.length} failure(s)`);
  process.exit(1);
}
console.log('guards: ok');

