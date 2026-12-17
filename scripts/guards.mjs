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

import { declarationDrift, generateDeclaration } from './declaration.mjs';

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
/** K1 (design v0.8 L14): the Bun store's database module, store-only like `env.DB`. Import-shaped,
 * so the ambient declaration in `src/bun/types.d.ts` is not a use. */
const K1_BUN = /\b(import|require)\b[^\n]*['"]bun:sqlite['"]/;
/** Rule 4's predicate: a line either K1 pattern reports. */
const k1Line = (line) => K1.test(line) || K1_BUN.test(line);
/** K1's exceptions (design §7): the store, and the pre-Reader session lookup. */
const EXCEPT = /^src\/(store\/|auth\/sessions\.ts$)/;
for (const file of sources.filter((path) => path.endsWith('.astro'))) {
  readFileSync(file, 'utf8')
    .split('\n')
    .forEach((line, index) => {
      if (line.trimStart().startsWith('//')) return;
      if (k1Line(line)) fail(`K1: ${file}:${index + 1}: ${line.trim()}`);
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

/* 3. K1's proof: every `// expect: <rule>` line in the fixtures is reported with that rule
 * by the real ESLint config, and every `// expect: K1` line is reported by rule 4 below.
 * The `bun:sqlite` fixture sits under a `src/plugin/`-shaped path so rule 4 reads it
 * where it applies (rule 4 scans `src/` alone; a fixture there would ship). */
const fixtures = [
  'test/fixtures/k1-violation.ts',
  'test/fixtures/k1-violation.mjs',
  'test/fixtures/src/plugin/k1-bun-violation.mjs',
];
for (const fixture of fixtures) {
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
      if (want === 'K1') {
        const source = fixture.replace(/^test\/fixtures\//, '');
        if (EXCEPT.test(source) || !k1Line(line)) {
          fail(`K1: ${fixture}:${index + 1} is no longer reported by the guard's rule 4: ${line.trim()}`);
        }
        return;
      }
      const hit = reported.some((message) => message.line === index + 1 && message.ruleId === want);
      if (!hit) fail(`K1: ${fixture}:${index + 1} is no longer reported as ${want}: ${line.trim()}`);
    });
}

/* 4. K1 belt and braces: no D1 call, and no `bun:sqlite` import, in any source file outside the exceptions. */
for (const file of sources.filter((path) => path.startsWith('src/') && !EXCEPT.test(path))) {
  readFileSync(file, 'utf8')
    .split('\n')
    .forEach((line, index) => {
      if (line.trimStart().startsWith('//') || line.trimStart().startsWith('*')) return;
      if (k1Line(line)) fail(`K1: ${file}:${index + 1}: ${line.trim()}`);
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

/* 6. The declaration is generated from the implementation (design v0.7 §2.8):
 * `src/plugin/index.d.ts` must be the bytes the compiler emits for
 * `src/plugin/index.js`, so neither a name nor a signature can drift and the
 * rule a reader holds is "regenerate and compare". Its own proof: the same
 * comparison reports the text one altered byte away, and nothing for identical
 * text. */
const DECLARATION = 'src/plugin/index.d.ts';
try {
  const generated = generateDeclaration();
  if (declarationDrift(generated, generated) !== null) {
    fail('types: rule 6 reports drift between identical texts, so its comparison proves nothing');
  }
  // The altered byte is one the text does not hold there, whatever the text is.
  const oneByteOff = `${generated.slice(0, 20)}${generated[20] === 'x' ? 'y' : 'x'}${generated.slice(21)}`;
  if (declarationDrift(generated, oneByteOff) === null) {
    fail('types: rule 6 does not report the text one altered byte away, so its comparison proves nothing');
  }
  const drift = declarationDrift(generated, readFileSync(DECLARATION));
  if (drift !== null) {
    fail(`types: ${DECLARATION} is not what src/plugin/index.js generates — run node scripts/declaration.mjs --write\n${drift}`);
  }
} catch (error) {
  fail(`types: ${DECLARATION} cannot be generated from src/plugin/index.js: ${error.message}`);
}

/* Report: a guard that cannot fail proves nothing. */
if (failures.length > 0) {
  for (const message of failures) console.error(message);
  console.error(`guards: ${failures.length} failure(s)`);
  process.exit(1);
}
console.log('guards: ok');
