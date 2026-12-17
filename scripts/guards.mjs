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

import ts from 'typescript';

import { BUN_SQLITE_ALLOWED } from '../eslint.k1.mjs';
import { declarationDrift, generateDeclaration } from './declaration.mjs';

const failures = [];
const fail = (message) => failures.push(message);

const walk = (dir) =>
  readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });

const sources = [...walk('src'), 'scripts/guards.mjs', 'astro.config.mjs', 'vitest.config.ts'];

/* 1. K1 in .astro scripts. */
const K1 = /env\s*(\.\s*DB\b|\[\s*['"]DB['"]\s*\])|(\.\s*|\[\s*['"])(prepare|batch|exec|withSession)(['"]\s*\])?\s*\(/;

/** K1's Workers exceptions (design §7): the store, and the pre-Reader session lookup. */
const EXCEPT = /^src\/(store\/|auth\/sessions\.ts$)/;

/** The Bun allowlist is the same list `eslint.config.mjs` reads (design v0.8 L14). */
const escapeGlob = (text) => text.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
const BUN_ALLOWED = BUN_SQLITE_ALLOWED.map(
  (glob) => new RegExp(`^${glob.split('**').map((part) => escapeGlob(part).replace(/\*/g, '[^/]*')).join('.*')}$`),
);
const bunAllowed = (file) => BUN_ALLOWED.some((pattern) => pattern.test(file));

const ASTRO_FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;
const ASTRO_SCRIPT = /<script\b[^>]*>([\s\S]*?)<\/script>/gi;
const BUN_CALL = /\b(?:import|require)\s*\(\s*(['"`])bun:sqlite\1/g;
const SCRIPT_EXT = /\.(?:[cm]?ts|[cm]?js)x?$/;

/** The script text of an .astro file, each part with its offset in the file. */
function scriptsOf(file, text) {
  if (!file.endsWith('.astro')) return [{ code: text, offset: 0 }];
  const parts = [];
  const front = text.match(ASTRO_FRONTMATTER);
  if (front) parts.push({ code: front[1], offset: front.index + front[0].indexOf(front[1]) });
  for (const match of text.matchAll(ASTRO_SCRIPT)) {
    const code = match[1];
    parts.push({ code, offset: match.index + match[0].indexOf(code) });
  }
  return parts;
}

/** K1 (design v0.8 L14): lines of `file` that import or re-export `bun:sqlite`. */
function bunFindings(file, text) {
  if (bunAllowed(file)) return [];
  if (!file.endsWith('.astro') && !SCRIPT_EXT.test(file)) return [];
  const lineOf = (offset) => text.slice(0, offset).split('\n').length;
  const lines = new Set();
  for (const { code, offset } of scriptsOf(file, text)) {
    for (const imported of ts.preProcessFile(code, true, true).importedFiles) {
      if (imported.fileName === 'bun:sqlite') lines.add(lineOf(offset + imported.pos));
    }
    for (const match of code.matchAll(BUN_CALL)) {
      lines.add(lineOf(offset + match.index + match[0].search(/['"`]bun:sqlite['"`]/)));
    }
  }
  return [...lines].sort((left, right) => left - right);
}

for (const file of sources.filter((path) => path.endsWith('.astro'))) {
  const text = readFileSync(file, 'utf8');
  text.split('\n').forEach((line, index) => {
    if (line.trimStart().startsWith('//')) return;
    if (K1.test(line)) fail(`K1: ${file}:${index + 1}: ${line.trim()}`);
  });
  for (const line of bunFindings(file, text)) {
    fail(`K1: ${file}:${line}: ${text.split('\n')[line - 1].trim()}`);
  }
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
 * by the real ESLint config, and every `// expect: K1` line is reported by the guard's
 * rule 4 with the same path decision. `// expect: none` asserts both allow it. */
const fixtures = [
  'test/fixtures/k1-violation.ts',
  'test/fixtures/k1-violation.mjs',
  'test/fixtures/src/plugin/k1-bun-violation.mjs',
  'test/fixtures/src/plugin/k1-bun-double.js',
  'test/fixtures/src/plugin/k1-astro-violation.astro',
  'test/fixtures/src/store/bun-adapter.ts',
  'test/fixtures/src/bun/types.d.ts',
];
for (const fixture of fixtures) {
  const text = readFileSync(fixture, 'utf8');
  let reported = [];
  if (!fixture.endsWith('.astro')) {
    const eslint = spawnSync(
      process.execPath,
      ['node_modules/eslint/bin/eslint.js', '--no-ignore', '--format', 'json', fixture],
      { encoding: 'utf8' },
    );
    try {
      reported = JSON.parse(eslint.stdout)[0].messages;
    } catch {
      fail(`K1: ESLint did not report on ${fixture}: ${eslint.stderr.slice(0, 300)}`);
      continue;
    }
  }
  const source = fixture.replace(/^test\/fixtures\//, '');
  const guardLines = new Set(bunFindings(source, text));
  text.split('\n').forEach((line, index) => {
    const tag = line.match(/\/\/ expect:\s*(.+)$/)?.[1]?.trim();
    if (!tag) return;
    const lineNo = index + 1;
    if (tag === 'none') {
      const lint = reported.some(
        (message) =>
          message.line === lineNo &&
          (message.ruleId === 'no-restricted-imports' || message.ruleId === 'no-restricted-syntax'),
      );
      if (lint || guardLines.has(lineNo)) {
        fail(`K1: ${fixture}:${lineNo} is reported where the fixture requires none: ${line.trim()}`);
      }
      return;
    }
    for (const want of tag.split(/[\s,]+/).filter(Boolean)) {
      if (want === 'K1') {
        const guardHit = guardLines.has(lineNo) || (!EXCEPT.test(source) && K1.test(line));
        if (!guardHit) fail(`K1: ${fixture}:${lineNo} is no longer reported by the guard's rule 4: ${line.trim()}`);
      } else {
        const hit = reported.some((message) => message.line === lineNo && message.ruleId === want);
        if (!hit) fail(`K1: ${fixture}:${lineNo} is no longer reported as ${want}: ${line.trim()}`);
      }
    }
  });
}

/* 4. K1 belt and braces: no D1 call, and no `bun:sqlite` import, in any source file outside the exceptions. */
for (const file of sources.filter((path) => path.startsWith('src/'))) {
  const text = readFileSync(file, 'utf8');
  if (file.endsWith('.astro')) continue;
  for (const line of bunFindings(file, text)) {
    fail(`K1: ${file}:${line}: ${text.split('\n')[line - 1].trim()}`);
  }
  if (EXCEPT.test(file)) continue;
  text.split('\n').forEach((line, index) => {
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
