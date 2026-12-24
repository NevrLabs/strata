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
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';

import { rule9 } from './guards/rule9.mjs';
import { join, posix, relative } from 'node:path';

import ts from 'typescript';

import {
  BUN_SQLITE_ALLOWED,
  REGISTRY_ALLOWED,
  REGISTRY_BUN_TEST_ALLOWED,
  REGISTRY_CONTROL_ALLOWED,
  REGISTRY_DB_ALLOWED,
} from '../eslint.k1.mjs';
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

/** K1 (design v0.8 L14, R1): the registry's binding belongs in `src/store/registry/`.
 * Matched over comment-blanked whole text (`registryFindings`), so a destructuring
 * may run over several lines and may carry a nested pattern; a quoted key
 * (`{ 'REGISTRY': db }`) is a word too, and G3 covers the assignment form
 * `({ REGISTRY: db } = env)`. The match is reported on the line of the key, not
 * of its opening brace: without a `const` anchor a match may start at an earlier
 * brace (a function body's), and the key's line is the one a reader must change. */
const K1_REGISTRY =
  /env\s*(?:\.\s*REGISTRY\b|\[\s*['"`]REGISTRY['"`]\s*\])|\{(?:[^{}]|\{[^{}]*\})*\bREGISTRY\b(?:[^{}]|\{[^{}]*\})*\}\s*\)?\s*=\s*env\b/;

/** K1's Workers exceptions (design §7): the store, and the pre-Reader session lookup. */
const EXCEPT = /^src\/(store\/|auth\/sessions\.ts$)/;

/** The Bun allowlist is the same list `eslint.config.mjs` reads (design v0.8 L14). */
const escapeGlob = (text) => text.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
const BUN_ALLOWED = BUN_SQLITE_ALLOWED.map(
  (glob) => new RegExp(`^${glob.split('**').map((part) => escapeGlob(part).replace(/\*/g, '[^/]*')).join('.*')}$`),
);
const bunAllowed = (file) => BUN_ALLOWED.some((pattern) => pattern.test(file));
/** The registry allowlist, read from the same list `eslint.k1.mjs` exports (R1). */
const globToRegExp = (glob) =>
  new RegExp(
    `^${glob
      .split('**')
      .map((part) => escapeGlob(part).replace(/\*/g, '[^/]*'))
      .join('.*')}$`,
  );
const globsToRegExp = (globs) => new RegExp(`^(?:${globs.map((glob) => globToRegExp(glob).source.slice(1, -1)).join('|')})$`);
const REGISTRY_EXCEPT = globsToRegExp(REGISTRY_ALLOWED);
/** G3: the owners of the raw database/audit builders and of the Bun opener, from the same lists as ESLint. */
const REGISTRY_DB_EXCEPT = globsToRegExp(REGISTRY_DB_ALLOWED);
const REGISTRY_OPENER_EXCEPT = globsToRegExp([...REGISTRY_CONTROL_ALLOWED, ...REGISTRY_BUN_TEST_ALLOWED]);

// A BOM may precede the fence and the fence may carry trailing whitespace, as in Astro's compiler.
const ASTRO_FRONTMATTER = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;
const ASTRO_SCRIPT = /<script\b[^>]*>([\s\S]*?)<\/script>/gi;
// Whitespace and JS comments may sit between the call's parts; the specifier is still literal.
const GAP = `(?:\\s|/\\*[\\s\\S]*?\\*/|//[^\\n]*)*`;
const BUN_CALL = new RegExp(`\\b(?:import|require)${GAP}\\(${GAP}(['"\`])bun:sqlite\\1`, 'g');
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

/** Replace comment text with spaces, keeping every offset and newline, so prose in a comment is not read as an import. */
function blankJsComments(code) {
  const out = code.split('');
  const blank = (start, end) => {
    for (let i = start; i < end; i += 1) {
      if (out[i] !== '\n' && out[i] !== '\r') out[i] = ' ';
    }
  };
  let i = 0;
  while (i < code.length) {
    const char = code[i];
    if (char === "'" || char === '"' || char === '`') {
      i += 1;
      while (i < code.length && code[i] !== char) {
        if (code[i] === '\\') i += 1;
        i += 1;
      }
      i += 1;
    } else if (char === '/' && code[i + 1] === '/') {
      let end = code.indexOf('\n', i);
      if (end === -1) end = code.length;
      blank(i, end);
      i = end;
    } else if (char === '/' && code[i + 1] === '*') {
      const close = code.indexOf('*/', i + 2);
      const end = close === -1 ? code.length : close + 2;
      blank(i, end);
      i = end;
    } else {
      i += 1;
    }
  }
  return out.join('');
}

/** The .astro text with comments blanked, offsets kept, so an expression is read where it executes. */
function astroCode(text) {
  const out = text.split('');
  const blocks = [];
  const front = text.match(ASTRO_FRONTMATTER);
  if (front) blocks.push([front.index, front.index + front[0].length]);
  for (const match of text.matchAll(ASTRO_SCRIPT)) blocks.push([match.index, match.index + match[0].length]);
  for (const [start, end] of blocks) {
    const blanked = blankJsComments(text.slice(start, end));
    for (let i = 0; i < blanked.length; i += 1) out[start + i] = blanked[i];
  }
  return out
    .join('')
    .replace(/<!--[\s\S]*?-->/g, (comment) => comment.replace(/[^\r\n]/g, ' '));
}

/** K1 (design v0.8 L14, F8): lines of `file` that read `env.REGISTRY`, over comment-blanked whole text. */
function registryFindings(source, text) {
  if (REGISTRY_EXCEPT.test(source)) return [];
  const scanned = source.endsWith('.astro') ? astroCode(text) : blankJsComments(text);
  const lineOf = (offset) => text.slice(0, offset).split('\n').length;
  const lines = new Set();
  for (const match of scanned.matchAll(new RegExp(K1_REGISTRY.source, 'g'))) {
    // The key's line, not the match's first brace (see K1_REGISTRY).
    lines.add(lineOf(match.index + match[0].search(/\bREGISTRY\b/)));
  }
  return [...lines].sort((left, right) => left - right);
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
  }
  const scanned = file.endsWith('.astro') ? astroCode(text) : blankJsComments(text);
  for (const match of scanned.matchAll(BUN_CALL)) {
    lines.add(lineOf(match.index + match[0].search(/['"`]bun:sqlite['"`]/)));
  }
  return [...lines].sort((left, right) => left - right);
}

/** K1 (F14, G3): lines of `file` that import the registry's raw database, audit builder or Bun opener outside their owners. */
const REGISTRY_DB_TAIL = /(^|\/)registry\/(db|audit)(\.[cm]?[jt]sx?)?$/;
const REGISTRY_OPENER_TAIL = /(^|\/)registry\/bun-registry(\.[cm]?[jt]sx?)?$/;
/** The internals as resolved paths: a dynamic import of one is refused even in the store (RV3). */
const REGISTRY_INTERNAL = /^src\/store\/registry\/(db|audit|bun-registry)(\.[cm]?[jt]sx?)?$/;
/** A dynamic import with a literal specifier, one wrapping parenthesis allowed; a template without substitution is a literal too. */
const DYNAMIC_IMPORT = new RegExp(`\\bimport${GAP}\\(${GAP}\\(?${GAP}(['"\`])([^'"\`]+)\\1`, 'g');
/** A relative specifier resolved against `file`'s directory, so `./db` inside the store names its real module. */
const resolveSpecifier = (file, specifier) =>
  specifier.startsWith('.') ? posix.normalize(posix.join(posix.dirname(file), specifier)) : specifier;
function registryImportFindings(file, text) {
  if (!file.endsWith('.astro') && !SCRIPT_EXT.test(file)) return [];
  const dbAllowed = REGISTRY_DB_EXCEPT.test(file);
  const openerAllowed = REGISTRY_OPENER_EXCEPT.test(file);
  const lineOf = (offset) => text.slice(0, offset).split('\n').length;
  const lines = new Set();
  for (const { code, offset } of scriptsOf(file, text)) {
    for (const imported of ts.preProcessFile(code, true, true).importedFiles) {
      const specifier = imported.fileName;
      const dbHit = !dbAllowed && REGISTRY_DB_TAIL.test(specifier);
      const openerHit = !openerAllowed && REGISTRY_OPENER_TAIL.test(specifier);
      if (dbHit || openerHit) lines.add(lineOf(offset + imported.pos));
    }
  }
  // A dynamic import's literal specifier, over comment-blanked whole text: an
  // Astro template expression is neither frontmatter nor script, and from
  // inside the store the internals are `./db` and `./audit`. The reported line
  // is the specifier's.
  const scanned = file.endsWith('.astro') ? astroCode(text) : blankJsComments(text);
  for (const match of scanned.matchAll(DYNAMIC_IMPORT)) {
    const specifier = resolveSpecifier(file, match[2]);
    const dbHit = REGISTRY_DB_TAIL.test(specifier) && !dbAllowed;
    const openerHit = REGISTRY_OPENER_TAIL.test(specifier) && !openerAllowed;
    if (dbHit || openerHit || REGISTRY_INTERNAL.test(specifier)) {
      lines.add(lineOf(match.index + match[0].indexOf(match[1])));
    }
  }
  return [...lines].sort((left, right) => left - right);
}

/* 9. R2 (D9, K16's half): the registry's sealing key is read only by
 * `src/store/registry/secrets.ts` and the bearer keys only by
 * `src/auth/cli-bearer.ts`; declarations and binding lists are excluded by
 * path. A file under `src/control/**` imports only the registry store (and
 * `src/store/sessions.ts`) from `src/store/` — the control plane holds the
 * registry database and nothing of a site's. */
const KEY_DECLARATIONS =
  /^(?:src\/env\.d\.ts|src\/store\/bun-env\.ts|vitest\.config\.ts|test\/setup\.ts|test\/fixtures\/|\.github\/workflows\/)/;
const KEY_OWNERS = {
  STRATA_REGISTRY_KEY: 'src/store/registry/secrets.ts',
  STRATA_BEARER_KEYS: 'src/auth/cli-bearer.ts',
};
/** The line numbers of `name` in comment-blanked `text`, unless `file` owns it or declares it. */
function keyReadings(file, text, name) {
  // scripts/guards.mjs is the owner table itself: the two names are declarations there.
  if (file === 'scripts/guards.mjs' || KEY_DECLARATIONS.test(file) || file === KEY_OWNERS[name]) return [];
  const scanned = blankJsComments(text);
  const lineOf = (offset) => text.slice(0, offset).split('\n').length;
  const lines = new Set();
  for (const match of scanned.matchAll(new RegExp(`\\b${name}\\b`, 'g'))) lines.add(lineOf(match.index));
  return [...lines].sort((left, right) => left - right);
}
/**
 * R2 fix round 1 (D9, G6): in `test/**` only a read of the key from the
 * environment is reported (fixture setup that sets a literal key or names the
 * binding is not), and the two fixture-setup files are exempt by exact path.
 * Fix round 2 (H2): dot or optional-chain access with optional whitespace
 * (`env . KEY`, `env?.KEY`, `controlEnv().KEY`, an alias), bracket access with
 * a quoted key (`env['KEY']`) and destructuring (`{ KEY } = env`,
 * `{ KEY: alias } = process.env`, `{ KEY }: Env = env` — a type annotation
 * between the pattern and the `=` is allowed) are reads on any expression; a
 * literal key in an object (`{ KEY: 'x' }`) or a string (`'KEY'`) stays
 * fixture setup. An alias of the key's value through a computed string is out
 * of a regex scan's reach.
 */
const TEST_KEY_NAME = '(?:STRATA_REGISTRY_KEY|STRATA_BEARER_KEYS)';
const TEST_KEY_READ = new RegExp(
  [
    `(?:\\?\\.|\\.)\\s*${TEST_KEY_NAME}\\b`,
    `\\[\\s*['"\`]${TEST_KEY_NAME}['"\`]\\s*\\]`,
    `(?:\\b(?:const|let|var)\\s+|[=(,;]\\s*)\\s*\\{[^{}]*\\b${TEST_KEY_NAME}\\b[^{}]*\\}\\s*(?::\\s*[^=;]+?)?\\s*\\)?\\s*=`,
  ].join('|'),
  'g',
);
const TEST_KEY_EXCEPTIONS = new Set(['test/control/env.ts', 'test/setup.ts']);
function testKeyReadings(file, text) {
  if (TEST_KEY_EXCEPTIONS.has(file)) return [];
  const scanned = blankJsComments(text);
  const lineOf = (offset) => text.slice(0, offset).split('\n').length;
  const lines = new Set();
  for (const match of scanned.matchAll(TEST_KEY_READ)) lines.add(lineOf(match.index));
  return [...lines].sort((left, right) => left - right);
}
/** The K16 findings for one path: test/** reads the environment; the other roots report the names. */
function keyViolationLines(file, text) {
  if (file.startsWith('test/')) return testKeyReadings(file, text);
  return [
    ...new Set([
      ...keyReadings(file, text, 'STRATA_REGISTRY_KEY'),
      ...keyReadings(file, text, 'STRATA_BEARER_KEYS'),
    ]),
  ].sort((left, right) => left - right);
}
/** A `src/store/` import that is neither the registry store nor `sessions`. */
const CONTROL_STORE_IMPORT = /^src\/store\/(?!registry\/)(?!sessions(\.|\/|$))/;
function controlImportFindings(file, text) {
  if (!file.startsWith('src/control/')) return [];
  if (!file.endsWith('.astro') && !SCRIPT_EXT.test(file)) return [];
  const lineOf = (offset) => text.slice(0, offset).split('\n').length;
  const lines = new Set();
  for (const { code, offset } of scriptsOf(file, text)) {
    for (const imported of ts.preProcessFile(code, true, true).importedFiles) {
      if (CONTROL_STORE_IMPORT.test(resolveSpecifier(file, imported.fileName))) {
        lines.add(lineOf(offset + imported.pos));
      }
    }
  }
  const scanned = file.endsWith('.astro') ? astroCode(text) : blankJsComments(text);
  for (const match of scanned.matchAll(DYNAMIC_IMPORT)) {
    if (CONTROL_STORE_IMPORT.test(resolveSpecifier(file, match[2]))) {
      lines.add(lineOf(match.index + match[0].indexOf(match[1])));
    }
  }
  return [...lines].sort((left, right) => left - right);
}

for (const file of sources.filter((path) => path.endsWith('.astro'))) {
  const text = readFileSync(file, 'utf8');
  text.split('\n').forEach((line, index) => {
    if (line.trimStart().startsWith('//')) return;
    if (K1.test(line)) {
      fail(`K1: ${file}:${index + 1}: ${line.trim()}`);
    }
  });
  for (const line of registryFindings(file, text)) {
    fail(`K1: ${file}:${line}: ${text.split('\n')[line - 1].trim()}`);
  }
  for (const line of bunFindings(file, text)) {
    fail(`K1: ${file}:${line}: ${text.split('\n')[line - 1].trim()}`);
  }
}

/* 1b. K1 (F14, G3): registry internals are imported only by their owners; Astro
 * frontmatter and script blocks have no ESLint, so this closes the gap. */
for (const file of sources) {
  const text = readFileSync(file, 'utf8');
  for (const line of registryImportFindings(file, text)) {
    fail(`K1: ${file}:${line}: ${text.split('\n')[line - 1].trim()}`);
  }
}

/* 2. K12: audit is append-only in code, not only in the schema. The `ON CONFLICT`
 * form is scanned inside each string literal separately (G5), so an audit append
 * followed by another table's upsert in the next string of one array is not an
 * audit rewrite; the statement still ends at `;` inside a literal. The UPDATE,
 * DELETE, REPLACE and INSERT OR REPLACE forms cannot span and scan the whole text. */
const AUDIT_WRITE =
  /\b(?:UPDATE\s+(?:audit|registry_audit)|DELETE\s+FROM\s+(?:audit|registry_audit)|INSERT\s+OR\s+REPLACE\s+INTO\s+(?:audit|registry_audit)|REPLACE\s+INTO\s+(?:audit|registry_audit))\b/i;
const AUDIT_UPSERT = /\bINSERT\s+INTO\s+(?:audit|registry_audit)\s+[^;]*?\bON\s+CONFLICT\b/i;
const STRING_LITERAL = /'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`/g;
/**
 * F17/G5: K12 matches over comment-blanked whole text and returns the line the match starts on.
 *
 * N3 (§4.3 759-761, L6): the one delete of the site's `audit` table the codebase carries is N3's
 * retention statement, and the guard admits exactly its two appearances in `src/store/audit.ts`:
 * the declaration `const PURGE_AUDIT_SQL = '…';` and its one `prepare(PURGE_AUDIT_SQL)`, each
 * blanked once. Everything else in that file is reported as anywhere else — a second copy of the
 * literal, a second `prepare` of the name, a concatenation onto it (`PURGE_AUDIT_SQL + ' OR 1=1'`),
 * a re-export — because every other use of the name is reported too (fix 1, M2). Spelled from
 * parts here so this file's own text does not trip rule 2; `test/fixtures/src/store/audit.ts` is
 * the proof for each case.
 */
const AUDIT_PURGE_FILE = 'src/store/audit.ts';
const AUDIT_PURGE_NAME = 'PURGE_AUDIT_SQL';
const AUDIT_PURGE_SQL = ['DELETE', 'FROM', 'audit', 'WHERE at < ?'].join(' ');
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const AUDIT_PURGE_DECLARATION = new RegExp(`\\bconst ${AUDIT_PURGE_NAME} = (['"\`])${escapeRegExp(AUDIT_PURGE_SQL)}\\1;`);
const AUDIT_PURGE_USE = new RegExp(`\\bprepare\\(${AUDIT_PURGE_NAME}\\)`);
const AUDIT_PURGE_NAME_ANY = new RegExp(`\\b${AUDIT_PURGE_NAME}\\b`, 'g');
const blank = (match) => ' '.repeat(match.length);
function auditFindings(text, astro, file = '') {
  const read = astro ? astroCode(text) : blankJsComments(text);
  let scanned = read;
  if (file === AUDIT_PURGE_FILE) {
    // The one declaration and its one `prepare`, once each; the name anywhere else stays and is reported below.
    scanned = read.replace(AUDIT_PURGE_DECLARATION, blank).replace(AUDIT_PURGE_USE, blank);
  }
  const lineOf = (offset) => text.slice(0, offset).split('\n').length;
  const lines = new Set();
  for (const match of scanned.matchAll(new RegExp(AUDIT_WRITE.source, 'gi'))) {
    lines.add(lineOf(match.index));
  }
  for (const literal of scanned.matchAll(STRING_LITERAL)) {
    for (const match of literal[0].matchAll(new RegExp(AUDIT_UPSERT.source, 'gi'))) {
      lines.add(lineOf(literal.index + match.index));
    }
  }
  if (file === AUDIT_PURGE_FILE) {
    for (const match of scanned.matchAll(AUDIT_PURGE_NAME_ANY)) lines.add(lineOf(match.index));
  }
  return [...lines].sort((left, right) => left - right);
}
for (const file of sources.filter((path) => /\.(ts|mjs|astro|js)$/.test(path))) {
  const text = readFileSync(file, 'utf8');
  for (const line of auditFindings(text, file.endsWith('.astro'), file)) {
    fail(`K12: ${file}:${line}: ${text.split('\n')[line - 1].trim()}`);
  }
}

/* 3. K1's proof: every `// expect: <rule>` line in the fixtures is reported with that rule
 * by the real ESLint config, and every `// expect: K1` line is reported by the guard's
 * rule 4 with the same path decision. `// expect: none` asserts both allow it. */
const fixtures = [
  'test/fixtures/k1-violation.ts',
  'test/fixtures/k1-violation.mjs',
  'test/fixtures/k12-registry-violation.ts',
  'test/fixtures/src/plugin/k1-bun-violation.mjs',
  'test/fixtures/src/plugin/k1-bun-double.js',
  'test/fixtures/src/plugin/k1-astro-violation.astro',
  'test/fixtures/src/plugin/k1-astro-expression.astro',
  'test/fixtures/src/plugin/k1-astro-script.astro',
  'test/fixtures/src/plugin/k1-astro-allowed.astro',
  'test/fixtures/src/plugin/k1-astro-bom.astro',
  'test/fixtures/src/plugin/k1-comment-example.ts',
  'test/fixtures/src/plugin/k1-registry-route.ts',
  'test/fixtures/src/plugin/k1-registry-destructure.ts',
  'test/fixtures/src/plugin/k1-registry-template.ts',
  'test/fixtures/src/plugin/k1-registry-split.astro',
  'test/fixtures/src/plugin/k1-registry-import-route.ts',
  'test/fixtures/src/plugin/k1-registry-audit-import.ts',
  'test/fixtures/src/plugin/k1-bun-registry-import.ts',
  'test/fixtures/src/plugin/k1-registry-dynamic-db.ts',
  'test/fixtures/src/plugin/k1-registry-dynamic-audit.ts',
  'test/fixtures/src/plugin/k1-registry-dynamic-opener.ts',
  'test/fixtures/src/plugin/k1-registry-relative-db.ts',
  'test/fixtures/src/plugin/k1-registry-relative-audit.ts',
  'test/fixtures/src/plugin/k1-registry-relative-opener.ts',
  'test/fixtures/src/plugin/k1-registry-quoted-key.ts',
  'test/fixtures/src/plugin/k1-registry-multiline.astro',
  'test/fixtures/src/store/bun-adapter.ts',
  'test/fixtures/src/store/k1-registry-in-store.ts',
  'test/fixtures/src/store/registry/allowed.ts',
  'test/fixtures/src/store/registry/bun-registry.ts',
  'test/fixtures/src/control/k1-prepare.ts',
  'test/fixtures/src/bun/types.d.ts',
  'test/fixtures/k12-registry-replace.ts',
  'test/fixtures/k12-audit-then-upsert.ts',
  'test/fixtures/k12-adjacent-strings.ts',
  'test/fixtures/k12-audit-on-conflict.ts',
  'test/fixtures/src/plugin/k1-registry-template-import.ts',
  'test/fixtures/src/plugin/k1-registry-assign-destructure.ts',
  'test/fixtures/src/plugin/k1-registry-astro-import.astro',
  'test/fixtures/src/plugin/k1-registry-nested-destructure.astro',
  'test/fixtures/src/plugin/k1-registry-astro-expression.astro',
  'test/fixtures/src/store/registry/k1-registry-dynamic-in-store.ts',
  'test/fixtures/src/control/k16-registry-key.ts',
  'test/fixtures/src/control/k16-bearer-keys.ts',
  'test/fixtures/src/control/k1-store-import.ts',
  'test/fixtures/src/control/k1-registry-import.ts',
  'test/fixtures/scripts/k16-key-read.ts',
  'test/fixtures/test/control/k16-env-read.ts',
  'test/fixtures/test/control/other-env.ts',
  'test/fixtures/src/store/audit.ts',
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
  const registryLines = new Set(registryFindings(source, text));
  const registryImportLines = new Set(registryImportFindings(source, text));
  const k12Lines = new Set(auditFindings(text, fixture.endsWith('.astro'), source));
  const k16Lines = new Set(keyViolationLines(source, text));
  const controlImportLines = new Set(controlImportFindings(source, text));
  text.split('\n').forEach((line, index) => {
    const tag = line.match(/(?:\/\/|<!--)\s*expect:\s*(.+?)(?:\s*-->\s*)?$/)?.[1]?.trim();
    if (!tag) return;
    const lineNo = index + 1;
    if (tag === 'none') {
      const lint = reported.some(
        (message) =>
          message.line === lineNo &&
          (message.ruleId === 'no-restricted-imports' || message.ruleId === 'no-restricted-syntax'),
      );
      if (
        lint ||
        guardLines.has(lineNo) ||
        registryLines.has(lineNo) ||
        registryImportLines.has(lineNo) ||
        k12Lines.has(lineNo) ||
        k16Lines.has(lineNo) ||
        controlImportLines.has(lineNo)
      ) {
        fail(`K1/K12: ${fixture}:${lineNo} is reported where the fixture requires none: ${line.trim()}`);
      }
      return;
    }
    for (const want of tag.split(/[\s,]+/).filter(Boolean)) {
      if (want === 'K12') {
        if (!k12Lines.has(lineNo)) {
          fail(`K12: ${fixture}:${lineNo} is no longer reported as K12: ${line.trim()}`);
        }
      } else if (want === 'K16') {
        if (!k16Lines.has(lineNo)) {
          fail(`K16: ${fixture}:${lineNo} is no longer reported as K16: ${line.trim()}`);
        }
      } else if (want === 'K1') {
        const guardHit =
          guardLines.has(lineNo) ||
          registryLines.has(lineNo) ||
          registryImportLines.has(lineNo) ||
          controlImportLines.has(lineNo) ||
          (!EXCEPT.test(source) && K1.test(line));
        if (!guardHit) fail(`K1: ${fixture}:${lineNo} is no longer reported by the guard's rule 4: ${line.trim()}`);
      } else {
        const hit = reported.some((message) => message.line === lineNo && message.ruleId === want);
        if (!hit) fail(`K1: ${fixture}:${lineNo} is no longer reported as ${want}: ${line.trim()}`);
      }
    }
  });
}

/* 4. K1 belt and braces: no `bun:sqlite` import outside the allowlist, and no
 * D1 call outside the store. The Bun scan reads the same script roots as lint. */
const SCRIPT_ROOTS = ['src', 'cli', 'test', 'scripts'];
const ROOT_SCRIPTS = readdirSync('.').filter((name) => SCRIPT_EXT.test(name));
const scriptFiles = [...walk('src'), ...walk('cli'), ...walk('test'), ...walk('scripts'), ...ROOT_SCRIPTS];
/** The file selector: the lint roots' script files, never the intentional fixtures. */
const bunScope = (file) =>
  SCRIPT_EXT.test(file) &&
  !file.startsWith('test/fixtures/') &&
  (SCRIPT_ROOTS.some((root) => file.startsWith(`${root}/`)) || !file.includes('/'));
for (const file of scriptFiles.filter(bunScope)) {
  const text = readFileSync(file, 'utf8');
  for (const line of bunFindings(file, text)) {
    fail(`K1: ${file}:${line}: ${text.split('\n')[line - 1].trim()}`);
  }
}
for (const file of sources.filter((path) => path.startsWith('src/') && !path.endsWith('.astro'))) {
  const text = readFileSync(file, 'utf8');
  text.split('\n').forEach((line, index) => {
    if (line.trimStart().startsWith('//') || line.trimStart().startsWith('*')) return;
    if (!EXCEPT.test(file) && K1.test(line)) fail(`K1: ${file}:${index + 1}: ${line.trim()}`);
  });
  for (const line of registryFindings(file, text)) {
    fail(`K1: ${file}:${line}: ${text.split('\n')[line - 1].trim()}`);
  }
}

/* 4b. R2 (D9, K16's half; G6): the two runtime keys are read only by their
 * owners, and the control plane imports only the registry store. The scan is
 * the executable roots: src/**, scripts/**, the root configs and test/** (not
 * the fixtures), where test/** reports an environment read only. */
const KEY_ROOTS = [
  ...walk('src'),
  ...walk('scripts'),
  ...walk('cli'),
  ...walk('test').filter((path) => !path.startsWith('test/fixtures/')),
  'astro.config.mjs',
  'vitest.config.ts',
];
for (const file of new Set(KEY_ROOTS)) {
  if (!SCRIPT_EXT.test(file) && !file.endsWith('.astro')) continue;
  const text = readFileSync(file, 'utf8');
  for (const line of keyViolationLines(file, text)) {
    fail(`K16: ${file}:${line}: ${text.split('\n')[line - 1].trim()}`);
  }
  for (const line of controlImportFindings(file, text)) {
    fail(`K1: ${file}:${line}: ${text.split('\n')[line - 1].trim()}`);
  }
}
/* 4c. R2 fix round 1 (G6): the K16 scan's scope and readings, proved on paths
 * this checkout does not carry as real files: scripts/ and root configs report
 * the key names, test/** reports an environment read only (never a literal
 * key name), and the two fixture-setup exceptions are exact paths. */
for (const [file, code, expected] of [
  ['scripts/helper.ts', 'export const k = env.STRATA_BEARER_KEYS;', 1],
  ['astro.config.mjs', 'export const k = env.STRATA_BEARER_KEYS;', 1],
  ['test/control/other.test.ts', 'export const k = env.STRATA_BEARER_KEYS;', 1],
  ['test/control/other.test.ts', 'const k = process.env.STRATA_REGISTRY_KEY;', 1],
  ['test/control/other.test.ts', "const k = env['STRATA_BEARER_KEYS'];", 1],
  ['test/control/other.test.ts', "const k = process.env['STRATA_REGISTRY_KEY'];", 1],
  ['test/control/other.test.ts', 'const k = env?.STRATA_BEARER_KEYS;', 1],
  ['test/control/other.test.ts', 'const k = env . STRATA_BEARER_KEYS;', 1],
  ['test/control/other.test.ts', 'const { STRATA_BEARER_KEYS } = env;', 1],
  ['test/control/other.test.ts', 'const { STRATA_REGISTRY_KEY: r } = process.env;', 1],
  ['test/control/other.test.ts', 'const k = controlEnv().STRATA_BEARER_KEYS;', 1],
  ['test/control/other.test.ts', 'const { STRATA_BEARER_KEYS }: Env = env;', 1],
  ['test/control/other.test.ts', 'const runtime: { STRATA_BEARER_KEYS: string } = cfg;', 0],
  ['test/control/other.test.ts', "const literal = { STRATA_BEARER_KEYS: 'x' };", 0],
  ['test/control/other.test.ts', "const c = { STRATA_BEARER_KEYS: 'x' };", 0],
  ['test/control/other.test.ts', "const s = 'STRATA_BEARER_KEYS';", 0],
  ['test/control/other.test.ts', 'const k = other.OPERATOR_TOKEN;', 0],
  ['test/control/env.ts', 'const k = env.STRATA_BEARER_KEYS;', 0],
  ['test/setup.ts', 'const k = env.STRATA_BEARER_KEYS;', 0],
  ['test/control/other-env.ts', 'const k = env.STRATA_BEARER_KEYS;', 1],
]) {
  const found = keyViolationLines(file, code).length;
  if (found !== expected) {
    fail(`K16: ${file} expected ${expected} finding(s), got ${found}: ${code}`);
  }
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

/* 7. K1's scope is the lint's roots, proved on paths this checkout does not yet
 * have: a test helper and a script, with a dynamic literal and a template. The
 * allowed adapter and the ambient declaration stay clean. */
const loader = (specifier) => `export const load = () => import(${specifier});`;
for (const file of ['test/bun/helper.mjs', 'scripts/helper.mjs']) {
  for (const specifier of ["'bun:sqlite'", '`bun:sqlite`']) {
    const code = loader(specifier);
    const found = bunFindings(file, code).length;
    if (!bunScope(file) || found !== 1) {
      fail(`K1: ${file} is outside the Bun scan (selected=${bunScope(file)}, findings=${found}): ${code}`);
    }
  }
}
for (const [file, code] of [
  ['src/store/bun-env.ts', "import { Database } from 'bun:sqlite';"],
  ['src/bun/types.d.ts', "declare module 'bun:sqlite' {}"],
]) {
  if (!bunScope(file) || bunFindings(file, code).length !== 0) {
    fail(`K1: the allowlisted ${file} must stay clean (selected=${bunScope(file)})`);
  }
}
for (const [file, code, expected] of [
  ['src/store/registry/nested/sites.ts', 'const r = env.REGISTRY;', 0],
  ['src/store/sites.ts', 'const r = env.REGISTRY;', 1],
]) {
  const found = !REGISTRY_EXCEPT.test(file) && K1_REGISTRY.test(code) ? 1 : 0;
  if (found !== expected) {
    fail(`K1: ${file} expected ${expected} registry finding(s), got ${found}: ${code}`);
  }
}

/* 8. The Bun declarations belong to tsconfig.bun.json alone (design v0.8 §11):
 * the root program excludes both the real one and its fixture mirror. */
const programFiles = (config) => {
  const parsed = ts.getParsedCommandLineOfConfigFile(
    join(process.cwd(), config),
    {},
    {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic: (diagnostic) => {
        throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'));
      },
    },
  );
  if (parsed === undefined) throw new Error(`${config} could not be read`);
  return parsed.fileNames.map((name) => relative(process.cwd(), name).split('\\').join('/'));
};
try {
  const root = programFiles('tsconfig.json');
  for (const declaration of ['src/bun/types.d.ts', 'test/fixtures/src/bun/types.d.ts']) {
    if (root.includes(declaration)) {
      fail(`types: tsconfig.json's root program includes ${declaration}; it belongs to tsconfig.bun.json only`);
    }
  }
  if (!programFiles('tsconfig.bun.json').includes('src/bun/types.d.ts')) {
    fail('types: tsconfig.bun.json does not include src/bun/types.d.ts');
  }
} catch (error) {
  fail(`types: the Bun declaration programs cannot be read: ${error.message}`);
}

/* 9. The smoke's issuer is local (#79): the smoke never reads the live issuer from
 * wrangler.jsonc, every bindings file the smoke or the step's proofs write names a
 * loopback issuer beside the session secret, and the smoke step starts the fake IdP
 * beside the preview. A smoke that can go red for a reason outside the repository is
 * not a gate on the code. */
for (const message of rule9({
  smoke: readFileSync('scripts/smoke.sh', 'utf8'),
  ci: readFileSync('.github/workflows/ci.yml', 'utf8'),
  wrangler: readFileSync('wrangler.jsonc', 'utf8'),
  idpExists: existsSync('scripts/smoke-idp.mjs'),
})) {
  fail(message);
}

/* Report: a guard that cannot fail proves nothing. */
if (failures.length > 0) {
  for (const message of failures) console.error(message);
  console.error(`guards: ${failures.length} failure(s)`);
  process.exit(1);
}
console.log('guards: ok');
